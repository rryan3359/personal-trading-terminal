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
 * different-content drawings conflict is resolved by last-write-wins
 * on the envelopes' `updated_at` (ties go to the remote side, so both
 * sides agree) — the pre-2026-12-09 rule kept BOTH by re-id'ing the
 * incoming one, which forked an undeletable copy per sync cycle
 * whenever a drag edited a drawing (see mergeOverlayLists in
 * lib/store.ts).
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
  type OverlayConflictMode,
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

/**
 * Drawings shards (2026-12-07, push 413 root fix): the single
 * `drawings` document grew past the 256KB per-doc limit (~527KB),
 * so drawings are now stored one row per symbol. A shard key is
 * `drawings:${source}:${symbol}` (e.g. `drawings:binance:BTCUSDT`)
 * and its envelope data is the SavedOverlay[] for that symbol only.
 * Chunks (2026-12-07 follow-up): one symbol's list can itself
 * exceed 256KB (SOLUSDT alone was ~410KB), so an oversized symbol
 * is split into chunk rows `drawings:${source}:${symbol}:${index}`,
 * each under DRAWINGS_CHUNK_TARGET_BYTES (200KB). The bare
 * `drawings` key is the LEGACY single-document format: it is still
 * read (and split) on migration, but no client writes it anymore.
 * See SYNC_DESIGN.md §2.
 */
export const DRAWINGS_SHARD_PREFIX = 'drawings:';

/**
 * Drawings chunks (2026-12-07, push 413 follow-up): one symbol's
 * overlay list can itself exceed 256KB (SOLUSDT alone was ~410KB),
 * so a symbol's list is split into chunks, each safely under the
 * cap. A chunk key is `drawings:${source}:${symbol}:${index}`
 * (e.g. `drawings:binance:SOLUSDT:0`). A symbol uses EITHER one
 * shard row (its whole list fits) OR chunk rows (it does not) —
 * never both from the same client; the merge unions a symbol's
 * shard + chunk rows, so a stale row from a transition can never
 * lose an overlay. Chunk target is 200KB per envelope, leaving
 * ~56KB headroom under the 256KB per-doc cap.
 */
export const DRAWINGS_CHUNK_TARGET_BYTES = 200 * 1024;

/** True for a per-symbol drawings shard key (`drawings:<source>:<symbol>`). */
export function isDrawingsShardKey(key: string): boolean {
  if (!key.startsWith(DRAWINGS_SHARD_PREFIX)) return false;
  const parts = key.slice(DRAWINGS_SHARD_PREFIX.length).split(':');
  return parts.length === 2 && parts[0] !== '' && parts[1] !== '';
}

/** True for a drawings chunk key (`drawings:<source>:<symbol>:<index>`). */
export function isDrawingsChunkKey(key: string): boolean {
  if (!key.startsWith(DRAWINGS_SHARD_PREFIX)) return false;
  const parts = key.slice(DRAWINGS_SHARD_PREFIX.length).split(':');
  return (
    parts.length === 3 &&
    parts[0] !== '' &&
    parts[1] !== '' &&
    /^\d+$/.test(parts[2])
  );
}

/** True for a shard key or a chunk key (any per-symbol drawings row). */
export function isDrawingsListKey(key: string): boolean {
  return isDrawingsShardKey(key) || isDrawingsChunkKey(key);
}

/** Shard row key for one symbol-key (`${source}:${symbol}`). */
export function drawingsShardKey(symbolKey: string): string {
  return `${DRAWINGS_SHARD_PREFIX}${symbolKey}`;
}

/** The `${source}:${symbol}` part of a shard key, or null. */
export function drawingsShardSymbolKey(shardKey: string): string | null {
  if (!isDrawingsShardKey(shardKey)) return null;
  return shardKey.slice(DRAWINGS_SHARD_PREFIX.length);
}

/** Chunk row key for one symbol-key and chunk index. */
export function drawingsChunkKey(symbolKey: string, index: number): string {
  return `${DRAWINGS_SHARD_PREFIX}${symbolKey}:${index}`;
}

