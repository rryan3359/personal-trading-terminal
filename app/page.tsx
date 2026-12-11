'use client';

/**
 * Terminal home page — dark layout, no login, no database.
 *
 *   ┌───────────────────────────────────────────────────┐
 *   │ Toolbar (symbol · timeframe · chart type ·        │
 *   │   indicators · undo/redo · live)                  │
 *   ├──────┬──────────────────────────────┬─────────────┤
 *   │ Draw │ Chart (fills the rest)       │ Watchlist   │
 *   │ ing  │                              │ (right)     │
 *   │ Bar  │                              │             │
 *   ├──────┴──────────────────────────────┴─────────────┤
 *   │ RangeBar (1天 5天 1月 3月 6月 YTD 1年 全部)       │
 *   │ (no status bar any more: its left section was deleted and │
 *   │  the tick + data sources moved out 2026-12-11, Ryan —   │
 *   │  tick lives in the legend, sources in the account menu)  │
 *   └───────────────────────────────────────────────────┘
 *
 * Mobile (<md): the top toolbar, range bar and status bar are hidden
 * and replaced by a top-left symbol/interval pill over the chart, a
 * favorites-only drawing bar on the left (undo + full-list button at
 * its bottom, ending above the bottom bar), and a bottom bar BELOW
 * the chart row holding a swipeable symbol/interval capsule (left,
 * flexible width) and an actions capsule (right, compact) — the
 * capsules no longer overlay the chart, so the volume pane and time
 * axis stay fully visible. The watchlist stays a slide-over drawer
 * from the right. The root uses h-dvh so the mobile browser chrome
 * does not cut the layout off. Desktop (md+) is unchanged.
 *
 * Symbol, interval, watchlist and indicator settings are persisted in
 * localStorage and restored on the next visit. Drawings are persisted by
 * the Chart component, keyed by symbol (scope 'symbol' by default, shown
 * on every interval; scope 'interval' limits one to its own interval).
 * The restored watchlist is validated against the Binance symbol list
 * once it loads: symbols that are not on Binance (e.g. NVDA, added
 * before validation existed) are dropped, so a stale chart can never
 * show another symbol's prices under the wrong ticker.
 * The stock watchlist is a separate local-only list of TW/US tickers
 * (Yahoo Finance source — click a stock row to switch the chart to
 * it); it never touches Binance.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import Toolbar from '@/components/Toolbar';
import DrawingBar from '@/components/DrawingBar';
import Watchlist, { normalizeStockTicker } from '@/components/Watchlist';
import { useWatchlistQuotes } from '@/lib/watchlist-quotes';
import RangeBar from '@/components/RangeBar';
import PeakLogo from '@/components/PeakLogo';
import ChartAppearanceDialog from '@/components/ChartAppearanceDialog';
import MobileBottomBar, {
  MobileTopBar,
  type MobileSheetKind,
} from '@/components/MobileCapsules';
import MobileBottomNav, {
  type MobileTab,
} from '@/components/MobileBottomNav';
import MobileMiniQuoteBar from '@/components/MobileMiniQuoteBar';
import MobileMenuPage from '@/components/MobileMenuPage';
import MobileWatchlistPage from '@/components/MobileWatchlistPage';
import MobileReplayBar from '@/components/MobileReplayBar';
import { IDLE_REPLAY } from '@/components/ReplayBar';
import type { ReplayState } from '@/lib/chart-engine';
import {
  activeList as getActiveList,
  addEntry,
  defaultList as getDefaultList,
  groupOfEntry,
  loadWatchlists,
  newListId,
  removeEntry,
  reorderWithinGroup,
  saveWatchlists,
  splitEntries,
  DEFAULT_LIST_ID,
  DEFAULT_LIST_NAME,
  DEFAULT_WATCHLIST,
  LEGACY_DEFAULT_WATCHLIST,
  type WatchlistSource,
  type WatchlistsStore,
} from '@/lib/watchlists';
import type { ChartHandle } from '@/components/Chart';
import type { GroupId } from '@/components/WatchlistRows';
import {
  DEFAULT_APPEARANCE,
  type AppearanceSettings,
} from '@/lib/chart-appearance';
import {
  applyThemeToAppearance,
  resolveTheme,
  type ResolvedTheme,
  type ThemePreference,
} from '@/lib/theme';
import {
  DEFAULT_CHART_TYPE,
  DEFAULT_INDICATORS,
  LEGACY_DEFAULT_INDICATORS,
  type ChartType,
  type DrawingTool,
  type RangeId,
} from '@/lib/chart-config';

// Chart touches `window` at import time (klinecharts), so it must only
// load in the browser. The page itself still prerenders (toolbar +
// watchlist); the chart mounts on hydration.
const Chart = dynamic(() => import('@/components/Chart'), { ssr: false });
import { STORAGE_KEYS, getChartAppearance, getKeepDrawing, getThemePreference, loadJSON, loadLayouts, loadString, newOverlayId, recordDeletedWatchlist, saveChartAppearance, saveJSON, saveKeepDrawing, saveLayouts, saveString, saveThemePreference, type SavedLayout } from '@/lib/store';
import { loadCursorMode, saveCursorMode, type CursorMode } from '@/lib/cursor-mode';
import {
  loadGlobalDrawingState,
  saveGlobalDrawingState,
  type GlobalDrawingFlags,
} from '@/lib/drawing-global-state';
import {
  addSyncAppliedListener,
  createSyncEngine,
} from '@/lib/sync-engine';
import { fetchSymbolList, isKnownSymbol, type SymbolInfo } from '@/lib/symbols';
import type { DataSourceId, Interval } from '@/lib/types';
import { INTERVALS, isInterval } from '@/lib/types';
import type { BinanceSocketStatus } from '@/lib/ws/binance';

const DEFAULT_SYMBOL = 'BTCUSDT';
const DEFAULT_INTERVAL: Interval = '15m';

/** Mobile tab slide duration (2026-12-11, TV-style push): the
 *  incoming and outgoing pages slide simultaneously for 300 ms
 *  (ease-out) and the tab commits when the slide finishes. */
const TAB_SLIDE_MS = 300;

