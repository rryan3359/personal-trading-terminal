/**
 * localStorage persistence for the terminal.
 *
 * No login, no database — the watchlist, drawings, indicator settings and
 * last-viewed symbol/interval all live in the browser's localStorage.
 * Every helper is defensive: a corrupt or unavailable storage must never
 * crash the app, it just falls back to the default.
 */

import {
  normalizeAppearance,
  type AppearanceSettings,
} from '@/lib/chart-appearance';
import {
  normalizeThemePreference,
  type ThemePreference,
} from '@/lib/theme';
import {
  DEFAULT_POSITION_SETTINGS,
  readPositionSettings,
  type PositionSettings,
} from '@/lib/position-calc';
import type { ChartType } from '@/lib/chart-config';
import {
  isInterval,
  type DataSourceId,
  type Interval,
} from '@/lib/types';

export const STORAGE_KEYS = {
  watchlist: 'ptt:watchlist',
  /** TW/US tickers on the stock watchlist (local-only list, no quotes). */
  stockWatchlist: 'ptt:stock-watchlist',
  lastStockQuotes: 'ptt:last-stock-quotes',
  /** Multi-list watchlist store (mobile full page); the default list
   *  inside it is the same data as `watchlist` + `stockWatchlist`
   *  above, which keep being written for rollback safety. */
  watchlists: 'ptt:watchlists-v1',
  drawings: 'ptt:drawings',
  drawingsVersion: 'ptt:drawings-version',
  /** Deleted overlay ids per symbol-key — the tombstones that make
   *  deletions propagate across devices (see lib/sync-merge.ts).
   *  The sync merge is an additive union, so without them a drawing
   *  deleted on one device is re-added from the other device's copy
   *  on the next sync (the server still holds it). */
  drawingsDeleted: 'ptt:drawings-deleted',
  /** Deleted watchlist ids — the tombstones that make list
   *  deletions propagate across devices (see lib/sync-merge.ts).
   *  Same rule as drawings: the sync merge is an additive union,
   *  so without them a list deleted on one device is re-added
   *  from the other device's copy on the next sync. */
  watchlistsDeleted: 'ptt:watchlists-deleted',
  /** Deleted favorite ids (tool + interval ids, one shared set —
   *  the two id spaces never overlap) — the tombstones that make
   *  unfavorites propagate across devices (see lib/sync-merge.ts).
   *  Same rule as drawings / watchlists: the sync merge is an
   *  additive union, so without them a tool unfavorited on one
   *  device is re-added from the other device's copy on the next
   *  sync. Unlike drawings / watchlists, a favorite's id is fixed,
   *  so re-favoriting REMOVES the id from this set
   *  (removeDeletedFavorite) instead of minting a fresh id. */
  favoritesDeleted: 'ptt:favorites-deleted',
  indicators: 'ptt:indicators',
  /** One-time migration flag (Ryan 2026-12-11): '1' once the
   *  ['MA','VOL'] old-default migration has been considered on this
   *  device. Without it, a ['MA','VOL'] the user turns on by choice
   *  after the migration would look identical to the old default
   *  and be wiped on the next reload. See app/page.tsx load. */
  indicatorsMigrated: 'ptt:indicators-migrated-v1',
  /** One-time migration flag (Ryan 2026-12-11): '1' once the old
   *  4-symbol default watchlist migration has been considered on
   *  this device. Without it, a 4-symbol list the user builds by
   *  choice after the migration would look identical to the old
   *  default and be upgraded to the 64-symbol default on the next
   *  reload. See app/page.tsx load. */
  watchlistsMigrated: 'ptt:watchlists-migrated-v1',
  lastSymbol: 'ptt:last-symbol',
  lastInterval: 'ptt:last-interval',
  /** Last-selected data source ('binance' | 'yahoo'), restored on load. */
  lastSource: 'ptt:last-source',
  magnet: 'ptt:magnet',
  lastOverlayStyle: 'ptt:last-overlay-style',
  /** Per-tool remembered drawing settings, keyed by DrawingTool
   *  name (2026-12-05 drawing-tool-memory, Ryan: each tool
   *  remembers its last settings). The legacy global key above
   *  is only the rollback path for a downgrade — it is written
   *  on every save but never read for a new drawing, so one
   *  tool's style can never leak into another tool. */
  lastOverlayStyleByTool: 'ptt:last-overlay-style-by-tool',
  /** Last-used position settings (account / risk / leverage / lot /
   *  qty precision + zone colours / text size / stats options), reused
   *  for the next new long/short position. */
  lastPositionInputs: 'ptt:last-position-inputs',
  chartType: 'ptt:chart-type',
  /** Chart appearance (colors, grid, axis font size) — see lib/chart-appearance.ts. */
  chartAppearance: 'ptt:chart-appearance',
  /** Theme preference ('system' | 'dark' | 'light') — see lib/theme.ts.
   *  No value saved yet means 'system' (follow the OS). */
  themePreference: 'ptt:theme-preference',
  /** Saved chart layouts (analysis centre 儲存／開啟, TV-style). */
  layouts: 'ptt:layouts',
  /** TV Stay-in-drawing-mode (Keep drawing) — Phase A P1. */
  keepDrawing: 'ptt:keep-drawing',
  /** Watchlist panel collapsed to a narrow rail (desktop md+ only).
   *  Persisted across reloads; the mobile drawer open state is
   *  transient and is NOT stored here. */
  watchlistCollapsed: 'ptt:watchlist-collapsed',
  /** Desktop floating favorites bar direction ('vertical' | 'horizontal').
   *  TV UI parity batch 1, item 5: desktop bar only, mobile bar stays
   *  vertical. Unknown stored values fall back to 'vertical'. */
  favoritesOrientation: 'ptt:favorites-orientation',
  /** UI language ('zh-TW' today; English is a later i18n task).
   *  Only values the UI actually ships are ever stored — the
   *  language picker never writes a language with no translations. */
  language: 'ptt:language',
} as const;