/** The `${source}:${symbol}` part of a chunk key, or null. */
export function drawingsChunkSymbolKey(chunkKey: string): string | null {
  if (!isDrawingsChunkKey(chunkKey)) return null;
  const rest = chunkKey.slice(DRAWINGS_SHARD_PREFIX.length);
  return rest.slice(0, rest.lastIndexOf(':'));
}

/** The chunk index of a chunk key, or null. */
export function drawingsChunkIndex(chunkKey: string): number | null {
  if (!isDrawingsChunkKey(chunkKey)) return null;
  const n = Number(chunkKey.slice(chunkKey.lastIndexOf(':') + 1));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * Deleted-ids (tombstone) keys (2026-12-08, deletion propagation):
 * one row per symbol, `drawings:${source}:${symbol}:deleted`,
 * envelope data = the string[] of deleted overlay ids for that
 * symbol. The merge unions the sets across devices and the merged
 * drawings list is filtered by them — without this, the additive
 * union merge re-adds a deleted drawing from the other device's
 * copy on the next sync. A deleted key is NOT a drawings list key
 * (its data is ids, not overlays), so it is deliberately excluded
 * from isDrawingsListKey.
 */
export function isDrawingsDeletedKey(key: string): boolean {
  if (!key.startsWith(DRAWINGS_SHARD_PREFIX)) return false;
  const parts = key.slice(DRAWINGS_SHARD_PREFIX.length).split(':');
  return (
    parts.length === 3 &&
    parts[0] !== '' &&
    parts[1] !== '' &&
    parts[2] === 'deleted'
  );
}

/** Deleted-ids row key for one symbol-key (`${source}:${symbol}`). */
export function drawingsDeletedKey(symbolKey: string): string {
  return `${DRAWINGS_SHARD_PREFIX}${symbolKey}:deleted`;
}

/** The `${source}:${symbol}` part of a deleted key, or null. */
export function drawingsDeletedSymbolKey(deletedKey: string): string | null {
  if (!isDrawingsDeletedKey(deletedKey)) return null;
  const rest = deletedKey.slice(DRAWINGS_SHARD_PREFIX.length);
  return rest.slice(0, rest.lastIndexOf(':'));
}

/**
 * Deleted-ids (tombstone) key for watchlists (2026-12-09, list
 * deletion propagation): one row, `watchlists:deleted`, envelope
 * data = the string[] of deleted watchlist ids. Same rule as the
 * drawings tombstones — the merge is an additive union, so without
 * it a list deleted on one device is re-added from the other
 * device's copy on the next sync. The key is NOT a watchlists list
 * key (its data is ids, not lists).
 */
export const WATCHLISTS_DELETED_KEY = 'watchlists:deleted';

/** True for the watchlists deleted-ids key (`watchlists:deleted`). */
export function isWatchlistsDeletedKey(key: string): boolean {
  return key === WATCHLISTS_DELETED_KEY;
}

/**
 * Deleted-ids (tombstone) key for favorites (2026-12-09,
 * favorites deletion propagation): one row, `favorites:deleted`,
 * envelope data = the string[] of unfavorited tool / interval ids.
 * Same rule as the drawings and watchlists tombstones — the merge
 * is an additive union, so without it a tool unfavorited on one
 * device is re-added from the other device's copy on the next
 * sync. Tools and intervals share one set: their ids never
 * overlap (tool ids like `rectangle`, interval ids like `15m`),
 * and one row keeps the engine and the push route simple.
 *
 * Unlike drawings / watchlists, a favorite's id is FIXED: the
 * same tool is re-favorited under the same id, so a plain
 * append-only tombstone would filter the re-favorite out again.
 * Re-favoriting therefore REMOVES the id from the tombstone
 * (lib/store.ts removeDeletedFavorite, called by toggleFavorite
 * / toggleFavoriteInterval), and the merge below exempts an id
 * the pushing side just re-favorited — see
 * resolveFavoritesDeletion. A tombstone entry can still be
 * re-asserted by a device that has not synced the revival yet;
 * that only ever loses a re-favorite (never resurrects an
 * unfavorite), and the user re-favorites again.
 */
export const FAVORITES_DELETED_KEY = 'favorites:deleted';

/** True for the favorites deleted-ids key (`favorites:deleted`). */
export function isFavoritesDeletedKey(key: string): boolean {
  return key === FAVORITES_DELETED_KEY;
}

/** The `${source}:${symbol}` for a shard or chunk key, or null. */
export function drawingsListSymbolKey(key: string): string | null {
  return isDrawingsShardKey(key)
    ? drawingsShardSymbolKey(key)
    : drawingsChunkSymbolKey(key);
}

/** True for any key the push route accepts: a fixed doc key, a
 *  drawings shard / chunk key, a drawings deleted-ids key, the
 *  watchlists deleted-ids key, or the favorites deleted-ids key.
 *  The legacy `drawings` key is included (it is in SYNC_DOC_KEYS)
 *  so old stored rows keep validating. */
export function isSyncDocKey(key: string): boolean {
  return (
    (SYNC_DOC_KEYS as readonly string[]).includes(key) ||
    isDrawingsListKey(key) ||
    isDrawingsDeletedKey(key) ||
    isWatchlistsDeletedKey(key) ||
    isFavoritesDeletedKey(key)
  );
}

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

/** Validate one symbol's overlay list. Drops entries that are not
 *  drawings (no string name / no points array). Missing ids are
 *  generated — a drawing without an id cannot dedup, and generating
 *  one keeps it instead of dropping it. Points are rebuilt as
 *  `{timestamp, value}` in that fixed key order: Postgres JSONB
 *  reorders object keys by (length, bytewise), so a point stored as
 *  `{timestamp, value}` comes back as `{value, timestamp}` — the
 *  same geometry, a different JSON string. Normalising here keeps
 *  the merged / stored form canonical (and the change-detection
 *  hash stable) regardless of which side the data came from. */
export function cleanDrawingsList(v: unknown): SavedOverlay[] {
  if (!Array.isArray(v)) return [];
  const cleaned: SavedOverlay[] = [];
  for (const o of v) {
    if (!isRecord(o)) continue;
    if (typeof o.name !== 'string' || !Array.isArray(o.points)) continue;
    cleaned.push({
      ...(o as unknown as SavedOverlay),
      points: o.points.map((p) =>
        isRecord(p) &&
        typeof p.timestamp === 'number' &&
        typeof p.value === 'number'
          ? { timestamp: p.timestamp, value: p.value }
          : p,
      ) as SavedOverlay['points'],
      id:
        typeof o.id === 'string' && o.id !== ''
          ? o.id
          : newOverlayId(),
    });
  }
  return cleaned;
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
    const cleaned = cleanDrawingsList(list);
    if (cleaned.length > 0) out[key] = cleaned;
  }
  return out;
}

