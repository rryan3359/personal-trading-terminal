/**
 * lib/sync-engine.ts — client sync engine (browser only).
 *
 * DISABLED 2026-12-09 (Ryan decision): cross-device sync is turned
 * off entirely pending a re-architecture (repeated sync bugs since
 * 2026-12-07: JSONB fingerprint duplication, drag fork, tombstone
 * races, stale local display). SYNC_ENABLED = false below makes
 * the engine a no-op: no pull, no push, no polling, no merge, no
 * /api/sync/* traffic. The server data (Supabase sync_docs) is
 * kept untouched as a backup for the rebuild. Local data stays
 * per-device in localStorage. To re-enable, flip SYNC_ENABLED and
 * re-verify the full sync suite first.
 *
 * Local-first, offline-tolerant: localStorage is always the source of
 * truth for the UI. The engine runs a sync cycle on mount, every
 * 15s, and on focus / visibility / online; each cycle pulls the
 * server docs, merges them with localStorage (lib/sync-merge.ts —
 * first sync is a union, never an overwrite), pushes back anything
 * the server doesn't have yet, and notifies the app through a
 * `ptt:sync-applied` window event (detail { keys }) so the components
 * that own synced state can re-read it. A failed cycle (offline,
 * Supabase down) leaves local data untouched and retries next tick.
 *
 * When sync is not configured (the server answers 503
 * not_configured — no Supabase env vars), the engine reports status
 * 'off' and does nothing; the app works exactly as before, local-only.
 * It re-probes once a minute so a later redeploy picks sync up
 * without a reload.
 *
 * Never throws out of the engine: every failure is caught and
 * reported as status 'error'.
 */

import { normalizeAppearance } from '@/lib/chart-appearance';
import {
  getChartAppearance,
  loadDeletedDrawings,
  loadDeletedFavorites,
  loadDeletedWatchlists,
  loadDrawingsStore,
  saveChartAppearance,
  saveDeletedDrawings,
  saveDeletedFavorites,
  saveDeletedWatchlists,
  saveDrawingsStore,
  STORAGE_KEYS,
  type DeletedDrawingsStore,
} from '@/lib/store';
import {
  loadWatchlists,
  parseWatchlists,
  saveWatchlists,
} from '@/lib/watchlists';
import {
  cleanDeletedIds,
  cleanDrawingsStore,
  cleanFavorites,
  cleanToolbar,
  drawingsChunkIndex,
  drawingsDeletedKey,
  drawingsDeletedSymbolKey,
  drawingsListSymbolKey,
  FAVORITES_DELETED_KEY,
  filterDeletedOverlays,
  filterDeletedWatchlists,
  hashValue,
  isDrawingsChunkKey,
  isSyncEnvelope,
  makeEnvelope,
  mergeDeletedIds,
  mergeDrawingsShard,
  mergeDrawingsSymbolLists,
  mergeSyncDoc,
  resolveFavoritesDeletion,
  splitDrawingsList,
  WATCHLISTS_DELETED_KEY,
  type FavoritesDoc,
  type SyncDocKey,
  type SyncEnvelope,
  type ToolbarDoc,
} from '@/lib/sync-merge';
import type { DrawingsStore } from '@/lib/store';

/** Fixed (non-drawings) sync documents. Drawings are per-symbol
 *  shards, not a single document (see readLocalDrawingShards). */
const FIXED_DOC_KEYS = [
  'watchlists',
  'appearance',
  'favorites',
  'toolbar',
] as const;

export type SyncStatus = 'off' | 'syncing' | 'synced' | 'error';

export interface SyncStatusInfo {
  status: SyncStatus;
  lastSyncedAt: number | null;
  lastError: string | null;
}

/**
 * CustomEvent fired on window after merged remote data is written
 * to localStorage: detail { keys: SyncDocKey[] }. Components that
 * own synced state listen and re-read it (page.tsx watchlists /
 * appearance / drawings reload; DrawingBar favorites + toolbar
 * positions; MobileCapsules intervals; DrawingSelectionToolbar
 * position). Single notification channel — the engine never calls
 * component setters directly.
 */
export const SYNC_APPLIED_EVENT = 'ptt:sync-applied';

export function addSyncAppliedListener(
  cb: (keys: SyncDocKey[]) => void,
): () => void {
  const handler = (e: Event) => {
    const keys = (e as CustomEvent<{ keys: SyncDocKey[] }>).detail?.keys;
    if (Array.isArray(keys)) cb(keys);
  };
  window.addEventListener(SYNC_APPLIED_EVENT, handler);
  return () => window.removeEventListener(SYNC_APPLIED_EVENT, handler);
}

/** Last-synced state per doc, persisted so a reload doesn't re-push
 *  everything as "changed". Toolbar also keeps per-field stamps. */
const SYNC_META_KEY = 'ptt:sync-meta';

interface SyncMetaEntry {
  updated_at: number;
  hash: string;
  fields?: Record<string, { updated_at: number; hash: string }>;
}

type SyncMeta = Record<string, SyncMetaEntry>;

function loadMeta(): SyncMeta {
  try {
    const raw = window.localStorage.getItem(SYNC_META_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const out: SyncMeta = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        typeof v !== 'object' ||
        v === null ||
        typeof (v as SyncMetaEntry).updated_at !== 'number' ||
        typeof (v as SyncMetaEntry).hash !== 'string'
      ) {
        continue;
      }
      out[k] = v as SyncMetaEntry;
    }
    return out;
  } catch {
    return {};
  }
}

function saveMeta(meta: SyncMeta): void {
  try {
    window.localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta));
  } catch {
    // Non-fatal: the next load re-syncs from scratch (merge, not overwrite).
  }
}

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage full / private mode — non-fatal.
  }
}