/** Current drawings-store format version. v1 was keyed `${symbol}:${interval}`. v2 keyed bare symbols with scope/interval. v3 replaces scope/interval with visibleIntervals + text. v4 keys `${source}:${symbol}` (TV scopes drawings per symbol+exchange). */
export const DRAWINGS_VERSION = '4';

/**
 * Drawings-store key for one source + symbol (v4). Bare-symbol keys
 * (v3) migrate to `binance:<symbol>` on load — Binance was the only
 * source that ever existed, so old data has no other source to
 * belong to (see migrateDrawingsIfNeeded).
 */
export function drawingsKey(source: DataSourceId, symbol: string): string {
  return `${source}:${symbol}`;
}

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function saveJSON(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full / unavailable (private mode) — non-fatal.
  }
}

export function loadString(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function saveString(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Non-fatal.
  }
}

/** Chart appearance (colors, grid, axis font size). Missing / corrupt
 *  fields fall back to DEFAULT_APPEARANCE, so old users upgrade with
 *  no visible change. */
export function getChartAppearance(): AppearanceSettings {
  return normalizeAppearance(
    loadJSON<Partial<AppearanceSettings>>(STORAGE_KEYS.chartAppearance, {}),
  );
}

export function saveChartAppearance(s: AppearanceSettings): void {
  saveJSON(STORAGE_KEYS.chartAppearance, s);
}

/** Theme preference ('system' | 'dark' | 'light'). Missing / corrupt
 *  falls back to 'system' (follow the OS) — see lib/theme.ts. */
export function getThemePreference(): ThemePreference {
  return normalizeThemePreference(
    loadString(STORAGE_KEYS.themePreference, 'system'),
  );
}

export function saveThemePreference(p: ThemePreference): void {
  saveString(STORAGE_KEYS.themePreference, p);
}

/**
 * Saved chart layouts (analysis centre 儲存／開啟). A layout is a
 * snapshot of the current view — symbol, interval, indicators, chart
 * type, appearance — stored under `ptt:layouts`. Drawings are NOT in
 * the snapshot: they already persist per symbol in `ptt:drawings`
 * and come back with the symbol. Validation is defensive: a corrupt
 * entry is dropped, never trusted.
 */
export interface SavedLayout {
  id: string;
  name: string;
  createdAt: number;
  symbol: string;
  interval: Interval;
  /** Data source; absent in layouts saved before sources existed
   *  (they were Binance-only, so loadLayouts defaults to 'binance'). */
  source?: DataSourceId;
  indicators: string[];
  chartType: ChartType;
  appearance: AppearanceSettings;
}

export function loadLayouts(): SavedLayout[] {
  const raw = loadJSON<unknown[]>(STORAGE_KEYS.layouts, []);
  if (!Array.isArray(raw)) return [];
  const out: SavedLayout[] = [];
  for (const v of raw) {
    if (typeof v !== 'object' || v === null) continue;
    const o = v as Record<string, unknown>;
    if (
      typeof o.id !== 'string' ||
      typeof o.name !== 'string' ||
      typeof o.symbol !== 'string' ||
      typeof o.interval !== 'string' ||
      !isInterval(o.interval) ||
      !Array.isArray(o.indicators) ||
      !o.indicators.every((i) => typeof i === 'string') ||
      (o.chartType !== 'candle_solid' && o.chartType !== 'area') ||
      typeof o.appearance !== 'object' ||
      o.appearance === null
    ) {
      continue;
    }
    out.push({
      id: o.id,
      name: o.name,
      createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
      symbol: o.symbol,
      interval: o.interval,
      // Old layouts have no source field; they were Binance-only.
      source:
        o.source === 'yahoo' || o.source === 'binance' || o.source === 'okx'
          ? o.source
          : 'binance',
      indicators: o.indicators as string[],
      chartType: o.chartType === 'area' ? 'area' : 'candle_solid',
      appearance: normalizeAppearance(
        o.appearance as Partial<AppearanceSettings>,
      ),
    });
  }
  return out;
}

