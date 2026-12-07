/**
 * lib/sync-engine.ts — client sync engine (browser only).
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
  loadDrawingsStore,
  saveChartAppearance,
  saveDrawingsStore,
  STORAGE_KEYS,
} from '@/lib/store';
import {
  loadWatchlists,
  parseWatchlists,
  saveWatchlists,
} from '@/lib/watchlists';
import {
  cleanDrawingsList,
  cleanDrawingsStore,
  cleanFavorites,
  cleanToolbar,
  drawingsShardKey,
  drawingsShardSymbolKey,
  hashValue,
  isDrawingsShardKey,
  isSyncEnvelope,
  makeEnvelope,
  mergeDrawingsShard,
  mergeSyncDoc,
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
 * Read local drawings as per-symbol shard envelopes
 * (`drawings:${source}:${symbol}` -> that symbol's overlay list).
 * `skipped` is true when the stored drawings JSON is corrupt: the
 * engine must not touch any drawing shard that cycle (it must not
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
    const shardKey = drawingsShardKey(symbolKey);
    const entry = meta[shardKey];
    shards[shardKey] = makeEnvelope(
      list,
      stampFor(hashValue(list), entry),
    );
  }
  return { shards, skipped: false };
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
        const m = mergeSyncDoc(key, localEnv ?? null, serverEnvs[key] ?? null);
        if (m === null) continue;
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

      // Drawings shards (one row per symbol). The shard set is the
      // union of local shards, server shards, and legacy-row symbols.
      if (!drawingsSkipped) {
        const shardKeys = new Set<string>();
        for (const key of Object.keys(local)) {
          if (isDrawingsShardKey(key)) shardKeys.add(key);
        }
        for (const key of Object.keys(serverEnvs)) {
          if (isDrawingsShardKey(key)) shardKeys.add(key);
        }
        for (const symbolKey of Object.keys(legacyStore)) {
          shardKeys.add(drawingsShardKey(symbolKey));
        }

        // Start from the local shards so symbols the merge does not
        // touch keep their local content; each shard below overwrites
        // its symbol with the merged list.
        const mergedDrawings: DrawingsStore = {};
        for (const [key, env] of Object.entries(local)) {
          if (!isDrawingsShardKey(key) || env === 'skip' || env === null) {
            continue;
          }
          const symbolKey = drawingsShardSymbolKey(key);
          if (symbolKey !== null) {
            mergedDrawings[symbolKey] = cleanDrawingsList(env.data);
          }
        }
        let drawingsChanged = false;
        for (const shardKey of shardKeys) {
          const symbolKey = drawingsShardSymbolKey(shardKey);
          if (symbolKey === null) continue;
          const localEnv = local[shardKey];
          if (localEnv === 'skip') continue;
          const serverEnv = serverEnvs[shardKey] ?? null;
          let m = mergeSyncDoc(shardKey, localEnv ?? null, serverEnv);
          // Fold the legacy row's list for this symbol into the merge.
          const legacyList = legacyStore[symbolKey];
          if (legacyList !== undefined) {
            const mergedList = mergeDrawingsShard(
              m === null ? null : m.data,
              legacyList,
            );
            m = {
              v: 1,
              updated_at: Math.max(
                m?.updated_at ?? 0,
                legacyEnv?.updated_at ?? 0,
              ),
              data: mergedList,
            };
          }
          if (m === null) continue;
          merged[shardKey] = m;
          const mergedList = cleanDrawingsList(m.data);
          mergedDrawings[symbolKey] = mergedList;
          const localList =
            localEnv === undefined || localEnv === null
              ? null
              : localEnv.data;
          if (
            localList === null ||
            hashValue(mergedList) !== hashValue(localList)
          ) {
            drawingsChanged = true;
          }
        }
        if (drawingsChanged) {
          writeLocalDoc('drawings', mergedDrawings);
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
        const pushRes = await fetch('/api/sync/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ docs: toPush }),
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
      fetch('/api/sync/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docs: toPush }),
        keepalive: true,
      }).catch(() => {});
    } catch {
      // Never throw on unload.
    }
  }
}

function readLocalEnvelopes(meta: SyncMeta): {
  /** Flat map: fixed doc keys + per-symbol drawings shard keys. */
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