/**
 * A local doc is "changed" when its hash differs from the meta hash;
 * a changed doc gets updated_at = now, an unchanged one keeps its
 * meta stamp (so an untouched device never wins a last-write-wins
 * race by accident).
 */
function stampFor(
  hash: string,
  meta: SyncMetaEntry | undefined,
): number {
  if (meta !== undefined && meta.hash === hash) return meta.updated_at;
  return Date.now();
}

const FAVORITE_TOOLS_KEY = 'ptt:favorite-tools';
const FAVORITE_INTERVALS_KEY = 'ptt:favorite-intervals';
const TOOLBAR_KEYS = {
  mobile: 'ptt:mobile-tools-pos',
  desktop: 'ptt:floating-tools-pos-desktop',
  selectionBar: 'ptt:selection-bar-pos',
} as const;

type LocalEnvelope = SyncEnvelope | null | 'skip';

/** Read one local document as an envelope. 'skip' = the stored
 *  value is present but corrupt JSON: the engine must not touch
 *  this doc (it must not push a fallback-empty value over the
 *  server copy, and must not overwrite the corrupt local value —
 *  the app's own guards handle corruption, the engine stays out).
 *  Drawings are not read here — they are per-symbol shards, see
 *  readLocalDrawingShards. */
function readLocalEnvelope(
  key: Exclude<SyncDocKey, 'drawings'>,
  meta: SyncMeta,
): LocalEnvelope {
  const entry = meta[key];
  switch (key) {
    case 'watchlists': {
      try {
        const data = loadWatchlists();
        return makeEnvelope(data, stampFor(hashValue(data), entry));
      } catch {
        return 'skip';
      }
    }
    case 'appearance': {
      const raw = readRaw(STORAGE_KEYS.chartAppearance);
      if (raw !== null) {
        try {
          JSON.parse(raw);
        } catch {
          return 'skip';
        }
      }
      const data = getChartAppearance();
      return makeEnvelope(data, stampFor(hashValue(data), entry));
    }
    case 'favorites': {
      const toolsRaw = readRaw(FAVORITE_TOOLS_KEY);
      const intervalsRaw = readRaw(FAVORITE_INTERVALS_KEY);
      for (const raw of [toolsRaw, intervalsRaw]) {
        if (raw !== null) {
          try {
            JSON.parse(raw);
          } catch {
            return 'skip';
          }
        }
      }
      const data: FavoritesDoc = cleanFavorites({
        tools: toolsRaw === null ? [] : safeParseArray(toolsRaw),
        intervals:
          intervalsRaw === null ? [] : safeParseArray(intervalsRaw),
      });
      return makeEnvelope(data, stampFor(hashValue(data), entry));
    }
    case 'toolbar': {
      const data: ToolbarDoc = { mobile: null, desktop: null, selectionBar: null };
      for (const field of Object.keys(TOOLBAR_KEYS) as Array<
        keyof typeof TOOLBAR_KEYS
      >) {
        const raw = readRaw(TOOLBAR_KEYS[field]);
        if (raw === null) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return 'skip';
        }
        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          typeof (parsed as { x?: unknown }).x !== 'number' ||
          typeof (parsed as { y?: unknown }).y !== 'number'
        ) {
          continue;
        }
        const p = parsed as { x: number; y: number };
        const fieldHash = hashValue({ x: p.x, y: p.y });
        const fieldMeta = entry?.fields?.[field];
        data[field] = {
          x: p.x,
          y: p.y,
          updated_at:
            fieldMeta !== undefined && fieldMeta.hash === fieldHash
              ? fieldMeta.updated_at
              : Date.now(),
        };
      }
      return makeEnvelope(data, stampFor(hashValue(data), entry));
    }
  }
}

/**
 * Read local drawings as per-symbol sync rows: one shard envelope
 * (`drawings:${source}:${symbol}`) when the symbol's list fits, or
 * chunk envelopes (`drawings:${source}:${symbol}:${index}`) when one
 * symbol's list alone exceeds the per-doc cap (SOLUSDT was ~410KB).
 * `skipped` is true when the stored drawings JSON is corrupt: the
 * engine must not touch any drawing row that cycle (it must not
 * push a fallback-empty value over the server copy, and must not
 * overwrite the corrupt local value — the app's own guards handle
 * corruption, the engine stays out).
 */
function readLocalDrawingShards(meta: SyncMeta): {
  shards: Record<string, SyncEnvelope>;
  skipped: boolean;
} {
  const raw = readRaw(STORAGE_KEYS.drawings);
  if (raw !== null) {
    try {
      JSON.parse(raw);
    } catch {
      return { shards: {}, skipped: true };
    }
  }
  const store = cleanDrawingsStore(loadDrawingsStore());
  const shards: Record<string, SyncEnvelope> = {};
  for (const [symbolKey, list] of Object.entries(store)) {
    for (const [docKey, chunk] of Object.entries(
      splitDrawingsList(symbolKey, list),
    )) {
      const entry = meta[docKey];
      shards[docKey] = makeEnvelope(
        chunk,
        stampFor(hashValue(chunk), entry),
      );
    }
  }
  return { shards, skipped: false };
}

/**
 * The doc rows for one symbol, in reassembly order: chunk rows by
 * index ascending, then the shard row — each with its envelope
 * stamp, so mergeDrawingsSymbolLists can resolve a same-id
 * conflict by last-write-wins (a stale row left over from a
 * shard<->chunk transition always has an older stamp than the
 * live rows). `docs` is a flat map of shard/chunk keys to
 * envelopes (local or server); 'skip'/null entries are ignored.
 */