export function saveLayouts(layouts: SavedLayout[]): void {
  saveJSON(STORAGE_KEYS.layouts, layouts);
}

export function newOverlayId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `ov-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffff).toString(16)}`;
  }
}

/** Magnet (snap-to-price) mode for drawing tools. Single magnet
 * (2026-12-10, Ryan's decision): on or off only, no weak/strong
 * split. Snap target is the nearest OHLC, single 24px distance. */
export type MagnetMode = 'off' | 'on';

export function getMagnetMode(): MagnetMode {
  const v = loadString(STORAGE_KEYS.magnet, 'on');
  // Old installs saved 'weak' / 'strong' — both mean on now.
  return v === 'off' ? 'off' : 'on';
}

export function saveMagnetMode(mode: MagnetMode): void {
  saveString(STORAGE_KEYS.magnet, mode);
}

/** Desktop floating favorites bar direction (TV UI parity batch 1,
 *  item 5). Same loadString pattern as the magnet mode. */
export type FavoritesOrientation = 'vertical' | 'horizontal';

export function getFavoritesOrientation(): FavoritesOrientation {
  return loadString(STORAGE_KEYS.favoritesOrientation, 'vertical') ===
    'horizontal'
    ? 'horizontal'
    : 'vertical';
}

export function saveFavoritesOrientation(
  orientation: FavoritesOrientation,
): void {
  saveString(STORAGE_KEYS.favoritesOrientation, orientation);
}

/** Keep drawing (TV Stay-in-drawing-mode): when on, finishing any
 *  drawing re-arms the tool instead of disarming (page.tsx ORs it
 *  into `continuousDraw`). Stored as '1' / '0'. */
export function getKeepDrawing(): boolean {
  return loadString(STORAGE_KEYS.keepDrawing, '0') === '1';
}

export function saveKeepDrawing(on: boolean): void {
  saveString(STORAGE_KEYS.keepDrawing, on ? '1' : '0');
}

/** Last-used drawing style, reused for the next new drawing. */
export interface LastOverlayStyle {
  color: string;
  size: number;
  style: 'solid' | 'dashed' | 'dotted';
  /** Line opacity (0–1). The line color is stored as hex + this opacity. */
  opacity: number;
  /** Rectangle fill opacity (0.05–0.4). */
  fillOpacity: number;
  /** Stage F: explicit fill colour for closed shapes (hex). Absent =
   *  the fill follows the line colour. */
  fillColor?: string;
}

export const DEFAULT_OVERLAY_STYLE: LastOverlayStyle = {
  color: '#2962ff',
  size: 1,
  style: 'solid',
  opacity: 1,
  fillOpacity: 0.08,
};

export function getLastOverlayStyle(): LastOverlayStyle {
  const saved = loadJSON<Partial<LastOverlayStyle>>(
    STORAGE_KEYS.lastOverlayStyle,
    {},
  );
  return { ...DEFAULT_OVERLAY_STYLE, ...saved };
}

export function saveLastOverlayStyle(style: LastOverlayStyle): void {
  saveJSON(STORAGE_KEYS.lastOverlayStyle, style);
}

/**
 * Last-used position settings, reused for the next new long/short
 * position (same pattern as the last overlay style). The values are
 * neutral defaults (account 10,000 USDT / risk 1% / leverage 1) —
 * not Ryan's actual account; he sets his own in the dialog.
 */
export function getLastPositionInputs(): PositionSettings {
  const saved = loadJSON<Partial<PositionSettings>>(
    STORAGE_KEYS.lastPositionInputs,
    {},
  );
  return readPositionSettings({
    ...DEFAULT_POSITION_SETTINGS,
    ...saved,
  });
}

export function saveLastPositionInputs(settings: PositionSettings): void {
  saveJSON(STORAGE_KEYS.lastPositionInputs, settings);
}

export type OverlayScope = 'symbol' | 'interval';

/** Text attached to a drawing (Phase 2). Rendered by an accompanying
 *  textAnnotation overlay (line tools), an in-box label (rectangle), or
 *  the level labels (fibonacci). `italic` renders via the canvas font
 *  string weight slot ('italic' / 'italic bold') — klinecharts has no
 *  separate italic style. */
export interface OverlayText {
  content: string;
  color: string;
  /** Font size in px. */
  size: number;
  bold: boolean;
  italic: boolean;
  alignV: 'top' | 'middle' | 'bottom';
  alignH: 'left' | 'center' | 'right';
}

export const DEFAULT_OVERLAY_TEXT: OverlayText = {
  content: '',
  color: '#d1d4dc',
  size: 12,
  bold: false,
  italic: false,
  alignV: 'middle',
  alignH: 'center',
};

/** Font style of a text annotation (content excluded — content is
 *  each annotation's own text, not a setting). */
export interface LastTextStyle {
  color: string;
  /** Font size in px. */
  size: number;
  bold: boolean;
  italic: boolean;
}

