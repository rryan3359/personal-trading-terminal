/**
 * lib/sync-merge.ts — cross-device sync: document model + merge rules.
 *
 * Pure TypeScript, no window / no React / no fetch: importable from
 * server route handlers (the push route merges on the server, so two
 * devices pushing at once still converge) and from the client engine
 * (lib/sync-engine.ts).
 *
 * Model: one row per sync document in public.sync_docs (key TEXT PK,
 * value JSONB = a SyncEnvelope). The envelope carries the data plus a
 * client wall-clock `updated_at` (ms) that drives last-write-wins for
 * the scalar documents. Union documents (drawings, watchlists,
 * favorites) merge by id and never drop an entry; a same-id /
 * different-content conflict keeps BOTH (the incoming one is re-id'd),
 * exactly the policy the drawings migrations already use
 * (mergeOverlayLists in lib/store.ts).
 *
 * First sync is a merge, never an overwrite: a device pulls the
 * server docs, unions them with its own localStorage, and pushes the
 * merged result back. Both sides end up with the union.
 *
 * Deliberately OUT of scope (not synced): last symbol / interval /
 * source (per-device view state), indicators, chart type, magnet,
 * keep-drawing, cursor mode, layouts, drawing templates, last-used
 * styles. Each is either device-specific or a later addition — a new
 * sync document is one key + one merge rule, no schema change.
 */

import {
  mergeOverlayLists,
  newOverlayId,
  type DrawingsStore,
  type SavedOverlay,
} from '@/lib/store';
import {
  normalizeAppearance,
  type AppearanceSettings,
} from '@/lib/chart-appearance';
import {
  parseWatchlists,
  type WatchlistsStore,
} from '@/lib/watchlists';

/** Sync document keys. One row per key in public.sync_docs. */
export const SYNC_DOC_KEYS = [
  'drawings',
  'watchlists',
  'appearance',
  'favorites',
  'toolbar',
] as const;
export type SyncDocKey = (typeof SYNC_DOC_KEYS)[number];

/** localStorage keys each sync document mirrors. */
export const SYNC_DOC_LOCAL_KEYS: Record<SyncDocKey, string[]> = {
  drawings: ['ptt:drawings'],
  watchlists: ['ptt:watchlists-v1'],
  appearance: ['ptt:chart-appearance'],
  favorites: ['ptt:favorite-tools', 'ptt:favorite-intervals'],
  toolbar: [
    'ptt:mobile-tools-pos',
    'ptt:floating-tools-pos-desktop',
    'ptt:selection-bar-pos',
  ],
};

/**
 * Envelope stored as the JSONB value of a sync_docs row.
 * `updated_at` is the client wall-clock ms when this side last
 * changed the data. It drives last-write-wins for appearance (and
 * the toolbar fields, which carry their own per-field stamp inside
 * the data). Union merges ignore it except for the merged envelope's
 * own stamp (max of the inputs).
 */
export interface SyncEnvelope {
  v: 1;
  updated_at: number;
  data: unknown;
}

export function isSyncEnvelope(v: unknown): v is SyncEnvelope {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    o.v === 1 &&
    typeof o.updated_at === 'number' &&
    Number.isFinite(o.updated_at) &&
    'data' in o
  );
}

export function makeEnvelope(
  data: unknown,
  updated_at: number = Date.now(),
): SyncEnvelope {
  return { v: 1, updated_at, data };
}

/** Small deterministic hash (cyrb53) of a JSON value, for change
 *  detection. Not cryptographic — it only tells the engine whether a
 *  document changed since the last sync. */
export function hashValue(value: unknown): string {
  const str =
    typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16) + (h1 >>> 0).toString(16);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** String array, deduped, order-preserving, non-empty strings only. */
function cleanStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (typeof item !== 'string' || item === '' || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function unionStrings(local: string[], remote: string[]): string[] {
  const out = [...local];
  const seen = new Set(local);
  for (const s of remote) {
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

/**
 * Validate one drawings store (Record<`${source}:${symbol}`,
 * SavedOverlay[]>). Drops entries that are not drawings (no string
 * name / no points array) and keys whose list is not an array.
 * Missing ids are generated — a drawing without an id cannot dedup,
 * and generating one keeps it instead of dropping it.
 */
export function cleanDrawingsStore(v: unknown): DrawingsStore {
  const out: DrawingsStore = {};
  if (!isRecord(v)) return out;
  for (const [key, list] of Object.entries(v)) {
    if (!Array.isArray(list)) continue;
    const cleaned: SavedOverlay[] = [];
    for (const o of list) {
      if (!isRecord(o)) continue;
      if (typeof o.name !== 'string' || !Array.isArray(o.points)) continue;
      cleaned.push({
        ...(o as unknown as SavedOverlay),
        id:
          typeof o.id === 'string' && o.id !== ''
            ? o.id
            : newOverlayId(),
      });
    }
    if (cleaned.length > 0) out[key] = cleaned;
  }
  return out;
}

/**
 * Drawings merge: per symbol-key union, reusing the app's own
 * mergeOverlayLists (same-id + same fingerprint skips, same-id +
 * different content re-ids the incoming one). Local is the merge
 * target, remote is incoming. Never drops a drawing.
 */
export function mergeDrawings(
  local: unknown,
  remote: unknown,
): DrawingsStore {
  const a = cleanDrawingsStore(local);
  const b = cleanDrawingsStore(remote);
  const out: DrawingsStore = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    out[key] = mergeOverlayLists([...(a[key] ?? [])], [...(b[key] ?? [])]);
  }
  return out;
}

/**
 * Watchlists merge: union of lists by list id. A list present on
 * both sides keeps the LOCAL name and unions its entries
 * (source:symbol, local order first, remote-only entries appended).
 * activeId prefers the local one when it still exists in the merged
 * lists, else the remote one, else the first list.
 */
export function mergeWatchlists(
  local: unknown,
  remote: unknown,
): WatchlistsStore | null {
  const a = parseWatchlists(local);
  const b = parseWatchlists(remote);
  if (a === null) return b;
  if (b === null) return a;
  const byId = new Map<string, WatchlistsStore['lists'][number]>();
  for (const l of a.lists) byId.set(l.id, { ...l, entries: [...l.entries] });
  for (const l of b.lists) {
    const existing = byId.get(l.id);
    if (!existing) {
      byId.set(l.id, { ...l, entries: [...l.entries] });
      continue;
    }
    // Same list on both sides: union entries, local name wins.
    const seen = new Set(
      existing.entries.map((e) => `${e.source}:${e.symbol}`),
    );
    for (const e of l.entries) {
      const k = `${e.source}:${e.symbol}`;
      if (!seen.has(k)) {
        seen.add(k);
        existing.entries.push({ source: e.source, symbol: e.symbol });
      }
    }
  }
  const lists = [...byId.values()];
  const activeId =
    lists.some((l) => l.id === a.activeId)
      ? a.activeId
      : lists.some((l) => l.id === b.activeId)
        ? b.activeId
        : lists[0].id;
  return { version: 1, lists, activeId };
}

/**
 * Appearance merge: last-write-wins by envelope updated_at. Ties go
 * to the REMOTE side so both devices computing the merge agree
 * (a tie going local would diverge: each device would keep its own).
 * Invalid input normalizes to defaults — an appearance is a single
 * settings object, there is nothing to union.
 */
export function mergeAppearance(
  local: unknown,
  remote: unknown,
  localUpdatedAt: number,
  remoteUpdatedAt: number,
): AppearanceSettings {
  const winner =
    localUpdatedAt > remoteUpdatedAt ? local : remote;
  return normalizeAppearance(
    (isRecord(winner) ? winner : {}) as Partial<AppearanceSettings>,
  );
}

/** Favorites document: the two localStorage arrays, as one doc. */
export interface FavoritesDoc {
  tools: string[];
  intervals: string[];
}

export function cleanFavorites(v: unknown): FavoritesDoc {
  if (!isRecord(v)) return { tools: [], intervals: [] };
  return {
    tools: cleanStringArray(v.tools),
    intervals: cleanStringArray(v.intervals),
  };
}

/**
 * Favorites merge: union of each array (local order first,
 * remote-only appended). The components filter to known ids on load,
 * so the merge stays a plain string union and never needs the tool
 * / interval catalogues.
 */
export function mergeFavorites(
  local: unknown,
  remote: unknown,
): FavoritesDoc {
  const a = cleanFavorites(local);
  const b = cleanFavorites(remote);
  return {
    tools: unionStrings(a.tools, b.tools),
    intervals: unionStrings(a.intervals, b.intervals),
  };
}

/** One toolbar position with its own change stamp. */
export interface ToolbarPos {
  x: number;
  y: number;
  /** Client ms when this field last changed. Drives per-field LWW. */
  updated_at: number;
}

/** Toolbar document: three independent positions. */
export interface ToolbarDoc {
  mobile: ToolbarPos | null;
  desktop: ToolbarPos | null;
  selectionBar: ToolbarPos | null;
}

function cleanToolbarPos(v: unknown): ToolbarPos | null {
  if (!isRecord(v)) return null;
  if (
    typeof v.x !== 'number' ||
    typeof v.y !== 'number' ||
    !Number.isFinite(v.x) ||
    !Number.isFinite(v.y)
  ) {
    return null;
  }
  const updated_at =
    typeof v.updated_at === 'number' && Number.isFinite(v.updated_at)
      ? v.updated_at
      : 0;
  return { x: v.x, y: v.y, updated_at };
}

export function cleanToolbar(v: unknown): ToolbarDoc {
  if (!isRecord(v)) return { mobile: null, desktop: null, selectionBar: null };
  return {
    mobile: cleanToolbarPos(v.mobile),
    desktop: cleanToolbarPos(v.desktop),
    selectionBar: cleanToolbarPos(v.selectionBar),
  };
}

function pickToolbarPos(
  local: ToolbarPos | null,
  remote: ToolbarPos | null,
): ToolbarPos | null {
  if (local === null) return remote;
  if (remote === null) return local;
  // Per-field LWW; ties go remote so both sides agree.
  return local.updated_at > remote.updated_at ? local : remote;
}

/**
 * Toolbar merge: per-field last-write-wins. A phone only ever writes
 * `mobile`, a desktop only `desktop`, so the fields almost never
 * conflict — and when they do, the newer one wins without touching
 * the other fields. (A whole-doc LWW would clobber the other
 * device's field with this device's stale copy.)
 */
export function mergeToolbar(local: unknown, remote: unknown): ToolbarDoc {
  const a = cleanToolbar(local);
  const b = cleanToolbar(remote);
  return {
    mobile: pickToolbarPos(a.mobile, b.mobile),
    desktop: pickToolbarPos(a.desktop, b.desktop),
    selectionBar: pickToolbarPos(a.selectionBar, b.selectionBar),
  };
}

/**
 * Merge one document's two envelopes. Null on either side means
 * "that side has nothing": the other side wins as-is. The merged
 * envelope's updated_at is the max of the inputs (it reflects the
 * newest constituent). Returns null only when both sides are null.
 */
export function mergeSyncDoc(
  key: SyncDocKey,
  local: SyncEnvelope | null,
  remote: SyncEnvelope | null,
): SyncEnvelope | null {
  if (local === null) return remote;
  if (remote === null) return local;
  const updated_at = Math.max(local.updated_at, remote.updated_at);
  let data: unknown;
  switch (key) {
    case 'drawings':
      data = mergeDrawings(local.data, remote.data);
      break;
    case 'watchlists': {
      const merged = mergeWatchlists(local.data, remote.data);
      // Both sides parsed (or one was null, handled above) — a null
      // here means both were unparseable; keep the local side so a
      // corrupt remote can never wipe a good local store.
      data = merged ?? local.data;
      break;
    }
    case 'appearance':
      data = mergeAppearance(
        local.data,
        remote.data,
        local.updated_at,
        remote.updated_at,
      );
      break;
    case 'favorites':
      data = mergeFavorites(local.data, remote.data);
      break;
    case 'toolbar':
      data = mergeToolbar(local.data, remote.data);
      break;
  }
  return { v: 1, updated_at, data };
}