/** JSON byte length of a sync envelope holding `data`
 *  (13-digit updated_at, as the client writes it). */
export function envelopeBytes(data: unknown): number {
  return JSON.stringify({ v: 1, updated_at: 1000000000000, data }).length;
}

/**
 * Greedy-pack one symbol's overlay list into chunks whose envelope
 * stays under DRAWINGS_CHUNK_TARGET_BYTES. Order is preserved
 * (chunk 0 holds the first overlays). A single overlay larger than
 * the target still gets its own chunk — it can only 413 if the
 * overlay alone exceeds 256KB, which real overlays (~2KB) never do.
 */
export function chunkDrawingsList(list: SavedOverlay[]): SavedOverlay[][] {
  const chunks: SavedOverlay[][] = [];
  let cur: SavedOverlay[] = [];
  // Envelope overhead for {"v":1,"updated_at":<13 digits>,"data":}
  // plus the array brackets; 64 is a safe over-estimate.
  const OVERHEAD = 64;
  let curBytes = OVERHEAD;
  for (const o of list) {
    // +1 per item for the ',' separator (the last item has none,
    // so this over-estimates by 1 per chunk — safe direction).
    const itemBytes = JSON.stringify(o).length + 1;
    if (
      cur.length > 0 &&
      curBytes + itemBytes > DRAWINGS_CHUNK_TARGET_BYTES
    ) {
      chunks.push(cur);
      cur = [];
      curBytes = OVERHEAD;
    }
    cur.push(o);
    curBytes += itemBytes;
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

/**
 * Split one symbol's overlay list into its sync rows: a single
 * shard row when the whole list fits the chunk target, else chunk
 * rows (`:0`, `:1`, ...). The union of the rows is exactly the list
 * (no overlay lost, none duplicated, order preserved).
 */
export function splitDrawingsList(
  symbolKey: string,
  list: SavedOverlay[],
): Record<string, SavedOverlay[]> {
  if (list.length === 0) return {};
  if (envelopeBytes(list) <= DRAWINGS_CHUNK_TARGET_BYTES) {
    return { [drawingsShardKey(symbolKey)]: list };
  }
  const out: Record<string, SavedOverlay[]> = {};
  chunkDrawingsList(list).forEach((chunk, i) => {
    out[drawingsChunkKey(symbolKey, i)] = chunk;
  });
  return out;
}

/**
 * Split a drawings store into per-symbol sync rows: one shard row
 * per symbol that fits, chunk rows for symbols that do not. The
 * union of the rows is exactly the store (no overlay lost, none
 * duplicated). Empty symbols are omitted.
 */
export function splitDrawingsStore(
  store: DrawingsStore,
): Record<string, SavedOverlay[]> {
  const out: Record<string, SavedOverlay[]> = {};
  for (const [symbolKey, list] of Object.entries(store)) {
    Object.assign(out, splitDrawingsList(symbolKey, list));
  }
  return out;
}

/**
 * Union several overlay lists for ONE symbol (its chunk rows in
 * index order, then its shard row). Reuses mergeOverlayLists:
 * same-id + same fingerprint dedups, same-id + different content
 * resolves by last-write-wins on the rows' envelope stamps — a
 * symbol uses EITHER one shard row OR chunk rows, never both from
 * the same client, so a stale row left over from a shard<->chunk
 * transition is always older than the live rows and loses; ties
 * keep the chunk-then-shard order (stable sort). Never drops an
 * overlay. Use this to reassemble a symbol from its rows.
 */
export function mergeDrawingsSymbolLists(
  rows: Array<{ data: unknown; updatedAt: number }>,
): SavedOverlay[] {
  const sorted = [...rows].sort((a, b) => a.updatedAt - b.updatedAt);
  const out: SavedOverlay[] = [];
  for (const row of sorted) {
    mergeOverlayLists(out, cleanDrawingsList(row.data), 'keep-incoming');
  }
  return out;
}

/**
 * One shard's merge: union of two overlay lists for the same
 * symbol, reusing the app's own mergeOverlayLists (same-id + same
 * fingerprint skips, same-id + different content resolves by
 * `onConflict` — sync callers pass 'keep-incoming' when the remote
 * envelope is newer, 'keep-target' otherwise; ties go incoming so
 * both sides agree). Never drops a drawing.
 */
export function mergeDrawingsShard(
  local: unknown,
  remote: unknown,
  onConflict: OverlayConflictMode = 'keep-both',
): SavedOverlay[] {
  return mergeOverlayLists(
    cleanDrawingsList(local),
    cleanDrawingsList(remote),
    onConflict,
  );
}

/** Validate a deleted-ids set: deduped, non-empty strings only. */
export function cleanDeletedIds(v: unknown): string[] {
  return cleanStringArray(v);
}

/**
 * Merge two deleted-ids sets: plain union (deduped, local order
 * first). A tombstone is never dropped by the merge — once any
 * device has deleted an overlay, every device must keep filtering
 * it out, or the other device's copy resurrects it.
 */
export function mergeDeletedIds(local: unknown, remote: unknown): string[] {
  return unionStrings(cleanDeletedIds(local), cleanDeletedIds(remote));
}

/**
 * Remove from an overlay list any overlay whose id is in the
 * deleted set. The filter is by id, NOT by geometry: a genuinely
 * new drawing with the same geometry gets a fresh id, so it is
 * never caught by a tombstone for the old one. Returns the input
 * list unchanged (same reference) when the set is empty.
 */
export function filterDeletedOverlays(
  list: SavedOverlay[],
  deletedIds: string[],
): SavedOverlay[] {
  if (deletedIds.length === 0) return list;
  const dead = new Set(deletedIds);
  return list.filter((o) => !dead.has(o.id));
}

/**
 * Drawings merge: per symbol-key union, reusing the app's own
 * mergeOverlayLists (same-id + same fingerprint skips, same-id +
 * different content resolves by `onConflict`). Local is the merge
 * target, remote is incoming. Never drops a drawing.
 */
export function mergeDrawings(
  local: unknown,
  remote: unknown,
  onConflict: OverlayConflictMode = 'keep-both',
): DrawingsStore {
  const a = cleanDrawingsStore(local);
  const b = cleanDrawingsStore(remote);
  const out: DrawingsStore = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    out[key] = mergeOverlayLists(
      [...(a[key] ?? [])],
      [...(b[key] ?? [])],
      onConflict,
    );
  }
  return out;
}

/**
 * Remove from a watchlists store any list whose id is in the
 * deleted set. The filter is by id, NOT by name or content: a
 * genuinely new list (fresh id) is never caught by a tombstone
 * for the old one — even when it has the same name and the same
 * entries. activeId is re-resolved when the active list was
 * dropped (first remaining list). Returns the input store
 * unchanged (same reference) when the set is empty, and null
 * only when the input store is null.
 *
 * The store always keeps at least one list: the app invariant
 * is that lists[0] is never deletable (page.tsx deleteList), so
 * a merged store is never empty; if every list were tombstoned
 * (only possible when several devices each deleted the others'
 * default), the first list is kept — the tombstone stays
 * recorded, so it drops out as soon as a replacement list
 * exists.
 */
export function filterDeletedWatchlists(
  store: WatchlistsStore | null,
  deletedIds: string[],
): WatchlistsStore | null {
  if (store === null) return null;
  if (deletedIds.length === 0) return store;
  if (store.lists.length === 0) return store;
  const dead = new Set(deletedIds);
  const lists = store.lists.filter((l) => !dead.has(l.id));
  const kept = lists.length > 0 ? lists : [store.lists[0]];
  const activeId = kept.some((l) => l.id === store.activeId)
    ? store.activeId
    : kept[0].id;
  return { version: 1, lists: kept, activeId };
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

/**
 * Remove from a favorites doc any tool / interval id in the
 * deleted set. The filter is by id: a re-favorited tool has its
 * id removed from the tombstone first (removeDeletedFavorite),
 * so it is never caught by its own tombstone. Returns the input
 * doc unchanged (same reference) when the set is empty.
 */
export function filterDeletedFavorites(
  doc: FavoritesDoc,
  deletedIds: string[],
): FavoritesDoc {
  if (deletedIds.length === 0) return doc;
  const dead = new Set(deletedIds);
  return {
    tools: doc.tools.filter((t) => !dead.has(t)),
    intervals: doc.intervals.filter((i) => !dead.has(i)),
  };
}

/**
 * Resolve one favorites merge against the tombstone sets.
 * Pure helper shared by the client engine and the server push
 * route so both sides apply exactly the same rule.
 *
 * `fav` is the union-merged favorites doc; `favUpdatedAt` is the
 * pushing side's favorites envelope stamp (the time it last
 * changed its favorites); `ownDeleted` is the pushing side's
 * tombstone set; `otherDeleted` / `otherDeletedUpdatedAt` are the
 * other side's tombstone set and its envelope stamp.
 *
 * - mergedDeleted = union(ownDeleted, otherDeleted).
 * - A "revival" is an id in `fav` that is in mergedDeleted but
 *   NOT in ownDeleted, where favUpdatedAt is newer than
 *   otherDeletedUpdatedAt: the pushing side re-favorited it after
 *   the other side recorded the unfavorite (it removed the id
 *   from its own tombstone when re-favoriting), so the revival
 *   wins and the id leaves the merged tombstone. A stale copy
 *   fails the stamp check — its favorites envelope predates the
 *   tombstone — so it can never resurrect an unfavorite.
 * - Returns the favorites doc filtered by the effective deleted
 *   set, and that effective set (which the caller writes back so
 *   the tombstone row converges instead of re-adding the id).
 *
 * Known race (narrow, self-limiting): a device that unfavorites
 * an unrelated id within one sync cycle of another device's
 * revival, without an intervening pull, re-asserts the revived
 * id from its stale local tombstone. The revival is then undone
 * once (both devices converge to "unfavorited", never diverge);
 * the user re-favorites and it sticks.
 */
export function resolveFavoritesDeletion(
  fav: FavoritesDoc,
  favUpdatedAt: number,
  ownDeleted: string[],
  otherDeleted: string[],
  otherDeletedUpdatedAt: number,
): { fav: FavoritesDoc; deleted: string[] } {
  const mergedDeleted = mergeDeletedIds(ownDeleted, otherDeleted);
  if (mergedDeleted.length === 0) return { fav, deleted: [] };
  const ownSet = new Set(ownDeleted);
  const revived = new Set<string>();
  for (const id of [...fav.tools, ...fav.intervals]) {
    if (
      mergedDeleted.includes(id) &&
      !ownSet.has(id) &&
      favUpdatedAt > otherDeletedUpdatedAt
    ) {
      revived.add(id);
    }
  }
  const effectiveDeleted =
    revived.size === 0
      ? mergedDeleted
      : mergedDeleted.filter((id) => !revived.has(id));
  return {
    fav: filterDeletedFavorites(fav, effectiveDeleted),
    deleted: effectiveDeleted,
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
 *
 * `key` is a fixed doc key, a drawings shard key
 * (`drawings:${source}:${symbol}`), or a drawings chunk key
 * (`drawings:${source}:${symbol}:${index}`); a shard's / chunk's
 * data is the overlay list for that one symbol (or one slice of
 * it), merged by union. The bare `drawings` key is the legacy
 * whole-store format (still merged by mergeDrawings for back-compat).
 */
export function mergeSyncDoc(
  key: string,
  local: SyncEnvelope | null,
  remote: SyncEnvelope | null,
): SyncEnvelope | null {
  if (local === null) return remote;
  if (remote === null) return local;
  const updated_at = Math.max(local.updated_at, remote.updated_at);
  // Deleted-ids (tombstone) key: union of the two id sets. The
  // drawings lists (and the watchlists, and the favorites) are
  // filtered by the merged set in the sync engine and the server
  // push route (mergeSyncDoc sees one key at a time, so the
  // cross-key filter lives there). For favorites the union is
  // then narrowed by resolveFavoritesDeletion in those places —
  // a re-favorite removes the id from the merged tombstone —
  // because a favorite's id is fixed and re-favoriting must win.
  if (
    isDrawingsDeletedKey(key) ||
    isWatchlistsDeletedKey(key) ||
    isFavoritesDeletedKey(key)
  ) {
    return {
      v: 1,
      updated_at,
      data: mergeDeletedIds(local.data, remote.data),
    };
  }
  // Drawings shard or chunk: overlay-list union for one symbol
  // (or one slice of a symbol). Same-id conflicts resolve by
  // last-write-wins on the envelopes' updated_at — ties go to the
  // remote side so both sides agree (same rule as appearance).
  if (isDrawingsListKey(key)) {
    return {
      v: 1,
      updated_at,
      data: mergeDrawingsShard(
        local.data,
        remote.data,
        remote.updated_at >= local.updated_at
          ? 'keep-incoming'
          : 'keep-target',
      ),
    };
  }
  let data: unknown;
  switch (key) {
    case 'drawings':
      data = mergeDrawings(
        local.data,
        remote.data,
        remote.updated_at >= local.updated_at
          ? 'keep-incoming'
          : 'keep-target',
      );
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
    default:
      // Unknown key: keep the local side (the push route rejects
      // unknown keys before this is ever reached).
      data = local.data;
      break;
  }
  return { v: 1, updated_at, data };
}