/** Per-tool remembered settings (2026-12-05 drawing-tool-memory):
 *  line/fill style for every tool, plus text style for text tools.
 *  Stored under `ptt:last-overlay-style-by-tool`, keyed by
 *  DrawingTool name. */
export interface ToolMemory {
  style: LastOverlayStyle;
  text?: LastTextStyle;
}

/**
 * This tool's remembered settings. Style fallback chain: the
 * tool's own entry -> the built-in default. There is deliberately
 * NO fallback to the legacy global last style: that value is
 * another tool's last style, and reading it here would leak one
 * tool's settings into a different tool's next drawing (probe
 * 2026-12-05: a rectangle drawn after a red segment came out red).
 * A tool never edited starts from the default, exactly as the
 * task specifies ("沒有才用預設"). The legacy global key is still
 * written by saveLastOverlayStyleForTool as the rollback path for
 * a downgrade, never read by this getter.
 * Text falls back to the default text style when the tool has no
 * entry.
 */
export function getToolMemory(tool: string): ToolMemory {
  const all = loadJSON<Record<string, Partial<ToolMemory>>>(
    STORAGE_KEYS.lastOverlayStyleByTool,
    {},
  );
  const entry = all[tool] ?? {};
  const style: LastOverlayStyle = {
    ...DEFAULT_OVERLAY_STYLE,
    ...(entry.style ?? {}),
  };
  const savedText = entry.text;
  const text: LastTextStyle | undefined =
    savedText !== undefined
      ? {
          color: savedText.color ?? DEFAULT_OVERLAY_TEXT.color,
          size:
            typeof savedText.size === 'number'
              ? savedText.size
              : DEFAULT_OVERLAY_TEXT.size,
          bold: savedText.bold ?? DEFAULT_OVERLAY_TEXT.bold,
          italic: savedText.italic ?? DEFAULT_OVERLAY_TEXT.italic,
        }
      : undefined;
  return text === undefined ? { style } : { style, text };
}

/** Remember this tool's line/fill style. Also refreshes the legacy
 *  global key (rollback path for a downgrade — it is no longer read
 *  by getToolMemory, so it can never leak across tools). */
export function saveLastOverlayStyleForTool(
  tool: string,
  style: LastOverlayStyle,
): void {
  const all = loadJSON<Record<string, Partial<ToolMemory>>>(
    STORAGE_KEYS.lastOverlayStyleByTool,
    {},
  );
  all[tool] = { ...(all[tool] ?? {}), style: { ...style } };
  saveJSON(STORAGE_KEYS.lastOverlayStyleByTool, all);
  saveLastOverlayStyle(style);
}

/** Remember this tool's text style (textAnnotation). */
export function saveLastTextStyleForTool(
  tool: string,
  text: LastTextStyle,
): void {
  const all = loadJSON<Record<string, Partial<ToolMemory>>>(
    STORAGE_KEYS.lastOverlayStyleByTool,
    {},
  );
  all[tool] = { ...(all[tool] ?? {}), text: { ...text } };
  saveJSON(STORAGE_KEYS.lastOverlayStyleByTool, all);
}

/** Line/border style of one drawing. */
export interface OverlayStylePatch {
  /** Main line / border color (hex). */
  color: string;
  /** Line width in px (1–4). */
  size: number;
  /** Line type. 'dotted' renders as dashed + dashedValue [1, 4]. */
  style: 'solid' | 'dashed' | 'dotted';
  /** Line opacity (0–1). Defaults to 1 when missing (old saves). */
  opacity?: number;
}

/**
 * One saved drawing (v3). New fields are all optional so v1 data
 * ({name, points} only) still loads: missing id is generated, missing
 * styles fall back to the last-used style, missing visibleIntervals
 * means 'shown on every interval'.
 */
export interface SavedOverlay {
  id: string;
  /** klinecharts overlay name, e.g. "segment", "rectangle". */
  name: string;
  points: Array<{ timestamp: number; value: number }>;
  styles?: OverlayStylePatch;
  lock?: boolean;
  visible?: boolean;
  /** Extras: rectangle fillOpacity, fibonacci levels, measure intervalMs. */
  extendData?: Record<string, unknown>;
  /**
   * Intervals this overlay is shown on. undefined = every interval.
   * Replaces the v2 scope/interval pair (migrated on load).
   */
  visibleIntervals?: string[];
  /** Attached text (Phase 2). Absent / empty content = no text. */
  text?: OverlayText;
  /**
   * @deprecated v2 only. Read by the v2 -> v3 migration, then deleted.
   * 'symbol' (default): shown on every interval. 'interval': only on `interval`.
   */
  scope?: OverlayScope;
  /** @deprecated v2 only, see `scope`. */
  interval?: string;
  /**
   * Draw level (klinecharts zLevel). Missing = 0 (old saves). Bring to
   * front / send to back move this above the current max / below the min.
   */
  zLevel?: number;
}