export default function Home() {
  const [symbol, setSymbol] = useState(DEFAULT_SYMBOL);
  const [interval, setInterval] = useState<Interval>(DEFAULT_INTERVAL);
  /** Data source for the chart ('binance' crypto / 'yahoo' TW-US stocks). */
  const [source, setSource] = useState<DataSourceId>('binance');
  /** Mirror of `source` for stale closures: the hydrate
   *  fetchSymbolList callback resolves after mount and must read
   *  the CURRENT source, not the mount-time snapshot (see the guard
   *  below — a fast switch to a stock before it resolves used to
   *  reset the symbol to BTCUSDT while source stayed 'yahoo').
   *  INVARIANT: the ref is written synchronously wherever `source`
   *  changes — via `setSourceSync` below, never via an effect. The
   *  old effect-synced ref lagged the state: on reload with a Yahoo
   *  stock, the fetch could resolve before the post-mount re-render's
   *  effect ran, so the guard misread 'binance' and reset the stock
   *  to BTCUSDT under source 'yahoo' → (yahoo, BTCUSDT) 502 + blank
   *  chart. Never call the raw `setSource` outside `setSourceSync`. */
  const sourceRef = useRef<DataSourceId>('binance');
  const [watchlists, setWatchlists] = useState<WatchlistsStore>(() => ({
    version: 1,
    lists: [
      {
        id: DEFAULT_LIST_ID,
        name: DEFAULT_LIST_NAME,
        entries: DEFAULT_WATCHLIST.map((e) => ({
          source: e.source,
          symbol: e.symbol,
        })),
      },
    ],
    activeId: DEFAULT_LIST_ID,
  }));
  /** Mirror of `watchlists` for handlers that read the current store
   *  outside a setState updater (same pattern as sourceRef). */
  const watchlistsRef = useRef<WatchlistsStore>(watchlists);
  /** The ONLY way to change `source`: sets the state and mirrors it
   *  into `sourceRef` synchronously, in the same call, so the ref can
   *  never lag the state — including between a setSource call and the
   *  following re-render, which is exactly when the hydrate
   *  fetchSymbolList callback can resolve on a fast reload. Stable
   *  (useCallback []), so the mount effect can list it in deps and
   *  still run exactly once. */
  const setSourceSync = useCallback((next: DataSourceId) => {
    sourceRef.current = next;
    setSource(next);
  }, []);
  /** Desktop panel source: the DEFAULT list only (mobile multi-list
   *  never reaches desktop). Derived, same values as the old
   *  `watchlist` / `stockWatchlist` states. */
  const defaultWatchlist = getDefaultList(watchlists);
  const { crypto: watchlist, stocks: stockWatchlist } = useMemo(
    () => splitEntries(defaultWatchlist.entries),
    [defaultWatchlist],
  );
  /** Mobile full page source: the ACTIVE list. */
  const activeWatchlist = getActiveList(watchlists);
  const activeEntries = useMemo(() => splitEntries(activeWatchlist.entries), [activeWatchlist]);
  const quoteSymbols = useMemo(() => [...new Set([...watchlist, ...activeEntries.crypto].filter((entry) => entry.source === 'binance').map((entry) => entry.symbol))], [watchlist, activeEntries]);
  const quoteStocks = useMemo(() => [...new Set([...stockWatchlist, ...activeEntries.stocks])], [stockWatchlist, activeEntries]);
  const quoteOkxSymbols = useMemo(() => [...new Set([...watchlist, ...activeEntries.crypto].filter((entry) => entry.source === 'okx').map((entry) => entry.symbol))], [watchlist, activeEntries]);
  const { prices, stockQuotes, okxPrices, refreshStockQuote } = useWatchlistQuotes(quoteSymbols, quoteStocks, quoteOkxSymbols);
  /** Mobile watchlist category filter (2026-12-05, Ryan: the chart
   *  symbol swipe stays inside the category the pill row is on).
   *  Owned by the page so the bottom capsule's swipe can use it;
   *  NOT persisted — resets to 加密貨幣 on load, like mobileTab.
   *  Lifting also keeps the pill selected across tab switches
   *  (the watchlist page unmounts when leaving it, so a local
   *  state there reset on every return). */
  const [watchlistCategory, setWatchlistCategory] =
    useState<GroupId>('crypto');
  /** Capsule swipe scope (2026-12-05, Ryan: swiping symbols on
   *  the chart stays inside the category the pill row is on): the
   *  active list's entries in the active category, in list order.
   *  The capsule cycles only these — never a TW/US symbol while
   *  the pill is on 加密貨幣, and vice versa. */
  const swipeEntries = useMemo(
    () =>
      activeWatchlist.entries.filter(
        (e) => groupOfEntry(e) === watchlistCategory,
      ),
    [activeWatchlist, watchlistCategory],
  );
  const [activeTool, setActiveTool] = useState<DrawingTool | null>(null);
  const [drawContinuous, setDrawContinuous] = useState(false);
  /** Stage D (parity pass): Zoom-in tool armed (TV magnifier).
   *  Owned by the page; Chart only reads it (via zoomArmedRef)
   *  and reports Esc via onZoomDone. The rail button was removed
   *  2026-12-10 (Ryan), so nothing can arm it any more — the
   *  state stays false and the drag-zoom engine in Chart is
   *  unreachable. Wheel / pinch zoom is the chart's own
   *  behaviour and is unaffected. Kept (not deleted) so the
   *  tool can be restored by re-adding its button + toggle. */
  const [zoomArmed, setZoomArmed] = useState(false);
  /** Stage B (parity pass): cursor mode (Cross / Dot / Arrow /
   *  Eraser), persisted in localStorage (`ptt:cursor-mode`).
   *  'cross' is the default (the historical behaviour). */
  const [cursorMode, setCursorMode] = useState<CursorMode>('cross');
  /** Stage C (parity pass): chart-level drawing flags (hide all /
   *  lock all), persisted in localStorage
   *  (`ptt:drawings-global`). Both off by default. */
  const [globalDrawing, setGlobalDrawing] = useState<GlobalDrawingFlags>({
    hideAll: false,
    lockAll: false,
  });
  /** TV Stay-in-drawing-mode (Keep drawing, Phase A P1): when on,
   *  finishing any drawing re-arms the tool instead of disarming.
   *  Persisted in localStorage (`ptt:keep-drawing`). */
  const [keepDrawing, setKeepDrawing] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [indicators, setIndicators] = useState<string[]>(DEFAULT_INDICATORS);
  const [chartType, setChartType] = useState<ChartType>(DEFAULT_CHART_TYPE);
  /** Chart appearance (colors, grid, axis font size) — one shared
   *  state for desktop + mobile, persisted in localStorage. */
  const [appearance, setAppearance] =
    useState<AppearanceSettings>(DEFAULT_APPEARANCE);
  /** Theme preference ('system' | 'dark' | 'light') — default
   *  'system' (follow the OS); persisted in localStorage. The
   *  resolved theme (dark | light) is what the UI renders. */
  const [themePreference, setThemePreference] =
    useState<ThemePreference>('system');
  /** Whether the OS is currently in dark mode (matchMedia). Only
   *  matters while the preference is 'system'. Defaults true (the
   *  current all-black look) until the effect below reads the real
   *  value. */
  const [systemDark, setSystemDark] = useState(true);
  const resolvedTheme: ResolvedTheme = resolveTheme(
    themePreference,
    systemDark,
  );
  /** Effective chart appearance: the saved appearance with the
   *  theme's structural colours overlaid (light only — dark passes
   *  the saved appearance through unchanged, so the dark look is
   *  byte-for-byte the current one). */
  const effectiveAppearance = useMemo(
    () => applyThemeToAppearance(appearance, resolvedTheme),
    [appearance, resolvedTheme],
  );
  /** Top-bar sun/moon quick toggle: dark ↔ light. It writes an
   *  explicit preference (dark or light), never 'system' — going
   *  back to 跟隨系統 is the appearance dialog's job. */
  const toggleTheme = useCallback((): void => {
    setThemePreference((prev) =>
      resolveTheme(prev, systemDark) === 'dark' ? 'light' : 'dark',
    );
  }, [systemDark]);
  /** Appearance dialog theme change: picking '跟隨系統' re-reads
   *  the OS value now (it may have changed while an explicit theme
   *  was forced). */
  const handleThemePreferenceChange = useCallback(
    (next: ThemePreference): void => {
      if (next === 'system') {
        setSystemDark(
          !window.matchMedia('(prefers-color-scheme: light)').matches,
        );
      }
      setThemePreference(next);
    },
    [],
  );
  const [appearanceDialogOpen, setAppearanceDialogOpen] = useState(false);
  const [activeRange, setActiveRange] = useState<RangeId | null>(null);
  const [connectionStatus, setConnectionStatus] =
    useState<BinanceSocketStatus>('closed');
  /** OKX chart transport for the legend label ('ws' / 'rest' /
   *  null). Reported by the chart engine's OKX branch. */
  const [okxTransport, setOkxTransport] = useState<'ws' | 'rest' | null>(null);
  /** Wall-clock ms of the last live tick (legend), or null yet. */
  const [lastTickAt, setLastTickAt] = useState<number | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [mobileWatchlistOpen, setMobileWatchlistOpen] = useState(false);
  /** Mobile tab: watchlist (home) / chart / menu. NOT persisted —
   *  the app always lands on the watchlist after reload (TV home
   *  page, Ryan 2026-12-04). Desktop is unaffected — it always
   *  renders the chart regardless of `mobileTab`. */
  const [mobileTab, setMobileTab] = useState<MobileTab>('watchlist');
  /**
   * Mobile K-line replay UI state (2026-12-05, Ryan: TV desktop
   * parity). Mirrors the Chart-owned engine state via
   * onReplayStateChange / onReplayPickingChange; the page renders
   * the mobile replay bar in the bottom slot from these. NOT
   * persisted — replay is a session mode, and a reload lands on
   * the watchlist with the chart live.
   */
  const [mobileReplay, setMobileReplay] =
    useState<ReplayState>(IDLE_REPLAY);
  const [mobileReplayPicking, setMobileReplayPicking] = useState(false);
  /** Mobile tab slide transition (2026-12-11, Ryan: TV-style
   *  push). `slide` is the in-flight transition; `mobileTab`
   *  only commits when it finishes, so BOTH pages stay mounted
   *  through the slide — the outgoing one sliding out, the
   *  incoming one sliding in — and the push is simultaneous like
   *  TV. Direction follows tab order watchlist < chart < menu:
   *  forward = incoming from the right, back = from the left.
   *  The chart stays mounted (and keeps its state) through the
   *  whole slide, same as the old staged transition did. All
   *  three fields are mobile-only: the switch animates only
   *  below 768px and never under prefers-reduced-motion. */
  const [slide, setSlide] = useState<null | {
    from: MobileTab;
    to: MobileTab;
    dir: 'forward' | 'back';
  }>(null);
  const slideTimerRef = useRef<number | null>(null);
  /** Desktop watchlist panel collapsed to a narrow rail (md+) —
   *  persisted in localStorage (`ptt:watchlist-collapsed`).
   *  Mobile is unaffected: the drawer always opens expanded. */
  const [watchlistCollapsed, setWatchlistCollapsed] = useState(false);
  /** Mobile bottom sheet / centre list open from the top bar /
   *  bottom bar (shared state: the bar and the pill live in
   *  different subtrees). */
  const [mobileSheet, setMobileSheet] =
    useState<MobileSheetKind | null>(null);
  /** Saved chart layouts (analysis centre 儲存／開啟). */
  const [layouts, setLayouts] = useState<SavedLayout[]>([]);
  /** Drawing sheet open (mobile, TV-style; DrawingBar owns the
   *  sheet content, page owns the open state so the bottom bar's
   *  brush button can open it). */
  const [drawingSheetOpen, setDrawingSheetOpen] = useState(false);
  /** Binance spot symbols, or null while still loading. */
  const [symbolList, setSymbolList] = useState<SymbolInfo[] | null>(null);
  const chartRef = useRef<ChartHandle | null>(null);
  /** Top-bar slot for the chart's settings-gear + object-list
   *  buttons (Chart portals them into Toolbar, left of 登出). */
  const chartActionsSlotRef = useRef<HTMLDivElement | null>(null);
  const router = useRouter();

  // Log out (Phase 1 gate): clear the session cookie server-side, then
  // go to /login. The fetch is best-effort — even if it fails (e.g. the
  // session is already gone), navigating to /login is still correct
  // because the proxy will redirect unauthenticated requests there.
  const handleLogout = useCallback(async () => {
    try {
      await fetch('/api/logout', { method: 'POST' });
    } catch {
      // Best-effort: still navigate to /login below.
    }
    router.replace('/login');
    router.refresh();
  }, [router]);

  // Load persisted state once on the client (localStorage is not available
  // during server rendering).
  /* eslint-disable react-hooks/set-state-in-effect -- one-time mount sync
     from localStorage (an external system); lazy initializers would read
     localStorage during SSR and mismatch hydration. */
  useEffect(() => {
    setSymbol(loadString(STORAGE_KEYS.lastSymbol, DEFAULT_SYMBOL));
    const savedInterval = loadString(STORAGE_KEYS.lastInterval, DEFAULT_INTERVAL);
    setInterval(isInterval(savedInterval) ? savedInterval : DEFAULT_INTERVAL);
    // Last source: 'yahoo' and 'okx' are accepted, anything else
    // (including a stale value) falls back to 'binance'.
    const savedSource = loadString(STORAGE_KEYS.lastSource, 'binance');
    const restoredSource: DataSourceId =
      savedSource === 'yahoo' || savedSource === 'okx'
        ? (savedSource as DataSourceId)
        : 'binance';
    setSourceSync(restoredSource);
    const savedWatchlistStore = loadWatchlists();
    // One-time migration (Ryan 2026-12-11): the old default was 4
    // Binance pairs (BTC/ETH/SOL/BNB) auto-written on first visit,
    // so a stored default list exactly equal to it (same sources,
    // same symbols, same order) is the old default, not a user
    // choice — upgrade it to the new 64-symbol default and adopt
    // the server list id, so a future sync re-enable merges by id
    // instead of duplicating the list. The
    // 'ptt:watchlists-migrated-v1' flag makes this run at most once
    // per device: it is set on the first load that considers the
    // migration, whether or not it triggers, so a 4-symbol list the
    // user builds by choice afterwards is left alone. Any other
    // saved list is never touched. The migrated store is written
    // back synchronously here (same StrictMode atomicity reason as
    // the indicators migration below).
    const watchlistsMigrated =
      loadString(STORAGE_KEYS.watchlistsMigrated, '') === '1';
    let nextWatchlistStore = savedWatchlistStore;
    if (!watchlistsMigrated) {
      saveString(STORAGE_KEYS.watchlistsMigrated, '1');
      const oldList = savedWatchlistStore.lists[0];
      const isOldDefault =
        oldList.entries.length === LEGACY_DEFAULT_WATCHLIST.length &&
        oldList.entries.every(
          (e, i) =>
            e.source === LEGACY_DEFAULT_WATCHLIST[i].source &&
            e.symbol === LEGACY_DEFAULT_WATCHLIST[i].symbol,
        );
      if (isOldDefault) {
        const oldId = oldList.id;
        // Adopt the server list id unless another list already
        // holds it (never duplicate ids inside one store).
        const idTaken = savedWatchlistStore.lists.some(
          (l) => l.id !== oldId && l.id === DEFAULT_LIST_ID,
        );
        const nextId = idTaken ? oldId : DEFAULT_LIST_ID;
        nextWatchlistStore = {
          ...savedWatchlistStore,
          lists: savedWatchlistStore.lists.map((l, i) =>
            i === 0
              ? {
                  ...l,
                  id: nextId,
                  entries: DEFAULT_WATCHLIST.map((e) => ({
                    source: e.source,
                    symbol: e.symbol,
                  })),
                }
              : l,
          ),
          activeId:
            savedWatchlistStore.activeId === oldId
              ? nextId
              : savedWatchlistStore.activeId,
        };
        saveWatchlists(nextWatchlistStore);
      }
    }
    setWatchlists(nextWatchlistStore);
    setWatchlistCollapsed(
      loadString(STORAGE_KEYS.watchlistCollapsed, '0') === '1',
    );
    // 'ptt:indicators' may legitimately be [] (the user turned every
    // indicator off) — an empty array IS a saved preference, not "no
    // preference". Only a missing / corrupt value (loadJSON returns
    // the null fallback) falls back to DEFAULT_INDICATORS. The old
    // `saved.length > 0 ? saved : DEFAULT` treated [] as unset, so
    // turning everything off never survived a reload — reopening
    // always restored MA + VOL (Ryan 2026-12-11).
    //
    // One-time migration (Ryan 2026-12-11): the old default was
    // ['MA','VOL'] and was auto-written on first visit, so a stored
    // value exactly equal to it (in this order) is the old default,
    // not a user choice — treat it as unset and use the new default
    // [] instead, so a device that never chose indicators shows
    // none on the first reload after the default-off change. The
    // 'ptt:indicators-migrated-v1' flag makes this run at most once
    // per device: it is set on the first load that considers the
    // migration, whether or not it triggers, so a ['MA','VOL'] the
    // user turns on afterwards is left alone. Any other saved value
    // (including [], ["MA"], ["VOL"], or a different order) is
    // never touched.
    //
    // The migrated [] is written back to storage synchronously
    // here, not only via the save effect below: this hydration
    // effect can run twice (React StrictMode double-invokes
    // effects in dev) — the second run sees the flag already set
    // and would otherwise restore the old value from storage
    // before the save effect has written []. Writing [] now makes
    // the migration atomic: any later run reads [] and keeps [].
    const savedIndicators = loadJSON<string[] | null>(
      STORAGE_KEYS.indicators,
      null,
    );
    const indicatorsMigrated =
      loadString(STORAGE_KEYS.indicatorsMigrated, '') === '1';
    if (!indicatorsMigrated) {
      saveString(STORAGE_KEYS.indicatorsMigrated, '1');
      const isOldDefault =
        Array.isArray(savedIndicators) &&
        savedIndicators.length === LEGACY_DEFAULT_INDICATORS.length &&
        savedIndicators.every(
          (v, i) => v === LEGACY_DEFAULT_INDICATORS[i],
        );
      if (isOldDefault) {
        saveJSON(STORAGE_KEYS.indicators, DEFAULT_INDICATORS);
      }
      setIndicators(
        isOldDefault
          ? DEFAULT_INDICATORS
          : Array.isArray(savedIndicators)
            ? savedIndicators
            : DEFAULT_INDICATORS,
      );
    } else {
      setIndicators(
        Array.isArray(savedIndicators) ? savedIndicators : DEFAULT_INDICATORS,
      );
    }
    const savedChartType = loadString(
      STORAGE_KEYS.chartType,
      DEFAULT_CHART_TYPE,
    );
    // Legacy stored values: 'ohlc' (美國線, removed) falls back to K線 so
    // the chart always shows candles; 'area' is now 線形圖 and stays.
    setChartType(
      savedChartType === 'area' ? 'area' : DEFAULT_CHART_TYPE,
    );
    setAppearance(getChartAppearance());
    setThemePreference(getThemePreference());
    // OS theme at load (only matters while the preference is
    // 'system'; the listener effect below owns live changes).
    setSystemDark(
      !window.matchMedia('(prefers-color-scheme: light)').matches,
    );
    setKeepDrawing(getKeepDrawing());
    setCursorMode(loadCursorMode());
    setGlobalDrawing(loadGlobalDrawingState());
    setLayouts(loadLayouts());
    setHydrated(true);
    // Validate the restored list against the real Binance universe once
    // it loads. A failed fetch leaves the stored list untouched.
    let cancelled = false;
    fetchSymbolList().then((list) => {
      if (cancelled) return;
      setSymbolList(list);
      if (list.length === 0) return;
      // Validate the DEFAULT list's crypto entries against the real
      // Binance universe once it loads (stock entries are untouched).
      setWatchlists((prev) => {
        const dl = prev.lists[0];
        const kept = dl.entries.filter(
          (e) => e.source === 'yahoo' || isKnownSymbol(list, e.symbol),
        );
        const nextEntries =
          kept.length > 0
            ? kept
            : DEFAULT_WATCHLIST.map((e) => ({
                source: e.source,
                symbol: e.symbol,
              }));
        if (
          nextEntries.length === dl.entries.length &&
          nextEntries.every(
            (e, i) =>
              e.source === dl.entries[i].source &&
              e.symbol === dl.entries[i].symbol,
          )
        ) {
          return prev;
        }
        return {
          ...prev,
          lists: prev.lists.map((l, i) =>
            i === 0 ? { ...l, entries: nextEntries } : l,
          ),
        };
      });
      // Only validate the current symbol against Binance when the
      // CURRENT source is Binance — a Yahoo stock (2330, NVDA) is
      // not on Binance and must not be reset to BTCUSDT. Guard on
      // sourceRef, not the mount-time `restoredSource` snapshot: if
      // the user switches to a stock before this fetch resolves
      // (~1.2–1.6s), the snapshot still says 'binance' while the
      // symbol is already 2330, and resetting it to BTCUSDT with
      // source still 'yahoo' loads (yahoo, BTCUSDT) → 502 + banner.
      // sourceRef is trustworthy here because `setSourceSync` writes
      // it synchronously at every source change — the restored source
      // is in the ref before this fetch even starts (reload path),
      // and a switch lands in the ref inside its own handler
      // (fast-switch path). The old effect-synced ref lagged both.
      if (sourceRef.current === 'binance') {
        setSymbol((prev) =>
          isKnownSymbol(list, prev) ? prev : DEFAULT_SYMBOL,
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [setSourceSync]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Cross-device sync (Supabase, Ryan 2026-12-07) — DISABLED
  // 2026-12-09 (Ryan decision: remove sync, rebuild after
  // re-architecture). The engine is a no-op that reports 'off'
  // (see SYNC_ENABLED in lib/sync-engine.ts); the app works
  // local-only, exactly as before. The effect is kept so the
  // rebuild only has to flip the switch back.
  useEffect(() => {
    // Nothing displays sync status now that the status bar is gone
    // (2026-12-11): the engine reports into a no-op. The rebuild
    // only has to wire a setter back here.
    const engine = createSyncEngine({ onStatus: () => {} });
    engine.start();
    return () => engine.stop();
  }, []);

  // Cross-device sync live-apply: the engine merges remote docs into
  // localStorage and fires `ptt:sync-applied`; this listener applies
  // the merged values to the live UI. Watchlists / appearance are
  // page state (re-read + setState; the persist effects below then
  // write the legacy watchlist keys). Drawings live in Chart:
  // reloadDrawings() rebuilds the current view from the merged store
  // and no-ops while a tool is armed / replay is running (the merged
  // data stays in localStorage and the next view switch restores it).
  useEffect(
    () =>
      addSyncAppliedListener((keys) => {
        if (keys.includes('watchlists')) {
          setWatchlists(loadWatchlists());
        }
        if (keys.includes('appearance')) {
          setAppearance(getChartAppearance());
        }
        if (keys.includes('drawings')) {
          chartRef.current?.reloadDrawings();
        }
      }),
    [],
  );

  // Persist state changes (skip until the first load has run).
  // (sourceRef needs no sync effect: `setSourceSync` mirrors every
  // source change into the ref synchronously — see its comment.)
  useEffect(() => {
    watchlistsRef.current = watchlists;
  }, [watchlists]);
  useEffect(() => {
    if (!hydrated) return;
    saveString(STORAGE_KEYS.lastSymbol, symbol);
  }, [symbol, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveString(STORAGE_KEYS.lastInterval, interval);
  }, [interval, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveString(STORAGE_KEYS.lastSource, source);
  }, [source, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveWatchlists(watchlists);
    // Old keys keep being written for the default list (rollback
    // safety: a build at 77bed7b8 still sees the symbols). The legacy
    // key is Binance-only, so only Binance symbols go there; OKX
    // symbols live only in the new store.
    const { crypto, stocks } = splitEntries(
      getDefaultList(watchlists).entries,
    );
    saveJSON(
      STORAGE_KEYS.watchlist,
      crypto.filter((e) => e.source === 'binance').map((e) => e.symbol),
    );
    saveJSON(STORAGE_KEYS.stockWatchlist, stocks);
  }, [watchlists, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveString(
      STORAGE_KEYS.watchlistCollapsed,
      watchlistCollapsed ? '1' : '0',
    );
  }, [watchlistCollapsed, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveJSON(STORAGE_KEYS.indicators, indicators);
  }, [indicators, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveString(STORAGE_KEYS.chartType, chartType);
  }, [chartType, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveChartAppearance(appearance);
  }, [appearance, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveThemePreference(themePreference);
  }, [themePreference, hydrated]);
  /** Keep <html data-theme> in sync with the resolved theme (the
   *  pre-paint script in layout.tsx sets the first paint; this
   *  owns every change after hydration). */
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
  }, [resolvedTheme]);
  /** While the preference is 'system', an OS theme change flips the
   *  terminal live. The current OS value is synced at load (mount
   *  effect) and when the user picks '跟隨系統' (see
   *  handleThemePreferenceChange) — this effect only owns the
   *  listener. */
  useEffect(() => {
    if (themePreference !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e: MediaQueryListEvent): void =>
      setSystemDark(!e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themePreference]);
  useEffect(() => {
    if (!hydrated) return;
    saveKeepDrawing(keepDrawing);
  }, [keepDrawing, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveCursorMode(cursorMode);
  }, [cursorMode, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    saveGlobalDrawingState(globalDrawing);
  }, [globalDrawing, hydrated]);

  // A symbol / interval change reloads the chart, so any range fit
  // from before no longer applies. Reset in the change handlers
  // (not an effect) to avoid a cascading render.

  const selectSymbol = useCallback((next: string, src: 'binance' | 'okx' = 'binance') => {
    setSourceSync(src);
    setSymbol(next);
    setActiveTool(null);
    setZoomArmed(false);
    setActiveRange(null);
  }, [setSourceSync]);

  const addSymbol = useCallback(
    (next: string, src: 'binance' | 'okx' = 'binance') => {
      // Defence in depth: the Watchlist already validates, but never let
      // an unknown symbol reach the chart (a stale chart under a wrong
      // ticker shows the previous symbol's prices).
      if (
        symbolList !== null &&
        symbolList.length > 0 &&
        !isKnownSymbol(symbolList, next)
      ) {
        return;
      }
      // Desktop add → the DEFAULT list.
      setWatchlists((prev) =>
        addEntry(prev, prev.lists[0].id, { source: src, symbol: next }),
      );
      setSourceSync(src);
      setSymbol(next);
      setActiveTool(null);
      setZoomArmed(false);
      setActiveRange(null);
    },
    [symbolList, setSourceSync],
  );

  const removeSymbol = useCallback(
    (target: string, src: 'binance' | 'okx' = 'binance') => {
      const dl = watchlistsRef.current.lists[0];
      // Remaining crypto entries (either exchange) after removing
      // the target entry of the given source.
      const remaining = dl.entries.filter(
        (e) =>
          (e.source === 'binance' || e.source === 'okx') &&
          !(e.source === src && e.symbol === target),
      );
      if (remaining.length === 0) return; // Never remove the last symbol.
      setWatchlists((prev) =>
        removeEntry(prev, prev.lists[0].id, src, target),
      );
      if (target === symbol && source === src) {
        // The fallback is a crypto symbol, so the source follows it.
        const first = remaining[0];
        setSourceSync(first.source === 'okx' ? 'okx' : 'binance');
        setSymbol(first.symbol);
      }
      setActiveRange(null);
    },
    [symbol, source, setSourceSync],
  );

  // Stock watchlist: local-only list, no quotes, never touches the chart.
  const addStock = useCallback((ticker: string) => {
    // Desktop add → the DEFAULT list.
    setWatchlists((prev) =>
      addEntry(prev, prev.lists[0].id, { source: 'yahoo', symbol: ticker }),
    );
  }, []);

  const removeStock = useCallback((ticker: string) => {
    setWatchlists((prev) =>
      removeEntry(prev, prev.lists[0].id, 'yahoo', ticker),
    );
  }, []);

  /** Select a stock ticker (TW/US via Yahoo): switch the source and
   *  reset tool / zoom / range like selectSymbol does. The ticker is
   *  normalised to its bare form (2330.TW -> 2330) so the chart
   *  symbol and the drawings key agree. */
  const selectStock = useCallback((ticker: string) => {
    const clean = normalizeStockTicker(ticker);
    if (clean === '') return;
    setSourceSync('yahoo');
    setSymbol(clean);
    refreshStockQuote(clean);
    setActiveTool(null);
    setZoomArmed(false);
    setActiveRange(null);
  }, [setSourceSync, refreshStockQuote]);

  /**
   * Desktop keyboard switching (Part B): cycle the symbol in the
   * active watchlist's displayed order (getActiveList; on desktop
   * this is always the default list — list switching is mobile-only).
   * +1 = next (ArrowDown), -1 = prev (ArrowUp), wraps at both ends.
   * Reuses selectSymbol / selectStock, so the source switches with
   * the symbol and the chart reloads exactly as a watchlist click
   * does. A current symbol that is no longer in the list (removed
   * while displayed) jumps to the first (Down) / last (Up) entry;
   * a single-entry list is a no-op (no reset for a switch to the
   * same symbol).
   */
  const cycleSymbol = useCallback((dir: 1 | -1) => {
    const entries = getActiveList(watchlists).entries;
    if (entries.length === 0) return;
    const idx = entries.findIndex(
      (e) => e.source === source && e.symbol === symbol,
    );
    const nextIdx =
      idx === -1
        ? dir > 0
          ? 0
          : entries.length - 1
        : (idx + dir + entries.length) % entries.length;
    const next = entries[nextIdx];
    if (next.source === source && next.symbol === symbol) return;
    if (next.source === 'binance') selectSymbol(next.symbol);
    else if (next.source === 'okx') selectSymbol(next.symbol, 'okx');
    else selectStock(next.symbol);
  }, [watchlists, source, symbol, selectSymbol, selectStock]);

  /**
   * Desktop keyboard switching (Part B): cycle the interval in
   * INTERVALS (the desktop toolbar list, not SWIPE_INTERVALS).
   * +1 = next / longer (ArrowRight), -1 = prev / shorter
   * (ArrowLeft), wraps at both ends. Same reset the Toolbar's
   * onIntervalChange does. A current interval outside INTERVALS
   * (e.g. 3m saved from a mobile session) jumps to the first
   * (Right) / last (Left) entry.
   */
  const cycleInterval = useCallback((dir: 1 | -1) => {
    const idx = INTERVALS.indexOf(interval);
    const nextIdx =
      idx === -1
        ? dir > 0
          ? 0
          : INTERVALS.length - 1
        : (idx + dir + INTERVALS.length) % INTERVALS.length;
    const next = INTERVALS[nextIdx];
    if (next === interval) return;
    setInterval(next);
    setActiveTool(null);
    setZoomArmed(false);
    setActiveRange(null);
  }, [interval]);

  /** Switch the mobile tab; transient overlays close with it.
   *  The mini bar is never shown on the chart tab (Ryan 2026-12-04:
   *  the top-right chevron minimises the chart into it instead).
   *  The bottom toolbar stays always visible on chart.
   *
   *  Slide transition (2026-12-11, Ryan: TV-style push): both
   *  pages render during the slide — the outgoing one sliding
   *  out, the incoming one sliding in — for TAB_SLIDE_MS, then
   *  the tab commits. Direction follows tab order watchlist <
   *  chart < menu (forward = incoming from the right, back =
   *  from the left), so tapping a watchlist row pushes the chart
   *  in from the right exactly like the TV app. The bottom chrome
   *  (capsule row on the chart tab, mini bar + bottom nav
   *  elsewhere) does not slide — it stays fixed and swaps at the
   *  commit. A new tap mid-slide finishes the in-flight slide
   *  first (its destination becomes the new `from`), so no page
   *  is ever left half-slid and the new direction is computed
   *  from the page the user actually sees. */
  const switchMobileTab = useCallback(
    (tab: MobileTab) => {
      if (slideTimerRef.current !== null) {
        window.clearTimeout(slideTimerRef.current);
        slideTimerRef.current = null;
      }
      const closeOverlays = () => {
        setMobileSheet(null);
        setDrawingSheetOpen(false);
        setMobileWatchlistOpen(false);
      };
      // Mid-slide tap: the in-flight destination is the page on
      // screen, so it is the new `from` (it is committed below
      // only if the new tap targets it; otherwise the new slide
      // renders it as the outgoing page and the commit at the
      // end of the new slide lands on the new tab directly).
      const from: MobileTab = slide ? slide.to : mobileTab;
      if (tab === from) {
        if (slide) {
          setMobileTab(slide.to);
          setSlide(null);
        }
        closeOverlays();
        return;
      }
      const animate =
        typeof window !== 'undefined' &&
        window.innerWidth < 768 &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!animate) {
        setSlide(null);
        setMobileTab(tab);
        closeOverlays();
        return;
      }
      const order: MobileTab[] = ['watchlist', 'chart', 'menu'];
      const dir =
        order.indexOf(tab) > order.indexOf(from) ? 'forward' : 'back';
      setSlide({ from, to: tab, dir });
      closeOverlays();
      slideTimerRef.current = window.setTimeout(() => {
        slideTimerRef.current = null;
        setMobileTab(tab);
        setSlide(null);
      }, TAB_SLIDE_MS);
    },
    [mobileTab, slide],
  );

  // A pending tab-transition timer must not fire after unmount.
  useEffect(() => {
    return () => {
      if (slideTimerRef.current !== null) {
        window.clearTimeout(slideTimerRef.current);
        slideTimerRef.current = null;
      }
    };
  }, []);

  /**
   * Minimising pauses replay (2026-12-05 mobile replay): bars must
   * not advance unseen while the chart is hidden. The cursor is
   * preserved — returning via the mini bar shows the replay bar
   * paused, and the user presses 播放 to resume. Picking is NOT
   * cancelled here (it survives the round trip; the hint bar
   * reappears on return). The pause is idempotent: pausing flips
   * playing to false, which re-runs this effect as a no-op.
   *
   * Transition-gated, not tab-gated (2026-12-05 probe fix): the
   * first version paused whenever `mobileTab !== 'chart'`, which
   * is ALWAYS true on desktop (mobileTab never leaves 'watchlist'
   * there) — so starting desktop replay instantly paused itself
   * (timer created then cleared 3ms later, play never advanced).
   * The pause now only fires on a real leave of the chart tab
   * (prev 'chart' -> anything else), which never happens on
   * desktop, so desktop replay is unaffected.
   */
  const prevMobileTabRef = useRef<MobileTab>(mobileTab);
  useEffect(() => {
    const prev = prevMobileTabRef.current;
    prevMobileTabRef.current = mobileTab;
    if (prev === 'chart' && mobileTab !== 'chart' && mobileReplay.playing) {
      chartRef.current?.pauseReplay();
    }
  }, [mobileTab, mobileReplay.playing]);

  /** Mobile watchlist row tap: select + switch back to the chart tab. */
  const selectSymbolAndShowChart = useCallback(
    (next: string, src: 'binance' | 'okx' = 'binance') => {
      selectSymbol(next, src);
      switchMobileTab('chart');
    },
    [selectSymbol, switchMobileTab],
  );
  const selectStockAndShowChart = useCallback(
    (ticker: string) => {
      selectStock(ticker);
      switchMobileTab('chart');
    },
    [selectStock, switchMobileTab],
  );

  /** Mobile multi-list operations (mobile full page only; desktop
   *  never sees anything but the default list). */
  const addEntryToList = useCallback(
    (listId: string, source: WatchlistSource, symbol: string) => {
      setWatchlists((prev) =>
        addEntry(prev, listId, { source, symbol }),
      );
    },
    [],
  );

  const removeEntryFromList = useCallback(
    (
      listId: string,
      entrySource: WatchlistSource,
      entrySymbol: string,
    ) => {
      const store = watchlistsRef.current;
      const list = store.lists.find((l) => l.id === listId);
      if (!list) return;
      const remaining = list.entries.filter(
        (e) => !(e.source === entrySource && e.symbol === entrySymbol),
      );
      setWatchlists((prev) =>
        removeEntry(prev, listId, entrySource, entrySymbol),
      );
      // Removing the symbol the chart is showing falls back to the
      // first remaining entry of the same list (chart keeps showing
      // something); an emptied list leaves the chart untouched.
      const currentIsRemoved =
        ((entrySource === 'binance' || entrySource === 'okx') &&
          source === entrySource &&
          entrySymbol === symbol) ||
        (entrySource === 'yahoo' &&
          source === 'yahoo' &&
          normalizeStockTicker(entrySymbol) === symbol);
      if (currentIsRemoved && remaining.length > 0) {
        const first = remaining[0];
        if (first.source === 'binance') selectSymbol(first.symbol);
        else if (first.source === 'okx') selectSymbol(first.symbol, 'okx');
        else selectStock(first.symbol);
      }
    },
    [selectSymbol, selectStock, source, symbol],
  );

  const activateList = useCallback((id: string) => {
    setWatchlists((prev) =>
      prev.lists.some((l) => l.id === id)
        ? { ...prev, activeId: id }
        : prev,
    );
  }, []);

  const createList = useCallback((name: string) => {
    const id = newListId();
    setWatchlists((prev) => ({
      ...prev,
      lists: [...prev.lists, { id, name, entries: [] }],
      activeId: id,
    }));
  }, []);

  const renameList = useCallback((id: string, name: string) => {
    setWatchlists((prev) => ({
      ...prev,
      lists: prev.lists.map((l) =>
        l.id === id ? { ...l, name } : l,
      ),
    }));
  }, []);

  const deleteList = useCallback((id: string) => {
    // The default list (lists[0]) and the last remaining list
    // can never be deleted. Check the ref first: the tombstone
    // must only be recorded when the deletion actually takes
    // effect. (Sync is disabled since 2026-12-09, so the
    // tombstone is local-only for now; kept so deletion
    // propagation works again if sync is re-enabled.)
    const cur = watchlistsRef.current;
    if (cur.lists.length <= 1) return;
    if (cur.lists[0].id === id) return;
    // Record the tombstone BEFORE removing the list. (Sync
    // disabled: local effect only for now; kept so deletion
    // propagation works again if sync is re-enabled.)
    recordDeletedWatchlist(id);
    setWatchlists((prev) => {
      // Guards repeated inside the updater (defense in depth):
      // the ref can lag the state by one render.
      if (prev.lists.length <= 1) return prev;
      if (prev.lists[0].id === id) return prev;
      const lists = prev.lists.filter((l) => l.id !== id);
      return {
        ...prev,
        lists,
        activeId: prev.activeId === id ? lists[0].id : prev.activeId,
      };
    });
  }, []);

  const reorderList = useCallback(
    (
      listId: string,
      group: 'crypto' | 'tw' | 'us' | 'index',
      from: number,
      to: number,
    ) => {
      setWatchlists((prev) => ({
        ...prev,
        lists: prev.lists.map((l) =>
          l.id === listId
            ? { ...l, entries: reorderWithinGroup(l.entries, group, from, to) }
            : l,
        ),
      }));
    },
    [],
  );

  const toggleIndicator = useCallback((name: string) => {
    setIndicators((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name],
    );
  }, []);

  /** Save the current chart as a named layout (analysis centre
   *  儲存). Auto-names 版面 1 / 版面 2 / …, returns the name for
   *  the toast. Drawings are NOT in the snapshot — they already
   *  persist per symbol in `ptt:drawings`. */
  const saveLayout = useCallback((): string => {
    const existing = loadLayouts();
    let n = 1;
    while (existing.some((l) => l.name === `版面 ${n}`)) n += 1;
    const name = `版面 ${n}`;
    const layout: SavedLayout = {
      id: newOverlayId(),
      name,
      createdAt: Date.now(),
      symbol,
      interval,
      source,
      indicators,
      chartType,
      appearance,
    };
    const next = [...existing, layout];
    saveLayouts(next);
    setLayouts(next);
    return name;
  }, [symbol, interval, source, indicators, chartType, appearance]);

  /** Open a saved layout: applies symbol / interval / source /
   *  indicators / chart type / appearance. Drawings follow the
   *  symbol + source (they persist per source:symbol in
   *  `ptt:drawings`). */
  const openLayout = useCallback(
    (id: string) => {
      const layout = layouts.find((l) => l.id === id);
      if (!layout) return;
      setSourceSync(layout.source ?? 'binance');
      setSymbol(layout.symbol);
      setInterval(layout.interval);
      setIndicators(layout.indicators);
      setChartType(layout.chartType);
      setAppearance(layout.appearance);
      setActiveTool(null);
      setZoomArmed(false);
      setActiveRange(null);
    },
    [layouts, setSourceSync],
  );

  const deleteLayout = useCallback((id: string) => {
    const next = loadLayouts().filter((l) => l.id !== id);
    saveLayouts(next);
    setLayouts(next);
  }, []);

  const handleToolChange = useCallback(
    (tool: DrawingTool | null, continuous: boolean) => {
      setActiveTool(tool);
      setDrawContinuous(tool === null ? false : continuous);
      // Stage D: picking a drawing tool disarms the zoom tool
      // (the two are mutually exclusive by construction).
      if (tool !== null) setZoomArmed(false);
    },
    [],
  );

  const toggleKeepDrawing = useCallback(() => {
    setKeepDrawing((v) => !v);
  }, []);

  const handleHistoryChange = useCallback((u: boolean, r: boolean) => {
    setCanUndo(u);
    setCanRedo(r);
  }, []);

  /** Slide classes for the three tab pages (2026-12-11, TV-style
   *  push). During a slide the two involved pages are taken out
   *  of flow (`absolute inset-0` inside the content viewport)
   *  and translated; at rest every page is a plain flex child
   *  with no animation class. `max-md:`-scoped so desktop CSS
   *  is untouched; transform only, so the klinecharts canvas is
   *  never resized mid-slide. Both pages ignore taps while
   *  sliding (the bottom nav stays live, so a rapid re-tap still
   *  switches). The outgoing page keeps `forwards` so it stays
   *  out of view until it unmounts at the commit. */
  const slideClassFor = (tab: MobileTab): string => {
    if (!slide) return '';
    if (slide.to === tab) {
      return slide.dir === 'forward'
        ? ' max-md:absolute max-md:inset-0 max-md:animate-[slide-in-right_300ms_ease-out] max-md:[will-change:transform] max-md:pointer-events-none'
        : ' max-md:absolute max-md:inset-0 max-md:animate-[slide-in-left_300ms_ease-out] max-md:[will-change:transform] max-md:pointer-events-none';
    }
    if (slide.from === tab) {
      return slide.dir === 'forward'
        ? ' max-md:absolute max-md:inset-0 max-md:animate-[slide-out-left_300ms_ease-out_forwards] max-md:[will-change:transform] max-md:pointer-events-none'
        : ' max-md:absolute max-md:inset-0 max-md:animate-[slide-out-right_300ms_ease-out_forwards] max-md:[will-change:transform] max-md:pointer-events-none';
    }
    return '';
  };
  /** The chart row is visible on mobile while on the chart tab
   *  or while it is either side of an in-flight slide; otherwise
   *  it stays `max-md:hidden` (mounted, so symbol / interval /
   *  drawings survive the round trip). */
  const chartVisibleOnMobile =
    mobileTab === 'chart' || slide?.from === 'chart' || slide?.to === 'chart';

  return (
    <div className="flex h-dvh flex-col bg-tv-app text-tv-text">
      {/* Desktop only: the top toolbar is hidden on mobile (the
          floating capsules replace it). */}
      <div className="hidden md:block">
      <Toolbar
        symbol={symbol}
        interval={interval}
        onIntervalChange={(tf) => {
          setInterval(tf);
          setActiveTool(null);
          setZoomArmed(false);
          setActiveRange(null);
        }}
        indicators={indicators}
        onToggleIndicator={toggleIndicator}
        connectionStatus={connectionStatus}
        onOpenWatchlist={() => setMobileWatchlistOpen(true)}
        symbolList={symbolList}
        onSelectSymbol={selectSymbol}
        chartType={chartType}
        onChartTypeChange={setChartType}
        onUndo={() => chartRef.current?.undo()}
        onRedo={() => chartRef.current?.redo()}
        canUndo={canUndo}
        canRedo={canRedo}
        onReplayToggle={() => {
          if (mobileReplayPicking) {
            chartRef.current?.cancelReplayPicking();
          } else if (mobileReplay.active) {
            chartRef.current?.stopReplay();
          } else {
            chartRef.current?.startReplayPicking();
          }
        }}
        replayMode={
          mobileReplayPicking
            ? 'picking'
            : mobileReplay.active
              ? 'active'
              : 'idle'
        }
        theme={resolvedTheme}
        onToggleTheme={toggleTheme}
        onLogout={handleLogout}
        chartActionsSlotRef={chartActionsSlotRef}
      />
      </div>
      {/* Mobile tab slide viewport (2026-12-11): the three tab
          pages share this flex-1 column. At rest it is a plain
          flex container — desktop geometry is unchanged (the chart
          row is still the only flex-1 child) — and during a slide
          it becomes the relative overflow-hidden viewport the two
          pages slide inside. The bottom chrome (capsule row /
          mini bar + nav) lives below it and never slides. */}
      <div
        className={`flex min-h-0 flex-1 flex-col ${slide ? 'max-md:relative max-md:overflow-hidden' : ''}`}
      >
      <div
        className={`flex min-h-0 flex-1 ${chartVisibleOnMobile ? '' : 'max-md:hidden'}${slideClassFor('chart')}`}
      >
        <DrawingBar
          activeTool={activeTool}
          onToolChange={handleToolChange}
          cursorMode={cursorMode}
          onCursorModeChange={setCursorMode}
          keepDrawing={keepDrawing}
          onToggleKeepDrawing={toggleKeepDrawing}
          globalDrawing={globalDrawing}
          onToggleHideAll={() =>
            setGlobalDrawing((prev) => ({ ...prev, hideAll: !prev.hideAll }))
          }
          onToggleLockAll={() =>
            setGlobalDrawing((prev) => ({ ...prev, lockAll: !prev.lockAll }))
          }
          onClearScope={(scope) =>
            chartRef.current?.clearDrawings(scope)
          }
          getClearCounts={() =>
            chartRef.current?.getClearCounts() ?? { all: 0, interval: 0 }
          }
          sheetOpen={drawingSheetOpen}
          onSheetOpenChange={setDrawingSheetOpen}
          onUndo={() => chartRef.current?.undo()}
          canUndo={canUndo}
          onRedo={() => chartRef.current?.redo()}
          canRedo={canRedo}
        />
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            <Chart
              ref={chartRef}
              symbol={symbol}
              interval={interval}
              source={source}
              activeTool={activeTool}
              onToolDone={() => setActiveTool(null)}
              onSelectTool={(tool) => handleToolChange(tool, false)}
              zoomArmed={zoomArmed}
              onZoomDone={() => setZoomArmed(false)}
              onZoomApplied={() => setActiveRange(null)}
              cursorMode={cursorMode}
              onCursorModeChange={setCursorMode}
              globalDrawing={globalDrawing}
              onToggleHideAll={() =>
                setGlobalDrawing((prev) => ({
                  ...prev,
                  hideAll: !prev.hideAll,
                }))
              }
              indicators={indicators}
              chartType={chartType}
              appearance={effectiveAppearance}
              theme={resolvedTheme}
              onOpenAppearanceSettings={() => setAppearanceDialogOpen(true)}
              chartActionsSlotRef={chartActionsSlotRef}
              onResetView={() => setActiveRange('1M')}
              onConnectionStatus={setConnectionStatus}
              onLastTick={setLastTickAt}
              onOkxTransport={setOkxTransport}
              connectionStatus={connectionStatus}
              lastTickAt={lastTickAt}
              okxTransport={okxTransport}
              continuousDraw={drawContinuous || keepDrawing}
              onHistoryChange={handleHistoryChange}
              onCycleSymbol={cycleSymbol}
              onCycleInterval={cycleInterval}
              pageOverlayOpen={
                appearanceDialogOpen ||
                mobileSheet !== null ||
                mobileWatchlistOpen ||
                drawingSheetOpen
              }
              onReplayStateChange={setMobileReplay}
              onReplayPickingChange={setMobileReplayPicking}
            />
            {/* Mobile (<md): TV-style top bar over the chart —
                left [icon symbol | green dot interval badge],
                right circular chevron slides back to the
                watchlist (2026-12-04, Ryan; slide transition
                since 2026-12-11). The bottom toolbar (capsule)
                is always visible on the chart — it lives in
                MobileBottomBar below the chart row and no longer
                overlays it. */}
            <MobileTopBar
              symbol={symbol}
              interval={interval}
              onOpenSymbolList={() => setMobileSheet('symbol')}
              onOpenIntervalSheet={() => setMobileSheet('interval')}
              onLogout={handleLogout}
              onMinimize={() => switchMobileTab('watchlist')}
              theme={resolvedTheme}
              onToggleTheme={toggleTheme}
            />
            {/* PEAK logo, TV-style: bottom-left inside the chart
                pane, above the range bar (moved from the status bar
                2026-12-11, Ryan). Desktop only; pointer-events-none
                so it never intercepts a press; ink follows the
                theme via --peak-logo-ink (white on dark, black on
                light). bottom-8 clears the ~22px time axis.
                STACKED lockup since 2026-12-11 (Ryan: inline mark
                looked cheap) — big arc+peaks mark on top, small
                PEAK text below; text-[16px] sets the em scale
                (~104px wide, ~75px tall). */}
            <div
              data-testid="chart-peak-logo"
              aria-hidden="true"
              className="pointer-events-none absolute bottom-8 left-3 z-10 hidden text-[16px] md:block"
              style={{ color: 'var(--peak-logo-ink)' }}
            >
              <PeakLogo />
            </div>
            {/* Mobile (<md): same STACKED PEAK logo, TV-style
                bottom-left inside the chart pane, above the time
                axis (Ryan 2026-12-11, TV mobile screenshot: TV puts
                its logo in the same spot). Mobile only (md:hidden);
                the desktop overlay above is untouched. Same
                pointer-events-none + --peak-logo-ink behaviour and
                the same bottom-8 (clears the ~22px time axis), at
                text-[13px] so the stacked lockup is narrower
                (~85px wide, ~61px tall) on the 390px screen. The
                capsule row lives below the chart pane (real flex
                row, not an overlay), so the logo cannot cover it. */}
            <div
              data-testid="chart-peak-logo-mobile"
              aria-hidden="true"
              className="pointer-events-none absolute bottom-8 left-3 z-10 block text-[13px] md:hidden"
              style={{ color: 'var(--peak-logo-ink)' }}
            >
              <PeakLogo />
            </div>
          </div>
          {/* Desktop only: hidden on mobile, the chart fills to the
              capsules instead (see the layout comment at the top). */}
          <div className="hidden md:block">
          <RangeBar
            activeRange={activeRange}
            onRange={(range) => {
              chartRef.current?.setRange(range);
              setActiveRange(range);
            }}
          />
          </div>
          {/* No status bar any more (2026-12-11, Ryan): its left
              section (logo + symbol + clock) was deleted, the tick
              moved to the legend and the data sources to the account
              menu's 資訊 item, leaving nothing to show — so the
              whole bar goes rather than an empty strip. */}
        </main>
        <Watchlist
          prices={prices}
          stockQuotes={stockQuotes}
          okxPrices={okxPrices}
          cryptoEntries={watchlist}
          activeSymbol={symbol}
          symbolList={symbolList}
          stockSymbols={stockWatchlist}
          onAddStock={addStock}
          onRemoveStock={removeStock}
          onSelectStock={selectStock}
          activeSource={source}
          onSelect={(next, src) => {
            selectSymbol(next, src);
            setMobileWatchlistOpen(false);
          }}
          onAdd={(next, src) => {
            addSymbol(next, src);
            setMobileWatchlistOpen(false);
          }}
          onRemove={removeSymbol}
          mobileOpen={mobileWatchlistOpen}
          onCloseMobile={() => setMobileWatchlistOpen(false)}
          collapsed={watchlistCollapsed}
          onToggleCollapse={() => setWatchlistCollapsed((v) => !v)}
          category={watchlistCategory}
          onCategoryChange={setWatchlistCategory}
        />
      </div>
      {/* Mobile (<md) watchlist tab: the full-page watchlist. The
          chart row above stays mounted (hidden with max-md:hidden),
          so symbol / interval / drawings survive the round trip.
          Desktop never renders this (the page root is md:hidden).
          During a slide the outgoing page stays mounted too, so
          both sides of the push render at once. */}
      {(mobileTab === 'watchlist' ||
        slide?.from === 'watchlist' ||
        slide?.to === 'watchlist') && (
        <MobileWatchlistPage
          prices={prices}
          stockQuotes={stockQuotes}
          okxPrices={okxPrices}
          lists={watchlists.lists}
          activeList={activeWatchlist}
          activeSymbol={symbol}
          activeSource={source}
          symbolList={symbolList}
          onSelectSymbol={selectSymbolAndShowChart}
          onSelectStock={selectStockAndShowChart}
          onPickSymbol={selectSymbol}
          onPickStock={selectStock}
          onAddCrypto={(listId, s, src = 'binance') =>
            addEntryToList(listId, src, s)
          }
          onRemoveCrypto={(listId, s, src = 'binance') =>
            removeEntryFromList(listId, src, s)
          }
          onAddStock={(listId, t) => addEntryToList(listId, 'yahoo', t)}
          onRemoveStock={(listId, t) =>
            removeEntryFromList(listId, 'yahoo', t)
          }
          onActivateList={activateList}
          onCreateList={createList}
          onRenameList={renameList}
          onDeleteList={deleteList}
          onReorder={reorderList}
          category={watchlistCategory}
          onCategoryChange={setWatchlistCategory}
          slideClass={slideClassFor('watchlist')}
        />
      )}
      {/* Mobile (<md) menu tab: settings / logout / about.
          Same mount pattern as the watchlist tab above. */}
      {(mobileTab === 'menu' ||
        slide?.from === 'menu' ||
        slide?.to === 'menu') && (
        <MobileMenuPage
          onOpenAppearanceSettings={() => setAppearanceDialogOpen(true)}
          onLogout={handleLogout}
          slideClass={slideClassFor('menu')}
        />
      )}
      </div>
      {/* Mobile (<md): bottom bar below the chart row — swipeable
          symbol/interval capsule (left, flexible) + actions capsule
          (right, compact). A real flex row, not an overlay, so the
          chart's volume pane and time axis stay fully visible.
          Always visible on the chart tab (2026-12-04, Ryan: bring
          back the original capsule). Hidden on desktop, hidden on
          mobile unless on the chart tab (the bottom nav + mini bar
          stay). The mini bar is the thing the top-right chevron
          toggles now, not this bar. */}
      <div
        className={`shrink-0 ${mobileTab !== 'chart' ? 'max-md:hidden' : ''}`}
      >
      {/* Mobile K-line replay (2026-12-05, Ryan: TV desktop parity):
          while replay is picking or active, the replay bar REPLACES
          the capsule bar in this slot (same position, same height
          class). The capsule's swipe would switch symbol/interval,
          which exits replay by engine design, so it has no useful
          job while replay is on; the capsule bar returns unchanged
          when replay exits. */}
      {mobileTab === 'chart' &&
      (mobileReplay.active || mobileReplayPicking) ? (
        <MobileReplayBar
          replay={mobileReplay}
          picking={mobileReplayPicking}
          onCancelPick={() => chartRef.current?.cancelReplayPicking()}
          onConfirmPick={() => chartRef.current?.confirmReplayPick()}
          onPlay={() => chartRef.current?.playReplay()}
          onPause={() => chartRef.current?.pauseReplay()}
          onStep={() => chartRef.current?.stepReplay()}
          onStepBack={() => chartRef.current?.stepBackReplay()}
          onSpeed={(ms) => chartRef.current?.setReplaySpeed(ms)}
          onExit={() => chartRef.current?.stopReplay()}
        />
      ) : (
      <MobileBottomBar
        symbol={symbol}
        interval={interval}
        watchlist={watchlist}
        stockWatchlist={stockWatchlist}
        swipeEntries={swipeEntries}
        onSelectSymbol={selectSymbol}
        onSelectStock={selectStock}
        activeSource={source}
        onIntervalChange={(tf) => {
          setInterval(tf);
          setActiveTool(null);
          setZoomArmed(false);
          setActiveRange(null);
        }}
        onOpenWatchlist={() => switchMobileTab('watchlist')}
        onOpenDrawingSheet={() => setDrawingSheetOpen(true)}
        layouts={layouts}
        onSaveLayout={saveLayout}
        onOpenLayout={openLayout}
        onDeleteLayout={deleteLayout}
        indicators={indicators}
        onToggleIndicator={toggleIndicator}
        onOpenAppearanceSettings={() => setAppearanceDialogOpen(true)}
        chartType={chartType}
        onChartTypeChange={setChartType}
        onOpenObjectList={() => chartRef.current?.openObjectList()}
        onStartReplay={() => chartRef.current?.startReplayPicking()}
        onUndo={() => chartRef.current?.undo()}
        canUndo={canUndo}
        onRedo={() => chartRef.current?.redo()}
        canRedo={canRedo}
        onResetView={() => {
          chartRef.current?.resetView();
          setActiveRange('1M');
        }}
        sheet={mobileSheet}
        onSheetChange={setMobileSheet}
      />
      )}
      </div>
      {/* Mobile (<md): floating mini quote bar + bottom nav — only on
          the watchlist / menu tabs, NEVER on the chart tab
          (2026-12-05, Ryan: the nav must not appear on the chart;
          the way back is the ∨ minimise chevron / the bottom
          toolbar). The container is relative; the mini bar is
          absolutely positioned just above the nav (bottom-full),
          floating over the bottom of the scrollable content so list
          rows blur through its frosted glass. The wrapper has NO
          background — the capsule itself is the only surface — and
          is pointer-events-none so taps pass through its margins
          to the rows beneath (the capsule button re-enables them).
          The mini bar unmounts on the chart tab (its quote polling
          pauses there and restarts on mount). Hidden on desktop
          (md:hidden on the container + the components' roots). */}
      {mobileTab !== 'chart' && (
        <div className="relative shrink-0 md:hidden">
          <div className="pointer-events-none absolute inset-x-0 bottom-full px-3 pb-2">
            <MobileMiniQuoteBar
              symbol={symbol}
              source={source}
              interval={interval}
              symbolList={symbolList}
              cryptoTick={prices[symbol]}
              stockQuote={stockQuotes[symbol]}
              onTap={() => switchMobileTab('chart')}
            />
          </div>
          <MobileBottomNav tab={mobileTab} onTabChange={switchMobileTab} />
        </div>
      )}
      {appearanceDialogOpen && (
        <ChartAppearanceDialog
          initial={appearance}
          onChange={setAppearance}
          onClose={() => setAppearanceDialogOpen(false)}
          themePreference={themePreference}
          onThemePreferenceChange={handleThemePreferenceChange}
        />
      )}
    </div>
  );
}