function drawingsSymbolDocLists(
  docs: Record<string, LocalEnvelope>,
  symbolKey: string,
): Array<{ data: unknown; updatedAt: number }> {
  const chunks: Array<[number, unknown, number]> = [];
  let shardData: unknown = undefined;
  let shardUpdatedAt = 0;
  for (const [key, env] of Object.entries(docs)) {
    if (env === 'skip' || env === null) continue;
    if (drawingsListSymbolKey(key) !== symbolKey) continue;
    if (isDrawingsChunkKey(key)) {
      chunks.push([drawingsChunkIndex(key) ?? 0, env.data, env.updated_at]);
    } else {
      shardData = env.data;
      shardUpdatedAt = env.updated_at;
    }
  }
  chunks.sort((a, b) => a[0] - b[0]);
  const out = chunks.map(([, data, updatedAt]) => ({ data, updatedAt }));
  if (shardData !== undefined) {
    out.push({ data: shardData, updatedAt: shardUpdatedAt });
  }
  return out;
}

/**
 * Reconcile the cycle's merged drawings with local state that
 * changed while the pull was in flight (2026-12-09
 * delete-reappear race). The snapshot read before the pull
 * predates any delete (or new drawing) made during the pull, so
 * writing the merged result back verbatim resurrects the deleted
 * overlay and wipes its tombstone. Re-read the live tombstone
 * store + drawings store: union the tombstones into the merged
 * set, filter the merged lists by the unioned set, and keep
 * overlays drawn in the window (absent from the merged lists,
 * present locally). Also refreshes the tombstone envelopes in
 * `merged` so the fresh ids are pushed to the server this cycle
 * instead of next. A no-op when nothing changed in-window (the
 * union finds nothing new and the filter removes nothing).
 */
function reconcileDrawingsWriteback(
  mergedDrawings: DrawingsStore,
  mergedDeleted: DeletedDrawingsStore,
  merged: Record<string, SyncEnvelope>,
): { drawings: DrawingsStore; deleted: DeletedDrawingsStore } {
  const freshDeleted = loadDeletedDrawings();
  const freshStore = cleanDrawingsStore(loadDrawingsStore());
  const deleted: DeletedDrawingsStore = { ...mergedDeleted };
  const drawings: DrawingsStore = { ...mergedDrawings };
  for (const [symbolKey, ids] of Object.entries(freshDeleted)) {
    const unioned = mergeDeletedIds(deleted[symbolKey] ?? [], ids);
    if (unioned.length === 0) continue;
    const prev = deleted[symbolKey] ?? [];
    deleted[symbolKey] = unioned;
    if (hashValue(unioned) !== hashValue(prev)) {
      // Fresh ids arrived in-window: stamp now so the unioned set
      // is treated as newer than either snapshot stamp.
      const deletedKey = drawingsDeletedKey(symbolKey);
      const prevUpdatedAt = merged[deletedKey]?.updated_at ?? 0;
      merged[deletedKey] = makeEnvelope(
        unioned,
        Math.max(prevUpdatedAt, Date.now()),
      );
    }
  }
  for (const symbolKey of new Set([
    ...Object.keys(drawings),
    ...Object.keys(freshStore),
  ])) {
    const mergedList = drawings[symbolKey] ?? [];
    const seen = new Set(mergedList.map((o) => o.id));
    const kept = [...mergedList];
    for (const o of freshStore[symbolKey] ?? []) {
      if (!seen.has(o.id)) {
        kept.push(o);
        seen.add(o.id);
      }
    }
    drawings[symbolKey] = filterDeletedOverlays(
      kept,
      deleted[symbolKey] ?? [],
    );
  }
  return { drawings, deleted };
}

/** Max envelope updated_at across one symbol's docs in `docs`. */
function drawingsSymbolUpdatedAt(
  docs: Record<string, LocalEnvelope>,
  symbolKey: string,
): number {
  let max = 0;
  for (const [key, env] of Object.entries(docs)) {
    if (env === 'skip' || env === null) continue;
    if (drawingsListSymbolKey(key) === symbolKey) {
      max = Math.max(max, env.updated_at);
    }
  }
  return max;
}