/**
 * All drawings, keyed by `${source}:${symbol}` (v4). Each overlay
 * carries its own visibleIntervals, so one per-source symbol-level
 * list serves every timeframe.
 */
export type DrawingsStore = Record<string, SavedOverlay[]>;

export function loadDrawingsStore(): DrawingsStore {
  migrateDrawingsIfNeeded();
  return loadJSON<DrawingsStore>(STORAGE_KEYS.drawings, {});
}

export function saveDrawingsStore(store: DrawingsStore): void {
  saveJSON(STORAGE_KEYS.drawings, store);
}

/**
 * Deleted overlay ids, keyed by `${source}:${symbol}` (v4). The
 * tombstones that make deletions propagate: the sync merge is an
 * additive union, so without them a drawing deleted on one device
 * is re-added from the other device's copy on the next sync (the
 * server still holds it). When the user deletes an overlay, its id
 * is appended here; the sync merge unions the sets across devices
 * and filters the merged drawings list by them (lib/sync-merge.ts
 * filterDeletedOverlays, lib/sync-engine.ts, and the server push
 * route all apply the same rule).
 *
 * The set is append-only and deliberately NOT pruned: an id may
 * only be dropped once it is absent from every drawings list any
 * device has seen, and a device that has not synced yet could
 * still hold the overlay — dropping the tombstone early would let
 * that device resurrect it. Each id is ~25 bytes, so even 1,000
 * deletions are ~25KB, far under the 256KB per-doc cap; the set
 * stays small for a single user. A genuinely new drawing with the
 * same geometry gets a fresh id, so it is never caught by a
 * tombstone for the old one.
 *
 * Known limitation: undoing a deletion does not remove the
 * tombstone (the union merge cannot express "un-delete"), so a
 * drawing restored by undo disappears again on the next sync.
 * Re-drawing the same line works — it gets a fresh id.
 */
export type DeletedDrawingsStore = Record<string, string[]>;

export function loadDeletedDrawings(): DeletedDrawingsStore {
  return loadJSON<DeletedDrawingsStore>(STORAGE_KEYS.drawingsDeleted, {});
}

export function saveDeletedDrawings(store: DeletedDrawingsStore): void {
  // Append-only enforcement (2026-12-09 delete-reappear race): the
  // set must never shrink through this function. A sync cycle
  // writing back a pre-pull snapshot would otherwise wipe
  // tombstones recorded while the pull was in flight, resurrecting
  // the deleted overlay. Union the incoming set with the currently
  // stored one; no caller removes ids (the set is append-only by
  // design, see above), so unioning is always safe.
  const cur = loadDeletedDrawings();
  const next: DeletedDrawingsStore = { ...cur };
  for (const [symbolKey, ids] of Object.entries(store)) {
    const seen = new Set(next[symbolKey] ?? []);
    const out = [...(next[symbolKey] ?? [])];
    for (const id of ids ?? []) {
      if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    if (out.length > 0) next[symbolKey] = out;
  }
  saveJSON(STORAGE_KEYS.drawingsDeleted, next);
}

/**
 * Record overlay ids as deleted for one symbol-key. Appends to the
 * symbol's tombstone set (deduped). Called by the user-facing
 * delete paths in lib/drawing-controller.ts; the sync engine picks
 * the set up and syncs it as `drawings:<source>:<symbol>:deleted`.
 */
export function recordDeletedDrawingIds(
  symbolKey: string,
  ids: string[],
): void {
  if (ids.length === 0) return;
  const store = loadDeletedDrawings();
  const cur = store[symbolKey] ?? [];
  const seen = new Set(cur);
  let changed = false;
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
    seen.add(id);
    cur.push(id);
    changed = true;
  }
  if (changed) {
    store[symbolKey] = cur;
    saveDeletedDrawings(store);
  }
}

/**
 * Deleted watchlist ids (flat list — there is only one watchlists
 * document, not one per symbol). The tombstones that make list
 * deletions propagate: the sync merge is an additive union, so
 * without them a list deleted on one device is re-added from the
 * other device's copy on the next sync (the server still holds
 * it). When the user deletes a list, its id is appended here; the
 * sync merge unions the sets across devices and filters the merged
 * watchlists by them (lib/sync-merge.ts filterDeletedWatchlists,
 * lib/sync-engine.ts, and the server push route all apply the
 * same rule).
 *
 * The set is append-only and deliberately NOT pruned: an id may
 * only be dropped once it is absent from every watchlist store
 * any device has seen, and a device that has not synced yet could
 * still hold the list — dropping the tombstone early would let
 * that device resurrect it. Each id is ~36 bytes, so even 1,000
 * deletions are ~36KB, far under the 256KB per-doc cap. A
 * genuinely new list gets a fresh id, so it is never caught by a
 * tombstone for the old one.
 *
 * Known limitation: undoing a deletion does not remove the
 * tombstone (the union merge cannot express "un-delete"), so a
 * list restored by undo disappears again on the next sync.
 * Re-creating the list works — it gets a fresh id.
 */
export function loadDeletedWatchlists(): string[] {
  const v = loadJSON<unknown>(STORAGE_KEYS.watchlistsDeleted, []);
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of v) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function saveDeletedWatchlists(ids: string[]): void {
  // Append-only enforcement (2026-12-09 delete-reappear race):
  // same reason as saveDeletedDrawings — a stale snapshot
  // write-back must never wipe tombstones recorded while the pull
  // was in flight. No caller removes ids from this set (a deleted
  // list is rebuilt under a fresh id), so unioning with the stored
  // set is safe.
  const cur = loadDeletedWatchlists();
  const seen = new Set(cur);
  const next = [...cur];
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  saveJSON(STORAGE_KEYS.watchlistsDeleted, next);
}

/**
 * Record one watchlist id as deleted. Appends to the tombstone
 * set (deduped). Called by the user-facing delete path in
 * app/page.tsx (deleteList); the sync engine picks the set up
 * and syncs it as `watchlists:deleted`.
 */
export function recordDeletedWatchlist(id: string): void {
  if (typeof id !== 'string' || id === '') return;
  const cur = loadDeletedWatchlists();
  if (cur.includes(id)) return;
  cur.push(id);
  saveDeletedWatchlists(cur);
}

/**
 * Deleted favorite ids (tool + interval ids, one shared set).
 * The tombstones that make unfavorites propagate: the sync merge
 * is an additive union, so without them a tool unfavorited on
 * one device is re-added from the other device's copy on the
 * next sync (the server still holds it). When the user
 * unfavorites a tool / interval, its id is appended here; the
 * sync merge unions the sets across devices and filters the
 * merged favorites by them (lib/sync-merge.ts
 * resolveFavoritesDeletion, lib/sync-engine.ts, and the server
 * push route all apply the same rule).
 *
 * Unlike drawings / watchlists, a favorite's id is FIXED, so the
 * set is NOT append-only: re-favoriting a tool removes its id
 * from the set (removeDeletedFavorite), otherwise the tombstone
 * would filter the re-favorite out again on the next sync. The
 * merge still converges: a re-favorite is only honoured when the
 * re-favoriting side's favorites envelope is newer than the
 * tombstone it revives (resolveFavoritesDeletion), so a stale
 * copy can never resurrect an unfavorite.
 */
export function loadDeletedFavorites(): string[] {
  const v = loadJSON<unknown>(STORAGE_KEYS.favoritesDeleted, []);
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of v) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function saveDeletedFavorites(ids: string[]): void {
  saveJSON(STORAGE_KEYS.favoritesDeleted, ids);
}

/**
 * Record one favorite id as unfavorited. Appends to the
 * tombstone set (deduped). Called by the user-facing unfavorite
 * paths (DrawingBar toggleFavorite, MobileCapsules
 * toggleFavoriteInterval); the sync engine picks the set up and
 * syncs it as `favorites:deleted`.
 */
export function recordDeletedFavorite(id: string): void {
  if (typeof id !== 'string' || id === '') return;
  const cur = loadDeletedFavorites();
  if (cur.includes(id)) return;
  cur.push(id);
  saveDeletedFavorites(cur);
}

/**
 * Remove one favorite id from the tombstone set. Called when the
 * user re-favorites a tool / interval: the fixed id must leave
 * the tombstone or the next sync filters the re-favorite out
 * again. A no-op when the id is not in the set.
 */
export function removeDeletedFavorite(id: string): void {
  if (typeof id !== 'string' || id === '') return;
  const cur = loadDeletedFavorites();
  const next = cur.filter((x) => x !== id);
  if (next.length !== cur.length) saveDeletedFavorites(next);
}

/**
 * Convert one v2 (or v1-shaped) overlay to v3 in place: scope/interval
 * become visibleIntervals, then the legacy fields are deleted. Already-v3
 * overlays pass through unchanged, so the migration is idempotent and
 * safe to retry. Returns null for entries that are not drawings.
 */
function migrateOverlayToV3(
  o: Record<string, unknown>,
): SavedOverlay | null {
  if (typeof o?.name !== 'string' || !Array.isArray(o?.points)) return null;
  const next: SavedOverlay = {
    ...(o as unknown as SavedOverlay),
    name:
      o.name === 'fibonacciLine' ? 'fibonacciRetracement' : o.name,
  };
  if (next.visibleIntervals === undefined) {
    if (next.scope === 'interval' && typeof next.interval === 'string') {
      next.visibleIntervals = [next.interval];
    }
    // scope 'symbol' or missing -> undefined (shown on every interval).
  }
  delete next.scope;
  delete next.interval;
  return next;
}