function safeParseArray(raw: string): unknown {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Write merged data back to localStorage (envelope stripped). */
function writeLocalDoc(key: SyncDocKey, data: unknown): void {
  switch (key) {
    case 'drawings':
      saveDrawingsStore(cleanDrawingsStore(data));
      break;
    case 'watchlists': {
      // Both sides unparseable: mergeSyncDoc kept the local side, so
      // there is nothing valid to write — leave localStorage alone.
      const parsed = parseWatchlists(data);
      if (parsed !== null) saveWatchlists(parsed);
      break;
    }
    case 'appearance':
      saveChartAppearance(
        normalizeAppearance(
          (typeof data === 'object' && data !== null
            ? data
            : {}) as Parameters<typeof normalizeAppearance>[0],
        ),
      );
      break;
    case 'favorites': {
      const f = cleanFavorites(data);
      writeRaw(FAVORITE_TOOLS_KEY, JSON.stringify(f.tools));
      writeRaw(FAVORITE_INTERVALS_KEY, JSON.stringify(f.intervals));
      break;
    }
    case 'toolbar': {
      const t = cleanToolbar(data);
      const out: Record<keyof typeof TOOLBAR_KEYS, { x: number; y: number } | null> = {
        mobile: t.mobile === null ? null : { x: t.mobile.x, y: t.mobile.y },
        desktop:
          t.desktop === null ? null : { x: t.desktop.x, y: t.desktop.y },
        selectionBar:
          t.selectionBar === null
            ? null
            : { x: t.selectionBar.x, y: t.selectionBar.y },
      };
      for (const field of Object.keys(TOOLBAR_KEYS) as Array<
        keyof typeof TOOLBAR_KEYS
      >) {
        const pos = out[field];
        if (pos !== null) writeRaw(TOOLBAR_KEYS[field], JSON.stringify(pos));
      }
      break;
    }
  }
}

export interface SyncEngineOptions {
  onStatus: (info: SyncStatusInfo) => void;
  /** ms between sync cycles. Default 15000. */
  intervalMs?: number;
}

const SYNC_INTERVAL_MS = 15000;
const FETCH_TIMEOUT_MS = 8000;
const OFF_PROBE_MS = 60000;

/**
 * Master kill-switch for cross-device sync. FALSE since 2026-12-09
 * (Ryan decision: remove sync entirely, rebuild after the
 * architecture is re-discussed; server data kept as backup).
 * While false the engine never fetches /api/sync/*, never merges,
 * never pushes, and reports status 'off' (the status bar hides
 * the sync indicator). Sync code stays in the repo as reference
 * for the rebuild — do not delete files for this.
 */
const SYNC_ENABLED = false;

/**
 * Split a push payload into batches whose summed envelope bytes
 * stay under MAX_PUSH_BATCH_BYTES. The server caps one push
 * request at 1MB total — a large drawings store (~1.2MB on first
 * chunked sync) would trip it as a single request, so the engine
 * pushes in batches instead. Each batch is one POST; batches are
 * pushed in order and each is adopted as stored. A single doc is
 * always under the 256KB per-doc cap (chunking guarantees it), so
 * one doc can never overflow a batch on its own.
 */
const MAX_PUSH_BATCH_BYTES = 800 * 1024;

function splitPushBatches(
  docs: Record<string, SyncEnvelope>,
): Array<Record<string, SyncEnvelope>> {
  const batches: Array<Record<string, SyncEnvelope>> = [];
  let cur: Record<string, SyncEnvelope> = {};
  let curBytes = 0;
  for (const [key, env] of Object.entries(docs)) {
    const bytes = JSON.stringify(env).length;
    if (curBytes > 0 && curBytes + bytes > MAX_PUSH_BATCH_BYTES) {
      batches.push(cur);
      cur = {};
      curBytes = 0;
    }
    cur[key] = env;
    curBytes += bytes;
  }
  if (Object.keys(cur).length > 0) batches.push(cur);
  return batches;
}

export class SyncEngine {
  private timer: number | null = null;
  private inFlight: Promise<void> | null = null;
  private stopped = false;
  private status: SyncStatusInfo = {
    status: 'syncing',
    lastSyncedAt: null,
    lastError: null,
  };
  private meta: SyncMeta = loadMeta();
  private offProbeAt = 0;

  constructor(private opts: SyncEngineOptions) {}

  start(): void {
    if (this.timer !== null) return;
    if (!SYNC_ENABLED) {
      // Sync disabled (2026-12-09): report 'off' so the status bar
      // hides the sync indicator, and never start a cycle, a
      // timer, or any listener. No /api/sync/* traffic, ever.
      this.setStatus('off');
      return;
    }
    void this.syncNow();
    this.timer = window.setInterval(
      () => void this.syncNow(),
      this.opts.intervalMs ?? SYNC_INTERVAL_MS,
    );
    window.addEventListener('focus', this.onFocus);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('online', this.onFocus);
    window.addEventListener('beforeunload', this.onBeforeUnload);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    window.removeEventListener('focus', this.onFocus);
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('online', this.onFocus);
    window.removeEventListener('beforeunload', this.onBeforeUnload);
  }

  private onFocus = (): void => {
    void this.syncNow();
  };

  private onVisibility = (): void => {
    if (!document.hidden) void this.syncNow();
  };

  private onBeforeUnload = (): void => {
    this.flush();
  };

  /** One full cycle: pull, merge, push back what changed. Coalesces
   *  concurrent triggers. Never throws. */
  async syncNow(): Promise<void> {
    if (!SYNC_ENABLED) return;
    if (this.stopped) return;
    if (this.inFlight !== null) return this.inFlight;
    const run = this.cycle();
    this.inFlight = run;
    try {
      await run;
    } finally {
      if (this.inFlight === run) this.inFlight = null;
    }
  }

  private setStatus(status: SyncStatus, lastError: string | null = null): void {
    if (this.stopped) return;
    this.status = {
      status,
      lastSyncedAt:
        status === 'synced' ? Date.now() : this.status.lastSyncedAt,
      lastError,
    };
    this.opts.onStatus(this.status);
  }

  private async cycle(): Promise<void> {
    // Not configured: re-probe at most once a minute so a later
    // redeploy picks sync up without a reload.
    if (this.status.status === 'off') {
      if (Date.now() - this.offProbeAt < OFF_PROBE_MS) return;
      this.offProbeAt = Date.now();
    }
    this.setStatus('syncing');
    try {
      const { docs: local, drawingsSkipped } = readLocalEnvelopes(
        this.meta,
      );
      const pullRes = await fetch('/api/sync/pull', {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (pullRes.status === 503) {
        // Not configured: local-only mode, not an error.
        this.setStatus('off');
        return;
      }
      if (!pullRes.ok) throw new Error(`pull ${pullRes.status}`);
      const pullBody = (await pullRes.json()) as unknown;
      const serverDocs =
        typeof pullBody === 'object' && pullBody !== null
          ? ((pullBody as { docs?: unknown }).docs ?? {})
          : {};
      const serverEnvs: Record<string, SyncEnvelope | null> = {};
      for (const [key, value] of Object.entries(
        serverDocs as Record<string, unknown>,
      )) {
        serverEnvs[key] = isSyncEnvelope(value) ? value : null;
      }

      // Legacy single `drawings` row (migration source). Its contents
      // are split into per-symbol shards below and the row is deleted
      // only after the shard push is confirmed stored.
      const legacyEnv = serverEnvs['drawings'] ?? null;
      const legacyStore: DrawingsStore =
        legacyEnv !== null ? cleanDrawingsStore(legacyEnv.data) : {};

      const merged: Record<string, SyncEnvelope> = {};
      const applied: SyncDocKey[] = [];

      // Fixed documents (watchlists, appearance, favorites, toolbar).
      for (const key of FIXED_DOC_KEYS) {
        const localEnv = local[key];
        if (localEnv === 'skip') continue;
        let m = mergeSyncDoc(key, localEnv ?? null, serverEnvs[key] ?? null);
        if (m === null) continue;
        if (key === 'watchlists') {
          // Deletion propagation (tombstones): union the
          // deleted-ids sets (local + server) and drop any list
          // whose id is in the merged set — without this, the
          // additive union above re-adds a list deleted on
          // another device, because the server still holds it.
          // The filter is by id, so a genuinely new list (fresh
          // id) is kept.
          const localDeletedEnv = local[WATCHLISTS_DELETED_KEY];
          const serverDeletedEnv =
            serverEnvs[WATCHLISTS_DELETED_KEY] ?? null;
          const localDeleted =
            localDeletedEnv !== undefined &&
            localDeletedEnv !== null &&
            localDeletedEnv !== 'skip'
              ? cleanDeletedIds(localDeletedEnv.data)
              : [];
          const serverDeleted =
            serverDeletedEnv !== null
              ? cleanDeletedIds(serverDeletedEnv.data)
              : [];
          // In-window local changes (2026-12-09 delete-reappear
          // race): the snapshot predates list deletions made
          // during the pull. Union the live tombstone set in, or
          // the write-back below resurrects the deleted list and
          // wipes its tombstone.
          const snapshotDeletedIds = mergeDeletedIds(
            localDeleted,
            serverDeleted,
          );
          let freshDeletedWatchlists: string[] = [];
          try {
            freshDeletedWatchlists = loadDeletedWatchlists();
          } catch {
            freshDeletedWatchlists = [];
          }
          const mergedDeletedIds = mergeDeletedIds(
            snapshotDeletedIds,
            freshDeletedWatchlists,
          );
          const filtered = filterDeletedWatchlists(
            parseWatchlists(m.data),
            mergedDeletedIds,
          );
          if (filtered !== null) {
            m = { v: 1, updated_at: m.updated_at, data: filtered };
          }
          // In-window local changes, continued: keep lists created
          // during the pull (absent from the merged doc, present
          // locally) and prefer an active-list switch made in the
          // window — but only when it differs from the snapshot's
          // active list, so a newer server-side switch is not
          // overridden by a stale local value.
          try {
            const freshWatchlists = loadWatchlists();
            const mergedStore = parseWatchlists(m.data);
            if (mergedStore !== null) {
              const dead = new Set(mergedDeletedIds);
              const seenIds = new Set(
                mergedStore.lists.map((l) => l.id),
              );
              for (const l of freshWatchlists.lists) {
                if (seenIds.has(l.id) || dead.has(l.id)) continue;
                mergedStore.lists.push(l);
                seenIds.add(l.id);
              }
              const snapshotActiveId =
                localEnv !== undefined && localEnv !== null
                  ? parseWatchlists(localEnv.data)?.activeId
                  : undefined;
              if (
                snapshotActiveId !== undefined &&
                freshWatchlists.activeId !== snapshotActiveId &&
                seenIds.has(freshWatchlists.activeId)
              ) {
                mergedStore.activeId = freshWatchlists.activeId;
              }
              m = { v: 1, updated_at: m.updated_at, data: mergedStore };
            }
          } catch {
            // Fresh read failed: keep the snapshot merge.
          }
          if (mergedDeletedIds.length > 0) {
            const deletedUpdatedAt = Math.max(
              localDeletedEnv !== undefined &&
                localDeletedEnv !== null &&
                localDeletedEnv !== 'skip'
                ? localDeletedEnv.updated_at
                : 0,
              serverDeletedEnv?.updated_at ?? 0,
              // Fresh ids arrived in-window: stamp now so the
              // unioned set is treated as newer than either
              // snapshot stamp.
              mergedDeletedIds.length > snapshotDeletedIds.length
                ? Date.now()
                : 0,
            );
            merged[WATCHLISTS_DELETED_KEY] = makeEnvelope(
              mergedDeletedIds,
              deletedUpdatedAt,
            );
            saveDeletedWatchlists(mergedDeletedIds);
          }
        }
        if (key === 'favorites') {
          // Deletion propagation (tombstones), same shape as
          // watchlists — plus the revival handling that only
          // favorites needs: a favorite's id is fixed, so
          // re-favoriting removes it from the tombstone instead
          // of minting a fresh id (see resolveFavoritesDeletion).
          const localDeletedEnv = local[FAVORITES_DELETED_KEY];
          const serverDeletedEnv =
            serverEnvs[FAVORITES_DELETED_KEY] ?? null;
          const localDeletedInfo =
            localDeletedEnv !== undefined &&
            localDeletedEnv !== null &&
            localDeletedEnv !== 'skip'
              ? {
                  ids: cleanDeletedIds(localDeletedEnv.data),
                  updatedAt: localDeletedEnv.updated_at,
                }
              : null;
          const localDeletedUpdatedAt = localDeletedInfo?.updatedAt ?? 0;
          const serverDeletedUpdatedAt =
            serverDeletedEnv?.updated_at ?? 0;
          let localDeleted = localDeletedInfo?.ids ?? [];
          const serverDeleted =
            serverDeletedEnv !== null
              ? cleanDeletedIds(serverDeletedEnv.data)
              : [];
          // The server tombstone is newer than anything this
          // device has recorded: another device removed ids (a
          // re-favorite) after this device last changed its set
          // — trust the server set instead of unioning the stale
          // local ids back in. Only when the local set is
          // non-empty: an empty local set means this device
          // itself removed the ids (a revival, carried by the
          // favorites doc below), and must not be overwritten.
          if (
            serverDeletedEnv !== null &&
            localDeletedInfo !== null &&
            serverDeletedUpdatedAt > localDeletedUpdatedAt
          ) {
            localDeleted = serverDeleted;
            saveDeletedFavorites(serverDeleted);
          }
          const localFavUpdatedAt =
            localEnv !== undefined && localEnv !== null
              ? localEnv.updated_at
              : 0;
          const resolved = resolveFavoritesDeletion(
            cleanFavorites(m.data),
            localFavUpdatedAt,
            localDeleted,
            serverDeleted,
            serverDeletedUpdatedAt,
          );
          m = { v: 1, updated_at: m.updated_at, data: resolved.fav };
          // In-window local changes (2026-12-09 delete-reappear
          // race): the snapshot predates unfavorites /
          // re-favorites made during the pull. Let the newest
          // local intent win — ids unfavorited in-window stay in
          // the tombstone (and leave the favorites doc); ids
          // re-favorited in-window come back into the doc (and
          // leave the tombstone). The favorites envelope stamp is
          // bumped when the doc changed, so the server honours
          // the revival (resolveFavoritesDeletion requires the
          // favorites envelope to be newer than the tombstone).
          let reconciledFav = resolved.fav;
          let reconciledDeleted = resolved.deleted;
          try {
            const freshFav = cleanFavorites({
              tools: safeParseArray(readRaw(FAVORITE_TOOLS_KEY) ?? '[]'),
              intervals: safeParseArray(
                readRaw(FAVORITE_INTERVALS_KEY) ?? '[]',
              ),
            });
            const freshDeletedFav = loadDeletedFavorites();
            const freshFavIds = [...freshFav.tools, ...freshFav.intervals];
            reconciledDeleted = mergeDeletedIds(
              resolved.deleted,
              freshDeletedFav,
            ).filter((id) => !freshFavIds.includes(id));
            reconciledFav = {
              tools: mergeDeletedIds(
                resolved.fav.tools,
                freshFav.tools,
              ).filter((t) => !freshDeletedFav.includes(t)),
              intervals: mergeDeletedIds(
                resolved.fav.intervals,
                freshFav.intervals,
              ).filter((i) => !freshDeletedFav.includes(i)),
            };
            if (hashValue(reconciledFav) !== hashValue(resolved.fav)) {
              m = { v: 1, updated_at: Date.now(), data: reconciledFav };
            }
          } catch {
            // Fresh read failed: keep the snapshot resolution.
          }
          // Write the tombstone back whenever tombstone state
          // exists: a revival that emptied the set must still be
          // pushed (as an empty doc) so the server row clears
          // instead of re-adding the id on the next pull.
          const mergedDeletedIds = mergeDeletedIds(
            localDeleted,
            serverDeleted,
          );
          if (
            mergedDeletedIds.length > 0 ||
            reconciledDeleted.length > 0
          ) {
            const deletedUpdatedAt = Math.max(
              localDeletedUpdatedAt,
              serverDeletedUpdatedAt,
              resolved.deleted.length !== mergedDeletedIds.length
                ? localFavUpdatedAt
                : 0,
              hashValue(reconciledDeleted) !==
                hashValue(resolved.deleted)
                ? Date.now()
                : 0,
            );
            merged[FAVORITES_DELETED_KEY] = makeEnvelope(
              reconciledDeleted,
              deletedUpdatedAt,
            );
            saveDeletedFavorites(reconciledDeleted);
          }
        }
        merged[key] = m;
        if (
          localEnv === undefined ||
          localEnv === null ||
          hashValue(m.data) !== hashValue(localEnv.data)
        ) {
          writeLocalDoc(key, m.data);
          applied.push(key);
        }
      }

      // Drawings: per-symbol merge. A symbol's data is one shard
      // row when it fits, or chunk rows when it does not. The symbol
      // set is the union of local keys, server keys, and legacy-row
      // symbols — including symbols that only have a deleted-ids
      // doc (all of their drawings were deleted). For each symbol,
      // the local rows, the server rows, and the legacy list are
      // unioned into one list (never drops an overlay), then
      // re-split into rows for the push.
      if (!drawingsSkipped) {
        const symbols = new Set<string>();
        for (const key of Object.keys(local)) {
          const s =
            drawingsListSymbolKey(key) ?? drawingsDeletedSymbolKey(key);
          if (s !== null) symbols.add(s);
        }
        for (const key of Object.keys(serverEnvs)) {
          const s =
            drawingsListSymbolKey(key) ?? drawingsDeletedSymbolKey(key);
          if (s !== null) symbols.add(s);
        }
        for (const symbolKey of Object.keys(legacyStore)) {
          symbols.add(symbolKey);
        }

        const mergedDrawings: DrawingsStore = {};
        const mergedDeleted: DeletedDrawingsStore = {};
        let drawingsChanged = false;
        for (const symbolKey of symbols) {
          const localUpdatedAt = drawingsSymbolUpdatedAt(local, symbolKey);
          const serverUpdatedAt = drawingsSymbolUpdatedAt(
            serverEnvs,
            symbolKey,
          );
          const localList = mergeDrawingsSymbolLists(
            drawingsSymbolDocLists(local, symbolKey),
          );
          const serverList = mergeDrawingsSymbolLists(
            drawingsSymbolDocLists(serverEnvs, symbolKey),
          );
          // Same-id conflicts are one drawing edited twice: the
          // newer side wins (ties go to the server so both sides
          // agree). The pre-2026-12-09 rule re-id'd the incoming
          // copy, forking an undeletable duplicate per cycle.
          let mergedList = mergeDrawingsShard(
            localList,
            serverList,
            serverUpdatedAt >= localUpdatedAt
              ? 'keep-incoming'
              : 'keep-target',
          );
          // Fold the legacy row's list for this symbol into the merge.
          const legacyList = legacyStore[symbolKey];
          if (legacyList !== undefined) {
            mergedList = mergeDrawingsShard(
              mergedList,
              legacyList,
              (legacyEnv?.updated_at ?? 0) >=
                Math.max(localUpdatedAt, serverUpdatedAt)
                ? 'keep-incoming'
                : 'keep-target',
            );
          }
          // Deletion propagation (tombstones): union the
          // deleted-ids sets (local + server) and drop any overlay
          // whose id is in the merged set — without this, the
          // additive union above re-adds a drawing deleted on
          // another device, because the server still holds it. The
          // filter is by id, so a genuinely new drawing with the
          // same geometry (fresh id) is kept.
          const deletedKey = drawingsDeletedKey(symbolKey);
          const localDeletedEnv = local[deletedKey];
          const serverDeletedEnv = serverEnvs[deletedKey] ?? null;
          const localDeleted =
            localDeletedEnv !== undefined &&
            localDeletedEnv !== null &&
            localDeletedEnv !== 'skip'
              ? cleanDeletedIds(localDeletedEnv.data)
              : [];
          const serverDeleted =
            serverDeletedEnv !== null
              ? cleanDeletedIds(serverDeletedEnv.data)
              : [];
          const mergedDeletedIds = mergeDeletedIds(
            localDeleted,
            serverDeleted,
          );
          mergedList = filterDeletedOverlays(mergedList, mergedDeletedIds);
          if (mergedDeletedIds.length > 0) {
            mergedDeleted[symbolKey] = mergedDeletedIds;
            const deletedUpdatedAt = Math.max(
              localDeletedEnv !== undefined &&
                localDeletedEnv !== null &&
                localDeletedEnv !== 'skip'
                ? localDeletedEnv.updated_at
                : 0,
              serverDeletedEnv?.updated_at ?? 0,
            );
            merged[deletedKey] = makeEnvelope(
              mergedDeletedIds,
              deletedUpdatedAt,
            );
          }
          const updatedAt = Math.max(
            localUpdatedAt,
            serverUpdatedAt,
            legacyEnv?.updated_at ?? 0,
          );
          mergedDrawings[symbolKey] = mergedList;
          for (const [docKey, chunk] of Object.entries(
            splitDrawingsList(symbolKey, mergedList),
          )) {
            merged[docKey] = makeEnvelope(chunk, updatedAt);
          }
          const hasLocalDocs =
            drawingsSymbolDocLists(local, symbolKey).length > 0;
          if (
            !hasLocalDocs ||
            hashValue(mergedList) !== hashValue(localList) ||
            hashValue(mergedDeletedIds) !== hashValue(localDeleted)
          ) {
            drawingsChanged = true;
          }
        }
        if (drawingsChanged) {
          // In-window local changes (2026-12-09 delete-reappear
          // race): the snapshot predates deletes / new drawings
          // made during the pull. Reconcile before writing back,
          // or the merged result resurrects deleted overlays and
          // wipes their tombstones (see
          // reconcileDrawingsWriteback).
          const reconciled = reconcileDrawingsWriteback(
            mergedDrawings,
            mergedDeleted,
            merged,
          );
          writeLocalDoc('drawings', reconciled.drawings);
          saveDeletedDrawings(reconciled.deleted);
          applied.push('drawings');
        }
      }

      // Push back every merged doc the server doesn't already have
      // (local changes + merged-back union).
      const toPush: Record<string, SyncEnvelope> = {};
      for (const [key, env] of Object.entries(merged)) {
        const serverEnv = serverEnvs[key] ?? null;
        if (
          serverEnv === null ||
          hashValue(env.data) !== hashValue(serverEnv.data)
        ) {
          toPush[key] = env;
        }
      }
      if (Object.keys(toPush).length > 0) {
        // Batched: a large total (first chunked sync of a ~1.2MB
        // store) exceeds the server's 1MB per-request cap, so push
        // in <=800KB batches. A failed batch aborts the cycle (the
        // legacy row is NOT deleted) and the next cycle retries;
        // already-stored batches merge idempotently.
        for (const batch of splitPushBatches(toPush)) {
          const pushRes = await fetch('/api/sync/push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ docs: batch }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (pushRes.status === 503) {
            this.setStatus('off');
            return;
          }
          if (!pushRes.ok) throw new Error(`push ${pushRes.status}`);
          const pushBody = (await pushRes.json()) as unknown;
          const savedDocs =
            typeof pushBody === 'object' && pushBody !== null
              ? ((pushBody as { docs?: unknown }).docs ?? {})
              : {};
          // Adopt the server-stored envelopes as the synced state.
          for (const [key, env] of Object.entries(
            savedDocs as Record<string, unknown>,
          )) {
            if (isSyncEnvelope(env)) merged[key] = env;
          }
        }
      }

      // Migration cleanup: the legacy row's contents are now in shard
      // rows (pushed above, or already stored from an earlier cycle),
      // so delete it and stop pulling the 527KB row every cycle. A
      // failed delete is non-fatal — the row stays and the next cycle
      // retries; the shards already hold its contents, so the merge
      // is a no-op and nothing is lost.
      if (legacyEnv !== null) {
        try {
          const delRes = await fetch('/api/sync/push', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keys: ['drawings'] }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (delRes.ok) {
            // Drop the stale legacy meta entry (the row is gone).
            delete this.meta['drawings'];
          }
        } catch {
          // Network failure on delete: non-fatal, retry next cycle.
        }
      }

      // Meta = the converged state for every doc we merged.
      for (const [key, env] of Object.entries(merged)) {
        this.meta[key] = {
          updated_at: env.updated_at,
          hash: hashValue(env.data),
          fields:
            key === 'toolbar'
              ? toolbarFieldMeta(env.data)
              : undefined,
        };
      }
      saveMeta(this.meta);
      if (applied.length > 0) {
        window.dispatchEvent(
          new CustomEvent(SYNC_APPLIED_EVENT, { detail: { keys: applied } }),
        );
      }
      this.setStatus('synced');
    } catch (err) {
      // Offline / upstream failure: local data is untouched, retry
      // next tick. Never throw out of the engine.
      this.setStatus(
        'error',
        err instanceof Error ? err.message : 'sync failed',
      );
    }
  }

  /** Best-effort final push of local changes on unload (keepalive).
   *  Failures are silent — the next load retries. Drawings go out
   *  as per-symbol shards (never the legacy single doc). */
  private flush(): void {
    if (!SYNC_ENABLED) return;
    try {
      const { docs: local } = readLocalEnvelopes(this.meta);
      const toPush: Record<string, SyncEnvelope> = {};
      for (const [key, env] of Object.entries(local)) {
        if (env === 'skip' || env === null) continue;
        const meta = this.meta[key];
        if (meta === undefined || hashValue(env.data) !== meta.hash) {
          toPush[key] = env;
        }
      }
      if (Object.keys(toPush).length === 0) return;
      for (const batch of splitPushBatches(toPush)) {
        fetch('/api/sync/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ docs: batch }),
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      // Never throw on unload.
    }
  }
}

function readLocalEnvelopes(meta: SyncMeta): {
  /** Flat map: fixed doc keys + per-symbol drawings shard keys +
   *  per-symbol deleted-ids keys + the watchlists deleted-ids key. */
  docs: Record<string, LocalEnvelope>;
  /** True when the local drawings JSON is corrupt (all drawing
   *  shards are skipped that cycle). */
  drawingsSkipped: boolean;
} {
  const docs: Record<string, LocalEnvelope> = {};
  for (const key of FIXED_DOC_KEYS) {
    docs[key] = readLocalEnvelope(key, meta);
  }
  const { shards, skipped } = readLocalDrawingShards(meta);
  for (const [k, v] of Object.entries(shards)) docs[k] = v;
  // Deleted-ids (tombstone) docs, one per symbol with a non-empty
  // set. Read from the separate localStorage key (independent of
  // the drawings JSON, so a corrupt drawings store does not block
  // tombstone sync — and a tombstone must keep syncing even after
  // its symbol's drawings list is empty).
  const deletedStore = loadDeletedDrawings();
  for (const [symbolKey, ids] of Object.entries(deletedStore)) {
    if (ids.length === 0) continue;
    const docKey = drawingsDeletedKey(symbolKey);
    const entry = meta[docKey];
    docs[docKey] = makeEnvelope([...ids], stampFor(hashValue(ids), entry));
  }
  // Deleted-ids (tombstone) doc for watchlists, when the local set
  // is non-empty. Read from the separate localStorage key
  // (independent of the watchlists JSON, so a corrupt watchlists
  // store does not block tombstone sync — and a tombstone must keep
  // syncing even after its list is gone from the local store).
  const deletedWatchlists = loadDeletedWatchlists();
  if (deletedWatchlists.length > 0) {
    const entry = meta[WATCHLISTS_DELETED_KEY];
    docs[WATCHLISTS_DELETED_KEY] = makeEnvelope(
      [...deletedWatchlists],
      stampFor(hashValue(deletedWatchlists), entry),
    );
  }
  // Deleted-ids (tombstone) doc for favorites, when the local set
  // is non-empty. Same rule as watchlists: read from the separate
  // localStorage key (independent of the favorites JSON, so a
  // corrupt favorites store does not block tombstone sync — and a
  // tombstone must keep syncing even after its tool is gone from
  // the local store). An empty set is deliberately NOT pushed: a
  // revival is signalled by the favorites doc itself (the
  // re-favorited id is back in it with a newer stamp), and the
  // engine cycle + server resolve it from there.
  const deletedFavorites = loadDeletedFavorites();
  if (deletedFavorites.length > 0) {
    const entry = meta[FAVORITES_DELETED_KEY];
    docs[FAVORITES_DELETED_KEY] = makeEnvelope(
      [...deletedFavorites],
      stampFor(hashValue(deletedFavorites), entry),
    );
  }
  return { docs, drawingsSkipped: skipped };
}

function toolbarFieldMeta(
  data: unknown,
): Record<string, { updated_at: number; hash: string }> {
  const t = cleanToolbar(data);
  const out: Record<string, { updated_at: number; hash: string }> = {};
  const fields = { mobile: t.mobile, desktop: t.desktop, selectionBar: t.selectionBar };
  for (const [field, pos] of Object.entries(fields)) {
    if (pos === null) continue;
    out[field] = {
      updated_at: pos.updated_at,
      hash: hashValue({ x: pos.x, y: pos.y }),
    };
  }
  return out;
}

export function createSyncEngine(opts: SyncEngineOptions): SyncEngine {
  return new SyncEngine(opts);
}