/**
 * Canonical geometry fingerprint of one overlay: name + points with
 * each point rebuilt as `{timestamp, value}` in that fixed key
 * order. Key order MUST NOT matter: Postgres JSONB reorders object
 * keys by (length, bytewise) on the round-trip through Supabase, so
 * a point stored as `{timestamp, value}` comes back as
 * `{value, timestamp}` — the same geometry, a different
 * JSON.stringify. The old fingerprint compared the raw objects, so
 * every sync cycle saw the server's copy as "same id, different
 * content" and re-id'd it, duplicating the displayed symbol's
 * drawings once per cycle (SOLUSDT x1289, 2026-12-07).
 */
function overlayFingerprint(o: SavedOverlay): string {
  return JSON.stringify({
    name: o.name,
    points: o.points.map((p) => ({
      timestamp: p.timestamp,
      value: p.value,
    })),
  });
}

/**
 * What to do when `incoming` holds an overlay with an id already
 * in `target` but a genuinely different geometry (2026-12-09,
 * sync LWW fix):
 * - 'keep-both' — the pre-2026-12-09 policy: keep both by re-id'ing
 *   the incoming one. Used ONLY by the one-shot local store
 *   migrations below (v3/v4): a migration must never drop a
 *   drawing, and it runs once per version bump, so a re-id there
 *   can never fork across sync cycles.
 * - 'keep-target' — the incoming version loses: the target's
 *   (older / local) version stands. Used by sync merges when the
 *   target side's envelope is newer.
 * - 'keep-incoming' — the incoming version wins and REPLACES the
 *   target's version in place (same list position, so restore
 *   order is stable). Used by sync merges when the incoming
 *   side's envelope is newer.
 *
 * Same id + different geometry on a single-user terminal is one
 * drawing edited twice, not two drawings — the newer edit wins.
 * The old 'keep-both' rule was a leftover from the 2026-12-07
 * JSONB key-order bug (same id, different JSON string, same
 * geometry — a false conflict); the canonical fingerprint has
 * since made that case a dedup skip, and keeping both on a REAL
 * conflict forked an undeletable copy per sync cycle (drag an
 * overlay -> its server copy is re-id'd -> delete tombstones
 * only the original id -> the copy comes back on the next pull).
 */
export type OverlayConflictMode = 'keep-both' | 'keep-target' | 'keep-incoming';

/**
 * Merge `incoming` overlays into `target` in place, deduping by id
 * AND by geometry. Same id + same geometry: skip (already there).
 * Same geometry under a different id: skip too — it is a duplicate,
 * not a distinct drawing (this collapses the copies the JSONB
 * key-order bug created, and guards the merge against any future
 * duplicate-creating path). Same id but genuinely different
 * geometry: resolved by `onConflict` (default 'keep-both', the
 * migration policy — see OverlayConflictMode; sync callers pass
 * 'keep-target' / 'keep-incoming' by envelope updated_at).
 *
 * Exported for the cross-device sync merge (lib/sync-merge.ts),
 * which reuses exactly this dedup policy so a phone/computer merge
 * never drops a drawing — same rule as the v3/v4 migrations above.
 */
export function mergeOverlayLists(
  target: SavedOverlay[],
  incoming: SavedOverlay[],
  onConflict: OverlayConflictMode = 'keep-both',
): SavedOverlay[] {
  const seenIds = new Set(target.map((o) => o.id));
  const seenFingerprints = new Set(target.map(overlayFingerprint));
  const indexById = new Map(target.map((o, i) => [o.id, i] as const));
  for (const o of incoming) {
    if (typeof o?.name !== 'string' || !Array.isArray(o?.points)) continue;
    const fp = overlayFingerprint(o);
    // Geometry dedup: an identical drawing (same name + points) is
    // already here under some id — skip it.
    if (seenFingerprints.has(fp)) continue;
    if (!seenIds.has(o.id)) {
      target.push(o);
      seenIds.add(o.id);
      seenFingerprints.add(fp);
      indexById.set(o.id, target.length - 1);
      continue;
    }
    // Same id, genuinely different geometry: a real conflict —
    // one drawing edited twice. Resolve by onConflict.
    if (onConflict === 'keep-both') {
      const copy = { ...o, id: newOverlayId() };
      target.push(copy);
      seenIds.add(copy.id);
      seenFingerprints.add(fp);
      indexById.set(copy.id, target.length - 1);
    } else if (onConflict === 'keep-incoming') {
      const idx = indexById.get(o.id);
      if (idx === undefined) continue;
      const oldFp = overlayFingerprint(target[idx]);
      target[idx] = o;
      // Maintain the fingerprint set: drop the old geometry only
      // when no other overlay still has it, or a genuinely new
      // drawing re-using that geometry (fresh id) would be
      // skipped as a duplicate.
      if (
        !target.some(
          (t, i) => i !== idx && overlayFingerprint(t) === oldFp,
        )
      ) {
        seenFingerprints.delete(oldFp);
      }
      seenFingerprints.add(fp);
    }
    // 'keep-target': skip the incoming version.
  }
  return target;
}

/**
 * v1/v2 -> v3 normalization, extracted verbatim from the old
 * one-shot migration (v1 keys were `${symbol}:${interval}` with
 * {name, points} overlays; v2 keys are bare symbols with scope /
 * interval per overlay; v3 replaces scope/interval with
 * visibleIntervals). Identical v1 overlays (same symbol/name/points)
 * are deduped by JSON fingerprint. The `:` split only applies when
 * the suffix is a real interval — a v4 `source:symbol` key
 * (`binance:BTCUSDT`) must never be misread as a v1 key.
 */
function migrateStoreToV3(old: DrawingsStore): DrawingsStore {
  const merged: DrawingsStore = {};
  const seen = new Set<string>();
  for (const [key, list] of Object.entries(old)) {
    if (!Array.isArray(list)) continue;
    const sep = key.lastIndexOf(':');
    const suffix = sep > 0 ? key.slice(sep + 1) : '';
    if (sep <= 0 || !isInterval(suffix)) {
      // Already v2/v3 format (bare symbol key) — or a scoped v4
      // key: convert each overlay, merge into any list already
      // built for this key (a v1 key for the same symbol may have
      // been processed first).
      merged[key] = mergeOverlayLists(
        merged[key] ?? [],
        (list as unknown as Array<Record<string, unknown>>)
          .map(migrateOverlayToV3)
          .filter((o): o is SavedOverlay => o !== null),
      );
      continue;
    }
    const symbol = key.slice(0, sep);
    const interval = suffix;
    const target = (merged[symbol] ??= []);
    for (const o of list as unknown as Array<Record<string, unknown>>) {
      if (typeof o?.name !== 'string' || !Array.isArray(o?.points)) continue;
      const name =
        o.name === 'fibonacciLine' ? 'fibonacciRetracement' : o.name;
      const points = o.points as SavedOverlay['points'];
      const fingerprint = JSON.stringify({ symbol, name, points });
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      target.push({
        id: newOverlayId(),
        name,
        points,
        visibleIntervals: [interval],
      });
    }
  }
  return merged;
}

/**
 * v3 -> v4: drawings were keyed by bare symbol, so BTCUSDT on
 * Binance and Bybit shared one list. Re-key to
 * `${source}:${symbol}`; old data has no source, and Binance was
 * the only source that ever existed, so bare keys migrate to
 * `binance:<symbol>`. Keys already containing ':' are left alone
 * (idempotent — a half-done migration is safe to retry). Drawings
 * are never dropped by the migration itself — only the key changes.
 */
function migrateStoreToV4(store: DrawingsStore): DrawingsStore {
  const out: DrawingsStore = {};
  for (const [key, list] of Object.entries(store)) {
    if (!Array.isArray(list)) continue;
    if (key.includes(':')) {
      out[key] = mergeOverlayLists(
        out[key] ?? [],
        list as SavedOverlay[],
      );
      continue;
    }
    const targetKey = drawingsKey('binance', key);
    out[targetKey] = mergeOverlayLists(
      out[targetKey] ?? [],
      list as SavedOverlay[],
    );
  }
  return out;
}

/**
 * Stepwise drawings migration, run on every loadDrawingsStore().
 * v1 keys were `${symbol}:${interval}` with {name, points}
 * overlays; v2 keys are bare symbols with scope / interval per
 * overlay; v3 replaces scope/interval with visibleIntervals; v4
 * keys `${source}:${symbol}`. Runs in steps by the version marker
 * so each step only sees the shapes it understands: the v1 split
 * never runs on a store that already holds v4 keys. Drawings are
 * never dropped by the migration itself — only entries without a
 * name/points are skipped. The version marker stops repeat runs,
 * and each step is idempotent, so a half-done migration is safe to
 * retry.
 */
export function migrateDrawingsIfNeeded(): void {
  try {
    const version = window.localStorage.getItem(
      STORAGE_KEYS.drawingsVersion,
    );
    if (version === DRAWINGS_VERSION) {
      return;
    }
    const raw = window.localStorage.getItem(STORAGE_KEYS.drawings);
    if (raw === null) {
      window.localStorage.setItem(
        STORAGE_KEYS.drawingsVersion,
        DRAWINGS_VERSION,
      );
      return;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      window.localStorage.setItem(
        STORAGE_KEYS.drawingsVersion,
        DRAWINGS_VERSION,
      );
      return;
    }
    let store = parsed as DrawingsStore;
    // Step 1 (pre-v3 stores only): v1/v2 -> v3 normalization.
    // Skipped when the marker already says '3' — a v4 key would
    // otherwise risk the v1 `${symbol}:${interval}` split.
    if (version !== '3') {
      store = migrateStoreToV3(store);
    }
    // Step 2: v3 -> v4 — re-key bare symbols to `binance:<symbol>`.
    store = migrateStoreToV4(store);
    window.localStorage.setItem(STORAGE_KEYS.drawings, JSON.stringify(store));
    window.localStorage.setItem(
      STORAGE_KEYS.drawingsVersion,
      DRAWINGS_VERSION,
    );
  } catch {
    // Non-fatal: keep the old data; migration retries on the next load.
  }
}
