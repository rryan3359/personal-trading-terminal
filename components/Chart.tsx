'use client';

/**
 * Chart.tsx — klinecharts wrapper (klinecharts 10.1.1, verified API).
 *
 * v10 has no applyNewData / updateData. Data flows through the DataLoader:
 *   init -> setSymbol -> setPeriod -> setDataLoader({ getBars, subscribeBar, unsubscribeBar })
 * - getBars: history from /api/klines (type "init" = latest, "backward" = older, endTime = timestamp - 1)
 * - subscribeBar: live candles from the Binance WebSocket; the callback the
 *   chart hands us updates the last candle (same timestamp) or appends a new
 *   one (newer timestamp). No manual updateData call is needed.
 * - setSymbol / setPeriod re-trigger getBars("init") automatically.
 *
 * Drawings are persisted per symbol in localStorage (v3 store, see
 * lib/store.ts) and restored after each init load, so they survive
 * symbol/timeframe switches. Overlays default to every interval;
 * the settings dialog can limit one to a chosen set of intervals
 * (visibleIntervals). Crosshair, wheel zoom and drag pan are klinecharts
 * defaults (explicitly enabled here); the dark theme is applied via
 * setStyles at init.
 *
 * If an init load delivers no bars (unknown/delisted symbol, or the
 * request failed), the chart is left empty and an error banner is
 * shown instead of the previous symbol's candles — and no live socket
 * is opened for a symbol that has no data. Symbol validation in the
 * Watchlist normally prevents this path; the banner is the last line
 * of defence.
 *
 * ChartEngine (lib/chart-engine.ts, Phase 3 Step 8) owns the
 * klinecharts instance, data loading, the live socket, indicators,
 * chart type and range fitting; this file is the composition root
 * (controllers + React state + JSX + wiring).
 *
 * Drawing system (all klinecharts 10.1.1 APIs verified against the
 * installed types): createOverlay returns the new overlay id;
 * overrideOverlay(Partial<OverlayCreate>) edits; removeOverlay({ id })
 * deletes; getOverlays() reads live state. Undo/redo snapshots the
 * persisted model (max 50 steps). Selection is tracked via the
 * onSelected/onDeselected overlay callbacks.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { type KLineData } from 'klinecharts';
import type { Interval, DataSourceId } from '@/lib/types';
import { INTERVAL_LABELS } from '@/lib/types';
import { formatPrice, formatTouchTime } from '@/lib/format';
import type { BinanceSocketStatus } from '@/lib/ws/binance';
import ChartContextMenu, {
  type ContextMenuItem,
} from '@/components/ChartContextMenu';
import ChartLegend from '@/components/ChartLegend';
import { legendLiveStore } from '@/lib/legend-live-store';
import ReplayBar, { IDLE_REPLAY } from '@/components/ReplayBar';
import DrawingSelectionToolbar, {
  BarGearIcon,
  type DrawingSelectionToolbarHandle,
} from '@/components/DrawingSelectionToolbar';
import ObjectList, {
  type ObjectListItem,
} from '@/components/ObjectList';
import OverlaySettingsDialog, {
  type DialogTab,
  type OverlayDialogDraft,
} from '@/components/OverlaySettingsDialog';
import {
  DRAWING_TOOLS,
  INTERVAL_MS,
  type ChartType,
  type DrawingTool,
  type RangeId,
} from '@/lib/chart-config';
import {
  createContextMenuController,
  type ContextMenuController,
  type ContextMenuState,
} from '@/lib/chart-context-menu';
import {
  createCrosshairController,
  type CrosshairController,
} from '@/lib/chart-crosshair';
import {
  applyPriceAxisType,
  createChartEngine,
  type ChartEngine,
  type ReplayState,
} from '@/lib/chart-engine';
import {
  createInteractionModeController,
  type InteractionModeController,
} from '@/lib/chart-interaction-mode';
import {
  buildAppearanceStyles,
  type AppearanceSettings,
} from '@/lib/chart-appearance';
import { DrawingHistoryManager } from '@/lib/drawing-history';
import {
  isInView,
  MEASURE_NAME,
  normalizeZLevels,
  type OverlayLineParsers,
} from '@/lib/drawing-model';
import {
  createDrawingPersistence,
  type DrawingPersistence,
  type OverlayTemplates,
} from '@/lib/drawing-persistence';
import {
  createDrawingController,
  logicalLineStyle,
  parseLineColor,
  type DrawingController,
  type SelectedOverlayState,
} from '@/lib/drawing-controller';
import {
  createDrawingHotkeys,
  type DrawingHotkeys,
} from '@/lib/drawing-hotkeys';
import {
  createDrawingGlobalState,
  type DrawingGlobalState,
  type GlobalDrawingFlags,
} from '@/lib/drawing-global-state';
import { DrawingMultiSelect } from '@/lib/drawing-multiselect';
import { continuousPointsToPixels } from '@/lib/continuous-x';
import type { CursorMode } from '@/lib/cursor-mode';
import {
  rectangleControlPoint,
  setOverlayTheme,
} from '@/lib/chart-theme';
import {
  buildThemeChartStyles,
  type ResolvedTheme,
} from '@/lib/theme';
import { positionControlPoint } from '@/lib/position-v2';
import {
  applyShiftConstrain,
  applyShiftShapeConstrain,
  isConstrainableTool,
  isShapeConstrainableTool,
} from '@/lib/drawing-shift-constrain';
import {
  attachPressDragDraw,
  driveCurrentDrawPreview,
} from '@/lib/drawing-press-drag-draw';
import {
  createTouchCrosshair,
  type TouchAimPoint,
  type TouchCrosshair,
} from '@/lib/touch-crosshair';
import {
  applyZoomToRect,
  attachZoomDragGesture,
  computeZoomTarget,
  type ZoomRect,
} from '@/lib/drawing-zoom';
import {
  drawingsKey,
  getLastPositionInputs,
  getMagnetMode,
  getToolMemory,
  loadDrawingsStore,
  saveDrawingsStore,
  type SavedOverlay,
} from '@/lib/store';

export interface ChartHandle {
  /** Remove drawings for the current symbol (and their saved copy).
   *  'all' (default): every interval; 'interval': only the ones on
   *  the current interval. One history step, fully undoable. */
  clearDrawings: (scope?: 'all' | 'interval') => void;
  /** Drawing counts for the clear flyout's confirm text. */
  getClearCounts: () => { all: number; interval: number };
  /** Undo the last drawing change. No-op when nothing to undo. */
  undo: () => void;
  /** Redo an undone drawing change. No-op when nothing to redo. */
  redo: () => void;
  /**
   * Fit a calendar range into the chart width, pinned to the latest
   * candle. The span is capped by the candles actually loaded (500 per
   * init load, more on scroll), so wide ranges on short intervals show
   * the widest available window.
   */
  setRange: (range: RangeId) => void;
  /** Restore the default view (same range as the context menu's 重設圖表檢視). */
  resetView: () => void;
  /** Open the object list panel. */
  openObjectList: () => void;
  /**
   * Mobile K-line replay (2026-12-05): enter replay start picking
   * (the 分析中心 K線重播 cell calls this via the page). The
   * picking flow itself is the existing one (tap a bar to choose
   * the start point); this only arms it.
   */
  startReplayPicking: () => void;
  /** Leave picking without starting a replay. */
  cancelReplayPicking: () => void;
  /** Start the replay at the current pick line's bar (the 開始重播
   *  button). No-op when there is no pick bar yet. */
  confirmReplayPick: () => void;
  /**
   * Replay playback controls (thin wrappers over the engine;
   * no-ops when replay is off, same as the desktop ReplayBar's
   * callbacks).
   */
  playReplay: () => void;
  pauseReplay: () => void;
  stepReplay: () => void;
  /** Step BACK one bar (music-player 上一首）. No-op at the start
   *  bar; pauses playback. */
  stepBackReplay: () => void;
  setReplaySpeed: (ms: number) => void;
  stopReplay: () => void;
  /**
   * Cross-device sync live-apply: rebuild the current view's overlays
   * from the (just merged) drawings store. Returns false and does
   * nothing when it is unsafe — a tool is armed, a drawing / drag is
   * in progress, replay is playing, or picking is active — because
   * those own overlays restoreDrawings would wipe (in-progress draw,
   * replay cursor / pick line). The merged data stays in localStorage
   * and the next view switch restores it.
   */
  reloadDrawings: () => boolean;
}

export interface ChartProps {
  symbol: string;
  interval: Interval;
  /**
   * Stage D (parity pass): the data source the drawings belong to.
   * The store is keyed `${source}:${symbol}` (v4). Defaults to
   * Binance — the only source that exists today (page passes
   * AVAILABLE_SOURCES[0]).
   */
  source?: DataSourceId;
  /** Currently armed drawing tool, or null when none is armed. */
  activeTool: DrawingTool | null;
  /** Called when an interactive drawing finishes (so the toolbar can disarm). */
  onToolDone: () => void;
  /**
   * Stage A (parity pass): arm a tool from a hotkey (Alt+T/H/J/F,
   * Alt+Shift+R) through the same set path the toolbar uses.
   */
  onSelectTool?: (tool: DrawingTool) => void;
  /**
   * Stage B (parity pass): cursor mode (Cross / Dot / Arrow /
   * Eraser), owned by the page and persisted `ptt:cursor-mode`.
   * The effective pointer is Cross while a tool is armed.
   */
  cursorMode: CursorMode;
  /**
   * Stage C (parity pass): chart-level drawing flags (Hide all /
   * Lock all), owned by the page and persisted
   * `ptt:drawings-global`. Chart applies them (and the controller
   * re-imposes them after restores / draw ends / undo rebuilds).
   */
  globalDrawing: GlobalDrawingFlags;
  /** Stage B: switch the cursor mode (flyout pick). Alt+C used to
   *  select the cross cursor; Stage E rebinds it to the Cross Line
   *  tool, so the cursor is flyout-only now. */
  onCursorModeChange: (mode: CursorMode) => void;
  /**
   * Stage E: toggle the page-owned Hide all flag (Ctrl+Alt+H). Same
   * setter the toolbar button uses; the hotkeys module calls it
   * through a ref, so the prop is optional for older callers.
   */
  onToggleHideAll?: () => void;
  /** Indicator names currently enabled, e.g. ["MA", "VOL"]. */
  indicators: string[];
  /** Candle render style: 蠟燭圖 / 美國線 / 面積圖. */
  chartType: ChartType;
  /** User-customisable chart appearance (colors, grid, axis font
   *  size). Owned by the page (shared desktop + mobile, persisted
   *  in localStorage); applied via setStyles on change. The page
   *  passes the THEME-DERIVED appearance (see lib/theme.ts) — the
   *  saved appearance is the dark palette, the light structural
   *  colours are overlaid by the theme. */
  appearance: AppearanceSettings;
  /** Resolved theme (dark | light). Drives the overlay-figure
   *  theme (setOverlayTheme: position entry line / text-annotation
   *  default) and the control-point border override, applied in
   *  the same effect as the appearance styles. */
  theme: ResolvedTheme;
  /** Open the chart appearance dialog (toolbar gear, chart-corner
   *  gear, context menu). */
  onOpenAppearanceSettings?: () => void;
  /**
   * Top-bar slot (in Toolbar, immediately left of 登出) that hosts
   * the chart's settings-gear + object-list buttons via a portal,
   * so they keep Chart-local state (object-list count / open) while
   * rendering in the top bar. Moved from the chart's top-right
   * corner 2026-12-11 (Ryan). */
  chartActionsSlotRef?: RefObject<HTMLDivElement | null>;
  /**
   * Called after the context menu's 重設圖表檢視 restores the default
   * view, so the page can sync the RangeBar highlight (activeRange
   * lives in the page, not in Chart).
   */
  onResetView?: () => void;
  onConnectionStatus?: (status: BinanceSocketStatus) => void;
  /**
   * OKX chart transport for the status bar label ('ws' / 'rest' /
   * null). Mirrors onConnectionStatus — Chart forwards it to the
   * engine, the engine reports it from the OKX branch.
   */
  onOkxTransport?: (transport: 'ws' | 'rest' | null) => void;
  /**
   * Live-feed status for the legend (2026-12-11, Ryan): moved here
   * from the deleted status bar. The last-tick clock and last
   * candle no longer round-trip through page/Chart state — the
   * engine writes them to lib/legend-live-store.ts and only the
   * legend subscribes (2026-12-12 drawing-lag round 2).
   */
  connectionStatus?: BinanceSocketStatus;
  okxTransport?: 'ws' | 'rest' | null;
  /** Keep the tool armed after each drawing (double-click / Shift-click). */
  continuousDraw?: boolean;
  /** Called when undo/redo availability changes. */
  onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;
  /**
   * Stage D (parity pass): Zoom-in tool armed (TV magnifier). While
   * armed, a press-drag on empty chart area draws a selection
   * rectangle and zooms to it; Esc or picking another tool disarms.
   * Owned by the page.
   */
  zoomArmed?: boolean;
  /** Disarm the zoom tool (Esc, another tool picked, view changed).
   *  A successful zoom does NOT disarm it (TV: the magnifier stays
   *  active for another zoom). */
  onZoomDone?: () => void;
  /**
   * Called after a zoom drag applied (time + price range changed),
   * so the page can clear the RangeBar highlight (the view no
   * longer matches any preset).
   */
  onZoomApplied?: () => void;
  /**
   * Desktop keyboard switching (Part B): cycle the symbol in the
   * active watchlist (+1 next, -1 prev, wraps). Called through a
   * ref by the drawing hotkeys; optional for older callers.
   */
  onCycleSymbol?: (dir: 1 | -1) => void;
  /**
   * Desktop keyboard switching (Part B): cycle the interval in
   * INTERVALS (+1 next, -1 prev, wraps). Called through a ref by
   * the drawing hotkeys; optional for older callers.
   */
  onCycleInterval?: (dir: 1 | -1) => void;
  /**
   * Desktop keyboard switching (Part B): true while a page-owned
   * dialog/sheet is open (appearance dialog, mobile sheets,
   * watchlist overlay, drawing sheet). Blocks the arrow switch;
   * Chart ORs in its own dialog + object list. Mirrored into a ref
   * so the once-created hotkeys always read the latest value.
   */
  pageOverlayOpen?: boolean;
  /**
   * Mobile K-line replay (2026-12-05): the page owns the mobile
   * replay bar (rendered in the bottom slot), so Chart forwards
   * the engine's replay state and the picking flag out through
   * these callbacks. Optional for older callers; mirrored into
   * refs because the engine is created once.
   */
  onReplayStateChange?: (s: ReplayState) => void;
  onReplayPickingChange?: (picking: boolean) => void;
}

/**
 * InteractionMode lives in lib/chart-interaction-mode.ts (Phase 3
 * Step 6); re-exported here so existing importers keep working.
 */
export type { InteractionMode } from '@/lib/chart-interaction-mode';
/**
 * Wait for the library's own touch->click synthesis to select first
 * (B10, second timer). The library synthesises its tap handling after
 * touchend — no compatibility click reaches the container (measured:
 * probe-event-order.mjs, clicksDelta 0; the library's own synthesis
 * selects at ~40ms) — so the fallback cannot decide synchronously in
 * onPointerUp; it waits this long and then lets the mode decide.
 * Named constant owned by the state machine (see onContainerPointerUp).
 */
const TOUCH_FALLBACK_WAIT_MS = 150;
/**
 * Touch tap-to-select radii (mobile deselect fix, Ryan 2026-12-09).
 * New selection keeps the forgiving 24px search (a fingertip cannot
 * land on a thin line); keeping an existing selection uses the
 * desktop 6px radius instead — a tap 15px past the selected line
 * is blank space, not a tap on the line, and must deselect it.
 */
const TOUCH_SELECT_RADIUS_PX = 24;
const TOUCH_KEEP_RADIUS_PX = 6;
/**
 * Touch tap movement allowance (mobile deselect fix, Ryan
 * 2026-12-09). A real fingertip tap often drifts >10px, which the
 * old threshold rejected outright — the tap never reached the
 * fallback, so the selection could never be cancelled that way.
 * 20px still excludes real pans/drags (the mode check in the
 * timer callback skips those anyway).
 */
const TOUCH_TAP_MAX_MOVE_PX = 20;
/**
 * Touch crosshair long-press (2026-12-10, Ryan: "按著一秒半在
 * 顯示出來 不然有點煩"). With no tool armed, a touch press no
 * longer shows the crosshair at once: the finger must hold still
 * for this long before it appears. A tap or a pan (move past the
 * drift allowance below, or release) never shows it. Tool-armed
 * tap-to-place is untouched (crosshair shows immediately on arm).
 */
const TOUCH_CROSSHAIR_LONG_PRESS_MS = 1500;
/**
 * Long-press crosshair switch. Disabled 2026-12-13 (Ryan:
 * "我想先把按兩秒跳出十字線先關掉我覺得他也導致繪圖用起來
 * 怪怪的"): with no tool armed, holding a finger still never
 * shows the crosshair; pan/scroll is unaffected. Tool-armed /
 * drawing crosshair (tap-to-place aiming) and the desktop
 * crosshair are untouched. Flip to true to restore the 1.5s
 * long-press behaviour above.
 */
const TOUCH_CROSSHAIR_LONG_PRESS_ENABLED = false;
/** Max finger drift (px) from the press point while waiting for
 *  the long-press; past this the press is a pan, not a hold. */
const TOUCH_LONG_PRESS_MAX_MOVE_PX = 10;
/** P3 (2026-12-10, mobile drag-jump fix): Manhattan distance (px)
 *  from the touch press point before the React touch move handler
 *  follows the finger (crosshair + draw preview) — matches
 *  klinecharts' CancelTap (5px Manhattan) in _touchMoveHandler,
 *  so the app and the library start moving on the same frame. */
const TOUCH_MOVE_MIN_MANHATTAN_PX = 5;
/**
 * SelectedOverlayState lives in lib/drawing-controller.ts (Phase 3
 * Step 7); re-exported here so existing importers keep working.
 */
export type { SelectedOverlayState };

/** Distance from a point to the segment a–b (px). Touch tap fallback. */
function distToSegment(
  px: number,
  py: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - a.x) * dx + (py - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

/** Deterministic id of a main line's accompanying text annotation. */
const Chart = forwardRef<ChartHandle, ChartProps>(function Chart(
  {
    symbol,
    interval,
    source = 'binance',
    activeTool,
    onToolDone,
    onSelectTool,
    cursorMode,
    onCursorModeChange,
    onToggleHideAll,
    globalDrawing,
    indicators,
    chartType,
    appearance,
    theme,
    onOpenAppearanceSettings,
    chartActionsSlotRef,
    onResetView,
    onConnectionStatus,
    onOkxTransport,
    connectionStatus,
    okxTransport,
    continuousDraw = false,
    onHistoryChange,
    zoomArmed = false,
    onZoomDone,
    onZoomApplied,
    onCycleSymbol,
    onCycleInterval,
    pageOverlayOpen = false,
    onReplayStateChange,
    onReplayPickingChange,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  /**
   * ChartEngine (Phase 3 Step 8): owns the klinecharts instance,
   * data loading, the live socket, indicators, chart type and range
   * fitting (lib/chart-engine.ts). Chart holds a single instance in
   * this ref; it is created by the init effect below.
   */
  const engineRef = useRef<ChartEngine | null>(null);
  const chartVisibleRef = useRef(true);

  // Refs mirror the latest props so DataLoader closures (registered once)
  // always fetch/subscribe for the current symbol + interval.
  const symbolRef = useRef(symbol);
  const intervalRef = useRef(interval);
  const sourceRef = useRef(source);
  const chartTypeRef = useRef(chartType);
  const indicatorsRef = useRef(indicators);
  const onToolDoneRef = useRef(onToolDone);
  const onSelectToolRef = useRef(onSelectTool);
  const cursorModeRef = useRef(cursorMode);
  const onCursorModeChangeRef = useRef(onCursorModeChange);
  const onToggleHideAllRef = useRef(onToggleHideAll);
  const globalDrawingRef = useRef(globalDrawing);
  const onConnectionStatusRef = useRef(onConnectionStatus);
  const onOkxTransportRef = useRef(onOkxTransport);
  const activeToolRef = useRef(activeTool);
  const continuousDrawRef = useRef(continuousDraw);
  const onHistoryChangeRef = useRef(onHistoryChange);
  const onOpenAppearanceSettingsRef = useRef(onOpenAppearanceSettings);
  const onResetViewRef = useRef(onResetView);
  const zoomArmedRef = useRef(zoomArmed);
  const onZoomDoneRef = useRef(onZoomDone);
  const onZoomAppliedRef = useRef(onZoomApplied);
  const onCycleSymbolRef = useRef(onCycleSymbol);
  const onCycleIntervalRef = useRef(onCycleInterval);
  const pageOverlayOpenRef = useRef(pageOverlayOpen);
  const onReplayStateChangeRef = useRef(onReplayStateChange);
  const onReplayPickingChangeRef = useRef(onReplayPickingChange);
  onReplayStateChangeRef.current = onReplayStateChange;
  onReplayPickingChangeRef.current = onReplayPickingChange;
  symbolRef.current = symbol;
  intervalRef.current = interval;
  sourceRef.current = source;
  zoomArmedRef.current = zoomArmed;
  onZoomDoneRef.current = onZoomDone;
  onZoomAppliedRef.current = onZoomApplied;
  onCycleSymbolRef.current = onCycleSymbol;
  onCycleIntervalRef.current = onCycleInterval;
  pageOverlayOpenRef.current = pageOverlayOpen;
  chartTypeRef.current = chartType;
  indicatorsRef.current = indicators;
  onToolDoneRef.current = onToolDone;
  onSelectToolRef.current = onSelectTool;
  cursorModeRef.current = cursorMode;
  onCursorModeChangeRef.current = onCursorModeChange;
  onToggleHideAllRef.current = onToggleHideAll;
  globalDrawingRef.current = globalDrawing;
  onConnectionStatusRef.current = onConnectionStatus;
  onOkxTransportRef.current = onOkxTransport;
  activeToolRef.current = activeTool;
  continuousDrawRef.current = continuousDraw;
  onHistoryChangeRef.current = onHistoryChange;
  onOpenAppearanceSettingsRef.current = onOpenAppearanceSettings;
  onResetViewRef.current = onResetView;

  /**
   * Stage C (parity pass): the global hide/lock shadow map
   * (lib/drawing-global-state.ts). Chart holds a single instance in
   * a ref; the persistence layer reads its shadow, the controller
   * applies through it. Created before the persistence instance
   * below, whose shadow getter closes over this ref.
   */
  const globalStateRef = useRef<DrawingGlobalState | null>(null);
  if (globalStateRef.current === null) {
    globalStateRef.current = createDrawingGlobalState();
  }
  const globalState = globalStateRef.current;

  const suppressSaveRef = useRef(false);
  /** True while restoreDrawings / applySnapshot rebuilds overlays. */
  const restoringRef = useRef(false);
  /**
   * G-19: "symbol:interval" of the last view whose restoreDrawings
   * completed. persistDrawings refuses to write for any other view,
   * so a persist racing the first restore can never overwrite the
   * stored drawings with an empty live list.
   */
  const lastRestoredKeyRef = useRef<string | null>(null);
  /**
   * Drawing persistence (Phase 3 Step 3): owns readMergedList /
   * persist / templates in lib/drawing-persistence.ts (origin:
   * inline in this file). Chart holds a single instance in a ref;
   * the thin wrappers below (readMergedList / persistDrawings)
   * delegate to it. The line parsers stay here (Step 7 style
   * helpers) and are injected; the G-05 corrupt-once flag lives in
   * the instance. Created before the templates state below, whose
   * lazy initializer reads through it.
   */
  const lineParsers: OverlayLineParsers = {
    parseLineColor,
    logicalLineStyle,
  };
  const persistenceRef = useRef<DrawingPersistence | null>(null);
  if (persistenceRef.current === null) {
    persistenceRef.current = createDrawingPersistence(
      () => engineRef.current?.getChart() ?? null,
      lineParsers,
      // Stage C: the global-state shadow corrects readMergedList
      // while a hide/lock flag is on (live fields are effective
      // values then, not the per-overlay originals).
      (id) => globalState.shadowFor(id),
      // Stage D: the drawings store is keyed `${source}:${symbol}`.
      () => sourceRef.current,
    );
  }
  const persistence = persistenceRef.current;
  /** Whether Ctrl/Cmd is currently held (temporarily inverts magnet). */
  const modifierRef = useRef(false);
  /** Guards the fill-opacity slider against one history push per drag. */
  const sliderHistoryPushedRef = useRef(false);
  /** Touch tap-to-select fallback (mobile): the tap that started the
   *  current touch. The selection it started from is no longer stored
   *  here: the fallback decision is mode-based now (see
   *  onContainerPointerUp), not an id comparison. */
  const touchTapStartRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    time: number;
  } | null>(null);
  /**
   * P1(a): a press on an existing overlay disarmed the tool to start
   * a drag — the disarm effect (useEffect on [activeTool]) must not
   * hide the touch crosshair for this disarm; it stays visible,
   * frozen at the press point for the drag (P2). Set in the
   * pointerdown disarm, consumed (cleared) by the effect. A plain
   * disarm (Esc, tool switch) never sets it, so the crosshair still
   * goes away with the tool then.
   */
  const p1aKeepCrosshairRef = useRef(false);
  /** P3 (TV Parity Audit Phase B) mouse click-to-select fallback:
   *  the mouse press the current click belongs to (cleared after
   *  each click is handled). Touch has its own ref above; mouse/pen
   *  never take the touch path. Pen stays out: the fallback is
   *  mouse-only, matching the audit's desktop-mouse scope. */
  const mouseClickStartRef = useRef<{
    x: number;
    y: number;
    time: number;
  } | null>(null);
  /** Pending fallback timer (one at most); cleared on unmount. */
  const touchFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  /** Pending touch-crosshair long-press timer (one at most);
   *  cleared on unmount, release, cancel, pinch, and tool arm. */
  const touchLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  /** Cancel a pending touch-crosshair long-press, if any. */
  const cancelTouchLongPress = (): void => {
    if (touchLongPressTimerRef.current) {
      clearTimeout(touchLongPressTimerRef.current);
      touchLongPressTimerRef.current = null;
    }
  };
  /**
   * Overlay id selected when the current touch press began
   * (captured in onContainerPointerDown, before the library's tap
   * synthesis can deselect it). The fallback timer compares its
   * 24px hit against this, not against the selection at timer
   * time — by then the library may already have deselected the
   * overlay, and re-selecting it from the stale 24px hit is the
   * desync that left the floating bar open with no control points.
   */
  const touchTapSelectedRef = useRef<string | null>(null);
  /** Previous touch tap, for the double-tap-to-open-dialog gesture. */
  const lastTouchTapRef = useRef<{ x: number; y: number; time: number } | null>(
    null,
  );
  // Timestamp until which clicks on the floating bar are ignored.
  // Set only by the Drawing -> Selected transition (draw end with
  // auto-select): the tap that ended the draw also produces a browser
  // compatibility click, which lands on the freshly rendered bar
  // (right under the finger) and would otherwise trigger whichever
  // button happens to be there (e.g. the line-style panel popping
  // open, or 刪除 deleting the just-drawn line). A deliberate tap on
  // a bar button always comes later — the user has to see the bar
  // first — so a 300ms window is safe. Cleared when mode leaves
  // Selected (see transitionMode), so a stale window can never
  // swallow a later selection's first bar click.
  const barIgnoreClicksUntilRef = useRef(0);

  // ---- interaction mode state machine (Phase 1 step 3) ---------------
  // Single source of truth for the chart interaction mode (Phase 0
  // §7.1), owned by the InteractionModeController in
  // lib/chart-interaction-mode.ts (Phase 3 Step 6). Refs only: a mode
  // change must never re-render Chart (step 2 moved high-frequency
  // updates out of React state; this must not move back). Every mode
  // change goes through transitionMode / enterOverlayMode /
  // exitOverlayMode below. Chart holds a single controller instance
  // in a ref; the aliases keep every existing call site's name.
  // The callbacks inject the two Selected side effects — the touch
  // fallback timer and the floating-bar compat-click guard both stay
  // refs in Chart (the guard is only read by the toolbar, Step 5).
  const interactionModeRef = useRef<InteractionModeController | null>(null);
  if (interactionModeRef.current === null) {
    interactionModeRef.current = createInteractionModeController({
      onEnterSelected: () => {
        if (touchFallbackTimerRef.current) {
          clearTimeout(touchFallbackTimerRef.current);
          touchFallbackTimerRef.current = null;
        }
      },
      onLeaveSelected: () => {
        barIgnoreClicksUntilRef.current = 0;
      },
    });
  }
  const interactionMode = interactionModeRef.current;
  const modeRef = interactionMode.modeRef;
  const measureJustDrawnRef = interactionMode.measureJustDrawnRef;
  const drawJustEndedRef = interactionMode.drawJustEndedRef;
  // Stage D (parity pass): zoom-drag state. zoomRect is the live
  // selection rectangle (container-relative px, null when not
  // dragging); zoomDragJustEndedRef is the one-shot click guard —
  // set by the drag gesture on release, consumed by the window
  // click capture first and by handleContainerClick as fallback.
  const [zoomRect, setZoomRect] = useState<ZoomRect | null>(null);
  const zoomDragJustEndedRef = useRef(false);
  const transitionMode = interactionMode.transitionMode;
  const enterOverlayMode = interactionMode.enterOverlayMode;
  const exitOverlayMode = interactionMode.exitOverlayMode;
  const [selected, setSelected] = useState<SelectedOverlayState | null>(null);
  /**
   * Stage C (parity pass): canvas multi-select set
   * (lib/drawing-multiselect.ts). Chart holds a single instance in
   * a ref; the ids are mirrored to React state via onChange so the
   * floating bar can render the multi mode. The primary selection
   * stays in `selected` above (controller-owned).
   */
  const [multiIds, setMultiIds] = useState<string[]>([]);
  const multiSelectRef = useRef<DrawingMultiSelect | null>(null);
  if (multiSelectRef.current === null) {
    multiSelectRef.current = new DrawingMultiSelect((ids) =>
      setMultiIds([...ids]),
    );
  }
  const multiSelect = multiSelectRef.current;
  /**
   * Overlay style templates, grouped by overlay name (tool type).
   * Mirror only: the DrawingSelectionToolbar owns the templates
   * state (Step 5); Chart keeps this copy for the settings dialog,
   * updated via onTemplatesChange.
   */
  const [templates, setTemplates] =
    useState<OverlayTemplates>(() => persistence.loadTemplates());
  /**
   * Object list (Phase 2 Step 5, G-07/G-08): panel open state, the
   * current projection (refreshed from readMergedList after every
   * mutation — never a second source of truth), and the ids checked
   * for batch actions. The panel itself is ObjectList.tsx.
   */
  const [objectListOpen, setObjectListOpen] = useState(false);
  /** Ref mirror of objectListOpen for the drawing controller's getter. */
  const objectListOpenRef = useRef(objectListOpen);
  objectListOpenRef.current = objectListOpen;
  const [objectListItems, setObjectListItems] = useState<ObjectListItem[]>(
    [],
  );
  const [objectListChecked, setObjectListChecked] = useState<string[]>([]);
  /** Outer chart wrapper (the floating bar's offset parent). */
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  /** Floating bar element (used for click-outside popover detection). */
  const barRef = useRef<HTMLDivElement | null>(null);
  /** Imperative handle of the floating bar (template apply for the dialog). */
  const toolbarRef = useRef<DrawingSelectionToolbarHandle | null>(null);
  /** Object-list panel element (outside-click close). */
  const objectListPanelRef = useRef<HTMLDivElement | null>(null);
  /** Object-list toggle button (outside-click close excludes it). */
  const objectListToggleRef = useRef<HTMLButtonElement | null>(null);
  /**
   * Portal target for the top-bar chart-actions slot (Toolbar
   * renders the container before Chart mounts, so the ref is set
   * by the time this effect runs). */
  const [topBarSlot, setTopBarSlot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    setTopBarSlot(chartActionsSlotRef?.current ?? null);
  }, [chartActionsSlotRef]);
  /** Shown when the current symbol's init load delivered no bars. */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** K-line replay state (IDLE_REPLAY when replay is off). */
  const [replay, setReplay] = useState<ReplayState>(IDLE_REPLAY);
  const [replayPicking, setReplayPicking] = useState(false);
  /** Candidate start bar while picking (the blue line's bar). Null =
   *  no line yet (no data, or the user has not tapped a bar). The
   *  ChartHandle's confirmReplayPick reads the ref mirror so it always
   *  sees the latest bar even if the handle closure is stale. Both are
   *  set together (startReplayPicking / movePickLine). */
  const [replayPickTs, setReplayPickTs] = useState<number | null>(null);
  const replayPickTsRef = useRef<number | null>(null);
  /** Start the replay at the current pick line's bar (the 開始重播
   *  button, desktop + mobile). No-op when there is no pick bar yet.
   *  Reads the ref mirror so it always sees the latest bar. */
  const startReplayAtPick = () => {
    const ts = replayPickTsRef.current;
    if (ts === null) return;
    setReplayPicking(false);
    engineRef.current?.startReplay(ts);
  };
  /** Enter picking (TV-style): the blue line starts at the last
   *  visible bar; the user drags / taps it to another bar, then
   *  confirms. Used by the handle (mobile) and the top Toolbar's
   *  replay button alike — callers must go through this (not set
   *  the flag directly), or the line would have no initial bar. */
  const beginReplayPicking = () => {
    const ts = engineRef.current?.getLastVisibleBarTs() ?? null;
    replayPickTsRef.current = ts;
    setReplayPickTs(ts);
    setReplayPicking(true);
  };
  /**
   * Replay pick already resolved by pointerup (see the picking
   * effect below): the following compatibility click must be
   * ignored, or a tap would start the replay twice.
   */
  const replayPickResolvedRef = useRef(false);
  // Mobile replay bar (page-owned): forward the picking flag out
  // to the page. (The engine state goes out via
  // onReplayStateChangeRef in the engine options below.)
  useEffect(() => {
    onReplayPickingChangeRef.current?.(replayPicking);
  }, [replayPicking]);
  /**
   * G-12: user-visible save failure (corrupt store / failed write).
   * Shown once per failure in the same banner style as loadError,
   * cleared by the next verified successful persist.
   */
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  /** Last loaded / live candle: written to the legend store (only
   *  ChartLegend re-renders per tick) and mirrored in this ref so
   *  the once-created context-menu controller (Step 4) always reads
   *  the latest candle for its price/time fallback. */
  const lastKlineRef = useRef<KLineData | null>(null);
  /**
   * Crosshair hover state (Phase 3 Step 1): owned by the
   * CrosshairController in lib/chart-crosshair.ts (origin: Phase 1
   * step 2a/2b). Chart holds a single instance in a ref; the legend
   * subscribes through it, so a hover update never re-renders Chart.
   * The init effect forwards onCrosshairChange to it; the container's
   * onMouseLeave and the symbol/interval switch clear through it.
   */
  const crosshairRef = useRef<CrosshairController | null>(null);
  if (crosshairRef.current === null) {
    crosshairRef.current = createCrosshairController(
      () => engineRef.current?.getChart() ?? null,
    );
  }
  const crosshair = crosshairRef.current;
  /**
   * Touch crosshair (2026-12-09, Ryan: mobile crosshair
   * should follow the finger like desktop hover). App-owned overlay
   * (lib/touch-crosshair.ts): the library has no API to move its
   * crosshair, so the controller draws its own lines + labels and
   * hides the built-in one while visible. Created once
   * in the effect below; the pointer handlers drive it. The active
   * touch pointer ids gate it: a second finger (pinch zoom) hides
   * it instead of fighting the gesture.
   */
  const touchCrosshairRef = useRef<TouchCrosshair | null>(null);
  const touchPointerIdsRef = useRef<Set<number>>(new Set());
  /**
   * TV tap-to-place (2026-12-09, mobile): the touch crosshair
   * stays where the finger left it while a tool is armed, so the
   * last touch client point is remembered for re-showing it on
   * tool arm (fall back to chart centre when there is none).
   */
  const lastTouchClientRef = useRef<{ x: number; y: number } | null>(null);
  /**
   * TV tap-to-place hint bar state (mobile only): the in-progress
   * draw's step / total points, or null when no touch draw is
   * active. Continuous tools (pen/path) report continuous: true
   * and show a drag hint instead of a step count.
   */
  const [tapDrawHint, setTapDrawHint] = useState<{
    step: number;
    totalPoints: number;
    continuous: boolean;
  } | null>(null);
  /** Pending delayed hint refresh after a tap (see below). */
  const tapHintRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  /** Mirror of the appearance prop (crosshair colour for the overlay). */
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  /**
   * Drawing undo/redo state (Phase 3 Step 2): owned by the
   * DrawingHistoryManager in lib/drawing-history.ts. Chart holds a
   * single instance in a ref; the thin wrappers below (pushHistory /
   * undo / redo) delegate to it, and applySnapshot stays here (it
   * needs drawingController.overlayCreate + the store + mode + the
   * object list).
   */
  const historyManagerRef = useRef<DrawingHistoryManager | null>(null);
  if (historyManagerRef.current === null) {
    historyManagerRef.current = new DrawingHistoryManager(
      (canUndo, canRedo) => onHistoryChangeRef.current?.(canUndo, canRedo),
    );
  }
  const historyManager = historyManagerRef.current;
  /** Stable chart accessor for the legend (step 2b). */
  const getChart = useCallback(() => engineRef.current?.getChart() ?? null, []);
  /**
   * Dev-only render counter for Phase 1 perf verification (CDP reads
   * window.__pttChartRenders). It runs after every commit of this
   * component, so its delta over a window is the whole-Chart render
   * rate. Production builds strip it entirely (NODE_ENV is replaced
   * statically at build time), so it costs nothing in the deployed
   * bundle and cannot affect behaviour.
   */
  const renderCountRef = useRef(0);
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    renderCountRef.current += 1;
    (window as unknown as { __pttChartRenders?: number }).__pttChartRenders =
      renderCountRef.current;
  });
  // Clear any pending touch tap-fallback timer on unmount.
  useEffect(
    () => () => {
      if (touchFallbackTimerRef.current) {
        clearTimeout(touchFallbackTimerRef.current);
      }
      if (tapHintRefreshTimerRef.current) {
        clearTimeout(tapHintRefreshTimerRef.current);
      }
      if (touchLongPressTimerRef.current) {
        clearTimeout(touchLongPressTimerRef.current);
      }
    },
    [],
  );
  // ---- drawing persistence -------------------------------------------
  // Thin wrappers over the DrawingPersistence instance (created
  // above): every existing call site keeps calling these names.
  // persist returns a PersistResult; `warning: undefined` means the
  // write was skipped, so the saveWarning banner is left untouched
  // (as the old inline early returns did); null clears it.

  const readMergedList = (
    symbol: string,
    interval: string,
  ): SavedOverlay[] => persistence.readMergedList(symbol, interval);

  const persistDrawings = (symbol: string, interval: string, source?: DataSourceId) => {
    const result = persistence.persist(
      symbol,
      interval,
      {
        suppressSave: suppressSaveRef.current,
        lastRestoredKey: lastRestoredKeyRef.current,
      },
      source,
    );
    if (result.warning !== undefined) setSaveWarning(result.warning);
  };

  // ---- undo / redo -----------------------------------------------------
  // Stacks, the pending-arm flag and the pre-move snapshot live in
  // the DrawingHistoryManager (lib/drawing-history.ts); these are
  // thin wrappers over it. applySnapshot stays here (see below).

  const pushHistory = () => {
    historyManager.push(
      readMergedList(symbolRef.current, intervalRef.current),
    );
  };

  const applySnapshot = (snapshotIn: SavedOverlay[]) => {
    const chart = engineRef.current?.getChart() ?? null;
    if (!chart) return;
    // G-16: renumber zLevels on undo/redo, order-preserving.
    const snapshot = normalizeZLevels(snapshotIn);
    const symbol = symbolRef.current;
    const interval = intervalRef.current;
    const store = loadDrawingsStore();
    // Stage D: v4 keys are `${source}:${symbol}`.
    store[drawingsKey(sourceRef.current, symbol)] = snapshot;
    saveDrawingsStore(store);
    restoringRef.current = true;
    suppressSaveRef.current = true;
    try {
      chart.removeOverlay();
      for (const o of snapshot.filter((o) => isInView(o, interval))) {
        chart.createOverlay(drawingController.overlayCreate(o));
        // Continuous X (2026-12-13): completed overlays drag /
        // render sub-bar; see markOverlayContinuous in
        // lib/drawing-controller.ts.
        const live = o.id ? chart.getOverlays({ id: o.id })[0] : undefined;
        if (live && live.drawingMode !== 'continuous') {
          live.drawingMode = 'continuous';
        }
      }
      drawingController.syncAllTextAnnotations();
      drawingController.resetChartClickOverlay();
    } finally {
      suppressSaveRef.current = false;
      restoringRef.current = false;
    }
    // Stage C: re-impose the global flags on the rebuilt overlays
    // (the snapshot holds per-overlay values; the live values must
    // be the effective ones again). The multi-selection does not
    // survive an undo/redo rebuild.
    const gIds = globalState.apply(chart, globalDrawingRef.current);
    for (const id of gIds) drawingController.syncTextAnnotation(id);
    multiSelect.clear();
    drawingController.clearSelection();
    // The rebuild wiped every overlay including an in-progress one
    // (undo/redo mid-draw), so no draw is in progress any more.
    drawingController.refreshObjectList();
    if (modeRef.current === 'Drawing') {
      transitionMode('Idle', 'snapshot-rebuild');
    }
  };

  const undo = () => {
    const prev = historyManager.undo(
      readMergedList(symbolRef.current, intervalRef.current),
    );
    if (!prev) return;
    applySnapshot(prev);
  };

  const redo = () => {
    const next = historyManager.redo(
      readMergedList(symbolRef.current, intervalRef.current),
    );
    if (!next) return;
    applySnapshot(next);
  };

  // ---- settings dialog (Phase 2) --------------------------------------

  const [dialogDraft, setDialogDraft] = useState<OverlayDialogDraft | null>(
    null,
  );
  const [dialogTab, setDialogTab] = useState<DialogTab>('style');
  /** Loaded candles at dialog-open time (coordinates tab: bar -> date). */
  const [dialogBars, setDialogBars] = useState<Array<{ timestamp: number }>>(
    [],
  );
  const dialogOpenRef = useRef(false);



  // ---- drawing controller (Phase 3 Step 7) --------------------------
  //
  // Owns overlay CRUD, selection, text annotations, the settings
  // dialog handlers and the object-list handlers in
  // lib/drawing-controller.ts (origin: inline in this file). Chart
  // holds a single instance in a ref; selection is mirrored to React
  // state through onSelectionChange for the floating bar / dialog,
  // the dialog draft state stays here and is driven through
  // onDialogOpen / onDialogClose, and the object list is mirrored
  // through onObjectListChange. The context-menu controller below
  // binds its actions to this controller.
  /**
   * Stage A (parity pass): drawing hotkeys (Ctrl+Y/C/V, Alt+tool
   * hotkeys, Shift tracking). Declared before the controller: the
   * controller deps read it through this ref at call time. The
   * instance is created after the controller (its deps close over
   * the controller); attach/detach lives in its own effect next to
   * the keyboard handler.
   */
  const hotkeysRef = useRef<DrawingHotkeys | null>(null);
  const drawingControllerRef = useRef<DrawingController | null>(null);
  if (drawingControllerRef.current === null) {
    drawingControllerRef.current = createDrawingController({
      getChart: () => engineRef.current?.getChart() ?? null,
      getSymbol: () => symbolRef.current,
      getInterval: () => intervalRef.current,
      // Stage D: the drawings store is keyed `${source}:${symbol}`.
      getSource: () => sourceRef.current,
      getActiveTool: () => activeToolRef.current,
      getContinuousDraw: () => continuousDrawRef.current,
      onToolDone: () => onToolDoneRef.current(),
      getMagnetMode,
      isModifierHeld: () => modifierRef.current,
      // Per-tool remembered settings (2026-12-05
      // drawing-tool-memory): each tool reuses its own last style.
      getToolMemory,
      getLastPositionInputs,
      // Position v2: the cursor's { timestamp, value } from the
      // crosshair's last point (paste-to-cursor anchor); null when
      // the mouse is off the chart.
      getCursorPoint: () => {
        const chart = engineRef.current?.getChart() ?? null;
        const last = crosshairRef.current?.getLastPoint() ?? null;
        if (!chart || !last) return null;
        const point = chart.convertFromPixel(
          [{ x: last.x, y: last.y }],
          last.paneId ? { paneId: last.paneId } : undefined,
        );
        const p = Array.isArray(point) ? point[0] : point;
        if (p?.timestamp === undefined || p?.value === undefined) {
          return null;
        }
        return { timestamp: p.timestamp, value: p.value };
      },
      mode: interactionMode,
      history: historyManager,
      persistence,
      suppressSaveRef,
      restoringRef,
      lastRestoredKeyRef,
      barIgnoreClicksUntilRef,
      measureJustDrawnRef,
      drawJustEndedRef,
      getObjectListOpen: () => objectListOpenRef.current,
      setObjectListOpen,
      onSelectionChange: setSelected,
      onDialogOpen: (draft, tab, bars) => {
        setDialogBars(bars);
        setDialogTab(tab);
        setDialogDraft(draft);
        dialogOpenRef.current = true;
      },
      onDialogClose: () => {
        setDialogDraft(null);
        dialogOpenRef.current = false;
      },
      onObjectListChange: (items, checked) => {
        setObjectListItems(items);
        setObjectListChecked(checked);
      },
      onSaveWarning: setSaveWarning,
      // Stage A (parity pass): live Shift state for the drag-end
      // constrain + Ctrl+drag clone, and the live-draw preview hook
      // (Shift constrain) after the P2 gate + P9 normalise.
      isShiftHeld: () => hotkeysRef.current?.isShiftHeld() ?? false,
      onDrawingPreview: (chart, overlay) => {
        if (!hotkeysRef.current?.isShiftHeld()) return;
        // Stage E: Shift while drawing a rectangle / ellipse
        // constrains the box to a square / circle; Stage G: the
        // range tools share the rectangle's square constrain.
        if (isShapeConstrainableTool(overlay.name)) {
          applyShiftShapeConstrain(chart, overlay);
          return;
        }
        if (!isConstrainableTool(overlay.name)) return;
        applyShiftConstrain(chart, overlay);
      },
      // Stage C (parity pass): chart-level hide/lock flags + shadow
      // map, and the canvas multi-select set (all Chart-owned, read
      // at call time, never captured).
      getGlobalDrawingState: () => globalDrawingRef.current,
      globalState,
      multiSelect,
    });
  }
  const drawingController = drawingControllerRef.current;

  // Stage A (parity pass): drawing hotkeys instance. Created once;
  // the controller above closes over hotkeysRef, this closes over
  // the controller — both read at call time, never at construction.
  if (hotkeysRef.current === null) {
    hotkeysRef.current = createDrawingHotkeys({
      getMode: () => modeRef.current,
      isDialogOpen: () => dialogOpenRef.current,
      hasSelection: () => drawingController.getSelected() !== null,
      getSelectedSavedList: () => drawingController.getSelectedSavedList(),
      pasteSavedList: (savedList, offset) =>
        drawingController.pasteSavedList(savedList, offset),
      toggleHideAll: () => onToggleHideAllRef.current?.(),
      nudgeSelected: (dir) => drawingController.nudgeSelected(dir),
      isDesktop: () =>
        window.matchMedia('(min-width: 768px)').matches,
      isOverlayOpen: () =>
        dialogOpenRef.current ||
        objectListOpenRef.current ||
        pageOverlayOpenRef.current,
      cycleSymbol: (dir) => onCycleSymbolRef.current?.(dir),
      cycleInterval: (dir) => onCycleIntervalRef.current?.(dir),
      redo: () => redo(),
      selectTool: (tool) => onSelectToolRef.current?.(tool),
      disarm: () => onToolDoneRef.current(),
    });
  }

  // ---- context menu (Phase 3 Step 4, Phase 0 §6.2 / §7.1) -----------
  //
  // Owned by the ContextMenuController in lib/chart-context-menu.ts
  // (was inline here since Phase 1 step 4). Chart holds a single
  // instance in a ref; the menu state is mirrored to React state
  // through onStateChange for ChartContextMenu.tsx (pure
  // presentation, untouched) to render. The controller only issues
  // action requests through `actions` — it never operates the chart
  // itself, except for the scroll/zoom enable-disable that brackets
  // the open menu. G-18 holds: right-clicking an overlay never
  // deletes it; `delete` goes through the normal deleteSelected path.
  // chart-settings opens the appearance dialog (outer appearance
  // track); openDialogFor is bound to the 'style' tab here because
  // DialogTab lives in Chart.

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(
    null,
  );
  const contextMenuControllerRef = useRef<ContextMenuController | null>(null);
  if (contextMenuControllerRef.current === null) {
    contextMenuControllerRef.current = createContextMenuController({
      getChart: () => engineRef.current?.getChart() ?? null,
      getContainer: () => containerRef.current,
      getWrapper: () => wrapperRef.current,
      getSelected: () => drawingController.getSelected(),
      getLastKline: () => lastKlineRef.current,
      isDialogOpen: () => dialogOpenRef.current,
      isDragging: () =>
        modeRef.current === 'Moving' || modeRef.current === 'Resizing',
      isOpen: () => modeRef.current === 'ContextMenu',
      onModeEnter: () => enterOverlayMode('ContextMenu', 'contextmenu:open'),
      onModeExit: () => exitOverlayMode('contextmenu:close'),
      onStateChange: setContextMenu,
      actions: {
        armHorizontalAt: (timestamp, price) =>
          drawingController.armOverlay('horizontalStraightLine', [
            { timestamp, value: price },
          ]),
        armVerticalAt: (timestamp, price) =>
          drawingController.armOverlay('verticalStraightLine', [
            { timestamp, value: price },
          ]),
        deleteSelected: () => drawingController.deleteSelected(),
        copySelected: () => drawingController.copySelected(),
        copyMeasure: () => drawingController.copyMeasure(),
        bringToFront: () => drawingController.bringToFront(),
        sendToBack: () => drawingController.sendToBack(),
        toggleLock: (locked) => drawingController.applyEdit({ lock: locked }),
        toggleVisible: (visible) =>
          drawingController.applyEdit({ visible }),
        openDialogFor: (id) => drawingController.openDialogFor(id, 'style'),
        openAppearanceSettings: () =>
          onOpenAppearanceSettingsRef.current?.(),
        resetView: () => {
          engineRef.current?.resetView();
          onResetViewRef.current?.();
        },
      },
    });
  }
  const contextMenuController = contextMenuControllerRef.current;

  /** Close the menu on any pointer press outside it (effect lives
   *  here because it is React state-driven; the listener itself is
   *  owned by the controller). Presses on the chart itself land on
   *  the backdrop first; this covers the toolbar, watchlist and
   *  range bar. */
  useEffect(() => {
    if (contextMenu === null) return;
    return contextMenuController.attachOutsideClose();
  }, [contextMenu, contextMenuController]);

  useImperativeHandle(ref, () => ({
    clearDrawings(scope: 'all' | 'interval' = 'all') {
      const chart = engineRef.current?.getChart() ?? null;
      if (!chart) return;
      // G-11: an in-progress draw is wiped too; its pending push goes back.
      drawingController.cancelPendingArmPush();
      pushHistory();
      suppressSaveRef.current = true;
      // Live overlays are only the current interval's (restore
      // creates in-view ones), so removeOverlay() wipes exactly
      // this interval; the store write below decides the scope.
      chart.removeOverlay();
      suppressSaveRef.current = false;
      // G-19: same guard as persistDrawings — clearing before the
      // first restore completed would write [] over stored drawings.
      if (
        lastRestoredKeyRef.current ===
        `${symbolRef.current}:${intervalRef.current}`
      ) {
        const store = loadDrawingsStore();
        // Stage D: v4 keys are `${source}:${symbol}`.
        const storeKey = drawingsKey(sourceRef.current, symbolRef.current);
        if (scope === 'all') {
          store[storeKey] = [];
        } else {
          const cur = store[storeKey] ?? [];
          store[storeKey] = cur.filter(
            (o) => !isInView(o, intervalRef.current),
          );
        }
        saveDrawingsStore(store);
      }
      // Stage C: the cleared overlays' shadows go with them, and
      // the multi-selection does not survive a clear.
      globalState.clear();
      multiSelect.clear();
      drawingController.deselect();
      drawingController.refreshObjectList();
      // removeOverlay() above wiped an in-progress draw too, if any.
      if (modeRef.current === 'Drawing') {
        transitionMode('Idle', 'clear-drawings');
      }
    },
    getClearCounts() {
      const chart = engineRef.current?.getChart() ?? null;
      const all = readMergedList(
        symbolRef.current,
        intervalRef.current,
      ).length;
      const interval = chart
        ? chart
            .getOverlays()
            .filter(
              (o) => o.name !== MEASURE_NAME && !o.id.endsWith(':text'),
            ).length
        : 0;
      return { all, interval };
    },
    undo() {
      undo();
    },
    redo() {
      redo();
    },
    setRange(range: RangeId) {
      engineRef.current?.applyRange(range);
    },
    resetView() {
      engineRef.current?.resetView();
      // Same callback as the context-menu reset path above: any
      // resetView caller (context menu, mobile bar, future callers)
      // must sync the RangeBar highlight, which lives in the page.
      onResetViewRef.current?.();
    },
    openObjectList() {
      drawingController.refreshObjectList();
      setObjectListOpen(true);
    },
    startReplayPicking() {
      beginReplayPicking();
    },
    cancelReplayPicking() {
      setReplayPicking(false);
    },
    confirmReplayPick() {
      startReplayAtPick();
    },
    playReplay() {
      engineRef.current?.playReplay();
    },
    pauseReplay() {
      engineRef.current?.pauseReplay();
    },
    stepReplay() {
      engineRef.current?.stepReplay();
    },
    stepBackReplay() {
      engineRef.current?.stepBackReplay();
    },
    setReplaySpeed(ms: number) {
      engineRef.current?.setReplaySpeed(ms);
    },
    stopReplay() {
      engineRef.current?.stopReplay();
    },
    reloadDrawings() {
      // Unsafe while the user is mid-gesture or replay owns overlays
      // (see the interface comment): skip, don't clobber.
      if (modeRef.current !== 'Idle') return false;
      if (activeToolRef.current !== null) return false;
      if (replay.active || replayPicking) return false;
      if (engineRef.current?.isReplayPlaying()) return false;
      drawingController.restoreDrawings();
      return true;
    },
  }));

  // ---- chart engine (Phase 3 Step 8) ------------------------------
  //
  // Owns the klinecharts instance, data loading, the live socket,
  // indicators, chart type and range fitting in lib/chart-engine.ts
  // (origin: inline in this file, verbatim). Chart holds a single
  // instance in a ref; the effects below forward prop changes to it
  // (symbol/interval, chart type, indicators), and the appearance
  // effect still applies appearance through engine.getChart().
  // The engine is created once, on mount; dispose runs on unmount.

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let containerIntersecting = true;
    const updateVisibility = () => {
      const visible = !document.hidden && containerIntersecting;
      chartVisibleRef.current = visible;
      engineRef.current?.setChartVisible(visible);
    };
    const observer = new IntersectionObserver(([entry]) => {
      containerIntersecting = entry.isIntersecting;
      updateVisibility();
    });
    observer.observe(container);
    document.addEventListener('visibilitychange', updateVisibility);
    updateVisibility();

    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const engine = createChartEngine(container, {
      getSymbol: () => symbolRef.current,
      getInterval: () => intervalRef.current,
      getSource: () => sourceRef.current,
      getChartVisible: () => chartVisibleRef.current,
      getChartType: () => chartTypeRef.current,
      getIndicators: () => indicatorsRef.current,
      getInteractionMode: () => modeRef.current,
      initialAppearance: appearance,
      initialTheme: theme,
      crosshair,
      onLastTick: (atMs) => legendLiveStore.setLastTickAt(atMs),
      onConnectionStatus: (status) => onConnectionStatusRef.current?.(status),
      onOkxTransport: (t) => onOkxTransportRef.current?.(t),
      onLoadError: setLoadError,
      onLastKline: (kline) => {
        lastKlineRef.current = kline;
        legendLiveStore.setLastKline(kline);
      },
      onReplayState: (s) => {
        setReplay(s);
        onReplayStateChangeRef.current?.(s);
      },
      onInitLoad: () => drawingController.restoreDrawings(),
      onSymbolIntervalChange: (prev) => {
        // A symbol/interval switch ends picking: the pick line's bar
        // belongs to the old view. The sync effect below removes the
        // line when the flag clears.
        setReplayPicking(false);
        // Save the old chart's drawings before wiping them — under
        // the OLD source (prev.source): sourceRef already holds the
        // new source by the time this fires.
        persistDrawings(prev.symbol, prev.interval, prev.source);
        // History is per view — a snapshot from another symbol/interval
        // must not be applied here.
        historyManager.clear();
        drawingController.deselect();
        // An unfinished drawing cannot survive the switch: cancel it.
        drawingController.clearDrawingId();
        if (modeRef.current === 'Drawing') {
          transitionMode('Idle', 'symbol-change');
        }
        if (activeToolRef.current) onToolDoneRef.current();
      },
      onIndicatorTick: () => setIndicatorTick((t) => t + 1),
      suppressSaveRef,
    });
    engineRef.current = engine;
    engine.setChartVisible(chartVisibleRef.current);
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- replay start picking -------------------------------------------
  // While picking, the next chart click chooses the replay start bar.
  // Deviation from the pasted patch (see impl-report.md): the patch
  // read `crosshair.getHover().kline` on 'click' — that API exists,
  // but the hover is published through a rAF throttle so it can lag
  // the cursor by a frame, and a 'click' handler alone cannot stop
  // the earlier pointerdown from reaching the drawing controller (a
  // ---- replay picking line (TV-style, 2026-12-05) --------------------
  //
  // The pick line overlay follows Chart state, and ONLY Chart state:
  // picking && a pick bar → engine.setPickLine(ts); otherwise
  // setPickLine(null). This single effect is the only place that
  // creates / removes the pick line, so the overlay always matches
  // Chart regardless of how picking ends (confirm, cancel, Esc,
  // symbol/interval change). The engine's resetReplayState also
  // removes the line, so it never survives into playback.
  useEffect(() => {
    if (replayPicking && replayPickTs !== null) {
      engineRef.current?.setPickLine(replayPickTs);
    } else {
      engineRef.current?.setPickLine(null);
    }
  }, [replayPicking, replayPickTs]);

  // Tell the engine picking is active so its chart-pan tracker
  // stands down: a drag during picking moves the pick line, not the
  // chart (the engine's window-level pan handler fires before
  // Chart's container-level stopPropagation, so the flag — not the
  // event — is what stops the pan).
  useEffect(() => {
    engineRef.current?.setReplayPickingActive(replayPicking);
  }, [replayPicking]);

  // TV-style picking (2026-12-05 replay-pick-drag): a blue vertical
  // line with a handle (the `replayPickLine` overlay, owned by the
  // sync effect above) shows the candidate start bar over the FULL
  // chart. The user DRAGS the line (pointerdown near it, then
  // pointermove) or TAPS/CLICKS a bar to move the line there; nothing
  // commits until the 開始重播 button (confirmReplayPick) is pressed.
  // 取消 / Esc exits with no replay.
  //
  // Why the press is swallowed in the capture phase: a picking click
  // with a draw tool armed would place a point; in Eraser mode it
  // would delete a line. Instead the press itself is swallowed, and
  // the bar is resolved synchronously from the coordinates via
  // convertFromPixel (same pattern as the paste-to-cursor anchor) +
  // getDataList. No preventDefault: canceling pointerdown would
  // suppress the compatibility click event this handler relies on.
  // The ReplayBar is a sibling of the container, never inside it,
  // so its buttons never reach these listeners.
  //
  // Touch taps need a pointerup path as well (2026-12-05 mobile
  // replay probe): klinecharts handles the touch itself and no
  // compatibility click reaches the container (measured B10,
  // clicksDelta 0; the tap moves the crosshair but the click
  // listener never fires), so a finger tap could never pick a
  // start point. pointerup fires for touch regardless of the
  // suppressed compatibility click, so a tap (pointer travels
  // < 10px in < 600ms, single pointer) moves the line here; the
  // click listener stays as the fallback (mouse, and any pointerup
  // the window misses), guarded by replayPickResolvedRef so one
  // tap cannot move the line twice. A drag (pan) exceeds the 10px
  // budget and does not move the line on pointerup — but a drag
  // that STARTED on the line is a line drag (see below), not a pan.
  //
  // Line drag: pointerdown within the line's grab zone (24px touch
  // / 12px mouse, measured from the line's pixel x via
  // engine.getPickLineX) arms a drag; pointermove on the window
  // then moves the line to the bar under the pointer (snapped via
  // convertFromPixel → dataIndex). pointerup ends the drag without
  // committing. A pointerdown AWAY from the line arms no drag; a
  // tap there moves the line to the tapped bar on pointerup. A
  // second pointerdown cancels any in-progress line drag
  // (multi-touch). pointercancel ends a drag. Panning stays
  // disabled while picking (the pointerdown is swallowed), so the
  // line is positioned by drag / tap only.
  //
  // The pointerdown swallow alone does NOT stop a mouse drag from
  // panning the chart: a mouse press also fires a `mousedown`, a
  // separate event the pointerdown stopPropagation does not cover,
  // and klinecharts starts its pan on mousedown (measured in the
  // 2026-12-05 probe: the chart panned 771 -> 15 during a mouse
  // drag, the pointer ended over empty space past the last bar, and
  // the line never moved). So `mousedown` is swallowed in the
  // capture phase too. Touch has no mousedown, which is why the
  // touch drag worked with pointerdown alone.
  //
  // replayPickResolvedRef is reset on EVERY pointerdown (not just
  // when the effect starts): picking persists across taps now, so a
  // slow tap after a fast one must still reach the click fallback.
  useEffect(() => {
    if (!replayPicking) return;
    const el = containerRef.current;
    if (!el) return;
    replayPickResolvedRef.current = false;
    let downX = 0;
    let downY = 0;
    let downT = 0;
    let downId: number | null = null;
    let multiTouch = false;
    let lineDrag = false;
    /** Move the pick line to the bar under (clientX, clientY). */
    const movePickLine = (clientX: number, clientY: number) => {
      const chart = engineRef.current?.getChart();
      if (!chart) return;
      const rect = el.getBoundingClientRect();
      const last = crosshairRef.current?.getLastPoint() ?? null;
      const raw = chart.convertFromPixel(
        [{ x: clientX - rect.left, y: clientY - rect.top }],
        last?.paneId ? { paneId: last.paneId } : undefined,
      );
      const p = Array.isArray(raw) ? raw[0] : raw;
      const idx = p?.dataIndex;
      const list = chart.getDataList();
      if (idx === undefined || idx < 0 || idx >= list.length) return;
      const ts = list[idx].timestamp;
      replayPickTsRef.current = ts;
      setReplayPickTs(ts);
    };
    /** Is clientX within the pick line's grab zone? The handle is
     *  an r=8 circle (2026-12-05 replay-bar-image-style, shrunk
     *  from r=18), so the zone covers it plus a margin: touch
     *  30px, mouse 20px. No line → false. The zone is measured
     *  from the LINE's x, not the circle's radius, so shrinking
     *  the visual handle did not shrink the grab area. */
    const nearPickLine = (clientX: number, pointerType: string) => {
      const lineX = engineRef.current?.getPickLineX();
      if (lineX === null || lineX === undefined) return false;
      const rect = el.getBoundingClientRect();
      const threshold = pointerType === 'touch' ? 30 : 20;
      return Math.abs(clientX - rect.left - lineX) <= threshold;
    };
    const onPointerDown = (e: PointerEvent) => {
      replayPickResolvedRef.current = false;
      if (downId !== null) {
        multiTouch = true;
        lineDrag = false;
        return;
      }
      downId = e.pointerId;
      downX = e.clientX;
      downY = e.clientY;
      downT = performance.now();
      lineDrag = nearPickLine(e.clientX, e.pointerType);
      e.stopPropagation();
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!lineDrag || downId === null || e.pointerId !== downId) return;
      movePickLine(e.clientX, e.clientY);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (downId === null || e.pointerId !== downId) return;
      const dx = e.clientX - downX;
      const dy = e.clientY - downY;
      const dt = performance.now() - downT;
      const wasMulti = multiTouch;
      const wasDrag = lineDrag;
      downId = null;
      multiTouch = false;
      lineDrag = false;
      if (wasDrag) return; // drag ended — the line is already placed.
      if (wasMulti || dx * dx + dy * dy > 100 || dt > 600) return;
      replayPickResolvedRef.current = true;
      movePickLine(e.clientX, e.clientY);
    };
    const onPointerCancel = (e: PointerEvent) => {
      if (downId === null || e.pointerId !== downId) return;
      downId = null;
      multiTouch = false;
      lineDrag = false;
    };
    // Swallow mousedown too (see the comment above): without it a
    // mouse drag pans the chart even though pointerdown is stopped.
    const onMouseDown = (e: MouseEvent) => {
      e.stopPropagation();
    };
    const onClick = (e: MouseEvent) => {
      if (replayPickResolvedRef.current) return;
      e.stopPropagation();
      movePickLine(e.clientX, e.clientY);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReplayPicking(false);
    };
    el.addEventListener('pointerdown', onPointerDown, true);
    el.addEventListener('mousedown', onMouseDown, true);
    el.addEventListener('click', onClick, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('pointerdown', onPointerDown, true);
      el.removeEventListener('mousedown', onMouseDown, true);
      el.removeEventListener('click', onClick, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [replayPicking]);

  // ---- replay cursor scrub (TV-style, 2026-12-06) ------------------
  //
  // During an ACTIVE replay the blue cursor line (replayCursor overlay,
  // anchored at the start bar) is draggable horizontally: dragging it
  // re-anchors the replay — the line follows the pointer during the
  // drag (engine.previewReplayScrub) and on release the session
  // re-anchors at the dragged bar (engine.commitReplayScrub) and
  // resumes playback iff it was playing (the ▶ auto-advance is
  // untouched: after the commit the timer keeps stepping from the
  // new start). Fix2 (2026-12-06): the commit is IN PLACE for
  // backward drags (the getBars scrub fast-path truncates the
  // chart's data and grows the offset, so the dragged bar's pixel x
  // never moves — the old full-restart re-centred it mid-chart and
  // the line "snapped back", live 2026-12-06 15:17); forward drags
  // still reload, anchored on the release x passed to the commit.
  // Ryan 2026-12-06 14:08: the line "卡住了只能上下移動不能左右" —
  // there was no scrub handler at all: a drag panned the chart
  // (probe: offset 460 -> 610 on a 150px left drag) while the ✂ only
  // followed the crosshair price vertically.
  //
  // Mirror of the picking effect above (same grab zone, same
  // pointerdown / window-pointermove / pointerup shape, same
  // mousedown swallow for the library pan), with three differences:
  // (1) it only arms when the press is ON the line — a press elsewhere
  // still pans the chart, so pointerdown / mousedown are swallowed
  // only on the line; (2) a draw tool / menu / edit owns the press,
  // not a scrub (same guard as the engine pan tracker); (3) a tap
  // (no drag) does nothing — the line stays, unlike picking where a
  // tap moves the line to the tapped bar.
  //
  // The scrub target resolves like movePickLine (convertFromPixel →
  // dataIndex → bar ts), except a drag past the frontier extrapolates
  // by the interval and clamps to the newest live bar
  // (engine.getLiveLatestTs): the replay cannot start past live.
  // A pure vertical drag resolves the same bar, so the line's time
  // never changes (the ✂ still follows the crosshair vertically —
  // that is the existing scissors behaviour, not the scrub).
  useEffect(() => {
    if (!replay.active || replayPicking) return;
    const el = containerRef.current;
    if (!el) return;
    let downId: number | null = null;
    let multiTouch = false;
    let scrubDrag = false;
    let scrubTs: number | null = null;
    let wasPlaying = false;
    /** Bar timestamp under (clientX, clientY), or null. */
    const resolveScrubTs = (clientX: number, clientY: number) => {
      const chart = engineRef.current?.getChart();
      if (!chart) return null;
      const rect = el.getBoundingClientRect();
      const last = crosshairRef.current?.getLastPoint() ?? null;
      const raw = chart.convertFromPixel(
        [{ x: clientX - rect.left, y: clientY - rect.top }],
        last?.paneId ? { paneId: last.paneId } : undefined,
      );
      const p = Array.isArray(raw) ? raw[0] : raw;
      const idxRaw = p?.dataIndex;
      const list = chart.getDataList();
      if (idxRaw === undefined || list.length === 0) return null;
      const idx = Math.floor(idxRaw);
      if (idx < 0) return list[0].timestamp;
      if (idx < list.length) return list[idx].timestamp;
      // Past the frontier: extrapolate by the interval, clamped to
      // the newest live bar.
      const intervalMs = INTERVAL_MS[intervalRef.current] ?? 0;
      const lastIdx = list.length - 1;
      const lastTs = list[lastIdx].timestamp;
      if (intervalMs <= 0) return lastTs;
      let ts = lastTs + (idx - lastIdx) * intervalMs;
      const liveLatest = engineRef.current?.getLiveLatestTs() ?? null;
      if (liveLatest !== null) ts = Math.min(ts, liveLatest);
      return ts;
    };
    /** Is clientX within the cursor line's grab zone? Same zone as
     *  the pick line (touch 30px / mouse 20px from the line's x). */
    const nearCursorLine = (clientX: number, pointerType: string) => {
      const lineX = engineRef.current?.getReplayCursorX();
      if (lineX === null || lineX === undefined) return false;
      const rect = el.getBoundingClientRect();
      const threshold = pointerType === 'touch' ? 30 : 20;
      return Math.abs(clientX - rect.left - lineX) <= threshold;
    };
    const modeOwnsPress = () => {
      const m = modeRef.current;
      return m === 'Drawing' || m === 'ContextMenu' || m === 'Editing';
    };
    /** Library-level scroll lock (fix3, 2026-12-06): while a scrub drag
     *  is active the chart MUST NOT pan. The mousedown/pointerdown
     *  swallow below is event-order dependent — the library's
     *  mousedown listener sits on the same element as Chart's, so if
     *  it runs first the library starts its pan (attaches its root
     *  mousemove) before the swallow can stop it, and the drag both
     *  pans the chart AND scrubs: the pan shifts the data under the
     *  pointer, so the resolved ts is wrong (live 2026-12-06 16:02:
     *  a 150px LEFT drag resolved to a LATER bar 00:45, re-anchored
     *  the session forward via startReplay, header stayed on the old
     *  bar and step-back went disabled). Locally the swallow wins
     *  (pointerdown precedes mousedown, target is the canvas), so
     *  15+ local drag variants never reproduced it. setScrollEnabled
     *  is order-proof: StoreImp.scroll() returns immediately while
     *  it is false, so no pan can happen during a scrub drag
     *  regardless of which listener ran first. Scoped to the drag
     *  only — re-enabled on release / cancel / effect cleanup. */
    const setScroll = (on: boolean) => {
      try {
        engineRef.current?.getChart()?.setScrollEnabled(on);
      } catch {
        /* chart disposed mid-drag: nothing to restore */
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (downId !== null) {
        multiTouch = true;
        scrubDrag = false;
        return;
      }
      if (modeOwnsPress()) return;
      if (!nearCursorLine(e.clientX, e.pointerType)) return;
      downId = e.pointerId;
      scrubDrag = true;
      scrubTs = null;
      wasPlaying = engineRef.current?.isReplayPlaying() ?? false;
      if (wasPlaying) engineRef.current?.pauseReplay();
      engineRef.current?.setReplayScrubActive(true);
      setScroll(false);
      e.stopPropagation();
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!scrubDrag || downId === null || e.pointerId !== downId) return;
      const ts = resolveScrubTs(e.clientX, e.clientY);
      if (ts === null) return;
      scrubTs = ts;
      engineRef.current?.previewReplayScrub(ts);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (downId === null || e.pointerId !== downId) return;
      const wasMulti = multiTouch;
      const wasDrag = scrubDrag;
      const target = scrubTs;
      const resume = wasPlaying;
      downId = null;
      multiTouch = false;
      scrubDrag = false;
      scrubTs = null;
      engineRef.current?.setReplayScrubActive(false);
      setScroll(true);
      if (!wasDrag) return; // tap near the line: no scrub.
      if (wasMulti || target === null) {
        engineRef.current?.cancelReplayScrubPreview();
        if (resume) engineRef.current?.playReplay();
        return;
      }
      // The release pixel x is the anchor for a forward scrub (the
      // bar is past the frontier, so the commit needs the init load
      // — the load lands the new start bar on this x instead of
      // mid-chart). Backward commits ignore it: the in-place
      // fast-path holds the bar's x by growing the offset.
      const rect = el.getBoundingClientRect();
      engineRef.current?.commitReplayScrub(
        target,
        resume,
        e.clientX - rect.left,
      );
    };
    const onPointerCancel = (e: PointerEvent) => {
      if (downId === null || e.pointerId !== downId) return;
      const resume = wasPlaying;
      downId = null;
      multiTouch = false;
      scrubDrag = false;
      scrubTs = null;
      engineRef.current?.setReplayScrubActive(false);
      setScroll(true);
      engineRef.current?.cancelReplayScrubPreview();
      if (resume) engineRef.current?.playReplay();
    };
    // Swallow mousedown too (same reason as picking): without it the
    // library starts its pan on mousedown even though pointerdown is
    // stopped. Only when this press is a scrub (or would be one) —
    // a press elsewhere must still pan. The scroll lock above is the
    // order-proof guard; this stopPropagation is kept as well, and
    // the lock is (re-)applied here in case pointerdown was missed.
    const onMouseDown = (e: MouseEvent) => {
      if (scrubDrag) {
        setScroll(false);
        e.stopPropagation();
        return;
      }
      if (modeOwnsPress()) return;
      if (nearCursorLine(e.clientX, 'mouse')) {
        setScroll(false);
        e.stopPropagation();
      }
    };
    el.addEventListener('pointerdown', onPointerDown, true);
    el.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    return () => {
      el.removeEventListener('pointerdown', onPointerDown, true);
      el.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      engineRef.current?.setReplayScrubActive(false);
      setScroll(true);
    };
  }, [replay.active, replayPicking, modeRef]);

  // ---- symbol / interval switch ----------------------------------------

  // Tracks the last applied symbol/interval. The first run is skipped:
  // the init effect above already called setSymbol + setPeriod once, and
  // calling them again would trigger a second, wasteful init load.
  // (The engine owns the tracker and the switch itself; see
  // lib/chart-engine.ts setSymbolInterval.)

  useEffect(() => {
    engineRef.current?.setSymbolInterval();
  }, [symbol, interval, source]);

  // ---- drawing tool arming ---------------------------------------------

  useEffect(() => {
    // A tool change owns the crosshair from here on (persistent
    // on arm, hidden on disarm): a pending long-press must not
    // fire behind it.
    cancelTouchLongPress();
    const chart = engineRef.current?.getChart() ?? null;
    if (!chart) return;
    if (!activeTool) {
      // Disarming (or Esc) removes any unfinished overlay instead of
      // leaving it on the chart.
      // Discard any unfinished overlay (and its G-11 pre-draw push).
      drawingController.cancelDrawing();
      // TV tap-to-place (mobile): the persistent crosshair and
      // hint bar go away with the tool — unless this disarm is a
      // P1(a) press-drag (p1aKeepCrosshairRef): the crosshair stays
      // visible, frozen at the press point for the drag (P2).
      // Consume the flag so a later plain disarm hides it again.
      // The hint bar still clears (no more tap-to-draw).
      if (p1aKeepCrosshairRef.current) {
        p1aKeepCrosshairRef.current = false;
      } else {
        touchCrosshairRef.current?.hide();
      }
      setTapDrawHint(null);
      // A draw that ends by disarming (Esc cancel, tool switch)
      // returns to whatever the selection says.
      if (modeRef.current === 'Drawing') {
        transitionMode(
          drawingController.getSelected() ? 'Selected' : 'Idle',
          'disarm',
          { fromDrawEnd: true },
        );
      }
      return;
    }
    drawingController.armOverlay(activeTool);
    // TV tap-to-place (mobile): show the persistent crosshair as
    // soon as the tool is armed — at the last touch point, else
    // chart centre — so the user can aim before the first tap,
    // and show the step hint. Desktop is untouched (the built-in
    // hover crosshair already follows the mouse there).
    if (isCoarsePointerDevice()) {
      showPersistentTouchCrosshair();
      refreshTapHint();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTool]);

  // ---- keyboard shortcuts -----------------------------------------------

  useEffect(() => {
    const isEditableTarget = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null;
      if (!el) return false;
      if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable) {
        return true;
      }
      if (el.tagName === 'INPUT') {
        // Checkbox/radio toggles hold focus after a label click but
        // take no text input: shortcuts (Delete, Ctrl+Z) must still
        // work while one is focused.
        const type = (el as HTMLInputElement).type;
        return type !== 'checkbox' && type !== 'radio';
      }
      return false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // While the settings dialog is open, its own key handling owns
      // Escape/Delete/Backspace/Ctrl+Z (the dialog root stops
      // propagation); never let a chart shortcut fire behind it.
      if (dialogOpenRef.current) return;
      // While the context menu is open it owns the interaction: only
      // Escape closes it; every other chart shortcut stays paused
      // until the menu is gone (Phase 0 §7.1: all chart interaction
      // pauses while ContextMenu is open).
      if (modeRef.current === 'ContextMenu') {
        if (e.key === 'Escape') {
          e.preventDefault();
          contextMenuController.close();
        }
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // Position v2 (rule 4): Esc mid-drag restores the mousedown
        // snapshot; the following mouseup skips history/followers.
        if (drawingController.cancelPositionDrag()) return;
        // Rectangle (rule 4): Esc mid-drag restores the mousedown
        // snapshot; the following mouseup skips the release
        // compensation / Shift constrain.
        if (drawingController.cancelRectangleDrag()) return;
        // Horizontal ray (rule 4): Esc mid-drag restores the
        // mousedown snapshot; the following mouseup skips the
        // release snap / compensation.
        if (drawingController.cancelRayDrag()) return;
        const drawingId = drawingController.getDrawingId();
        if (drawingId) {
          // A path/pen with at least 2 points finishes on Esc
          // (TradingView behaviour); anything else — including a
          // path/pen with fewer than 2 points — is cancelled.
          if (drawingController.finishDrawing(drawingId)) return;
          drawingController.cancelDrawing();
          onToolDoneRef.current();
          return;
        }
        // Area 1: clear ALL live measures at once (multi-measure).
        const measures =
          engineRef.current?.getChart()?.getOverlays({
            name: MEASURE_NAME,
          }) ?? [];
        if (measures.length > 0) {
          for (const m of measures) {
            engineRef.current?.getChart()?.removeOverlay({ id: m.id });
          }
          return;
        }
        if (drawingController.getSelected()) {
          drawingController.deselect();
          return;
        }
        // Stage D: an armed zoom tool disarms on Esc (same layer as
        // an armed drawing tool below; the two are mutually
        // exclusive by construction).
        if (zoomArmedRef.current) {
          onZoomDoneRef.current?.();
          return;
        }
        if (activeToolRef.current) onToolDoneRef.current();
        return;
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        drawingController.getSelected()
      ) {
        e.preventDefault();
        // Stage C: Delete with a multi-selection removes the whole
        // batch in one history step.
        if (multiSelect.size() > 1) {
          drawingController.batchDeleteMulti(multiSelect.getIds());
        } else {
          drawingController.deleteSelected();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    // Ctrl/Cmd temporarily inverts the magnet mode while drawing.
    const onModifier = (e: KeyboardEvent) => {
      const held = e.ctrlKey || e.metaKey;
      if (held === modifierRef.current) return;
      modifierRef.current = held;
      const id = drawingController.getDrawingId();
      if (id) {
        engineRef.current?.getChart()?.overrideOverlay({ id, mode: drawingController.currentOverlayMode() });
      }
    };
    const onBlur = () => {
      // Position v2 (rule 4): a lost window focus mid-drag restores
      // the mousedown snapshot.
      drawingController.cancelPositionDrag();
      // Rectangle (rule 4): a lost window focus mid-drag restores
      // the mousedown snapshot.
      drawingController.cancelRectangleDrag();
      // Horizontal ray (rule 4): a lost window focus mid-drag
      // restores the mousedown snapshot.
      drawingController.cancelRayDrag();
      if (!modifierRef.current) return;
      modifierRef.current = false;
      const id = drawingController.getDrawingId();
      if (id) {
        engineRef.current?.getChart()?.overrideOverlay({ id, mode: drawingController.currentOverlayMode() });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keydown', onModifier);
    window.addEventListener('keyup', onModifier);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keydown', onModifier);
      window.removeEventListener('keyup', onModifier);
      window.removeEventListener('blur', onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Stage A (parity pass): drawing hotkeys (Ctrl+Y/C/V, Alt+tool
  // hotkeys, Shift tracking). Separate listener from the keyboard
  // handler above: the two handle disjoint key sets, so they never
  // double-fire. Attached once; the instance is stable (ref).
  useEffect(() => {
    const hotkeys = hotkeysRef.current;
    if (!hotkeys) return;
    return hotkeys.attach();
  }, []);

  // ---- chart type -------------------------------------------------------

  useEffect(() => {
    engineRef.current?.setChartType();
  }, [chartType]);

  // ---- appearance -----------------------------------------------------
  // setStyles is a recursive deep merge (klinecharts bundle merge()),
  // so this never clobbers the candle type or the tooltip showRule
  // set above. The background colour is not a Styles field — it lives
  // on the container div (see the render below). The y-axis scale
  // type is not a Styles field either — it is the axis `name`, so it
  // goes through overrideYAxis (lib/chart-engine applyPriceAxisType);
  // same-name calls are a no-op merge, so this is safe on every
  // appearance change.
  useEffect(() => {
    const chart = engineRef.current?.getChart() ?? null;
    if (!chart) return;
    // Theme first: overlay figure colours (position entry line,
    // text-annotation default) read the module-level theme flag at
    // render time, and the setStyles below triggers that render.
    setOverlayTheme(theme);
    chart.setStyles({
      ...buildAppearanceStyles(appearance),
      ...buildThemeChartStyles(theme),
    });
    // 2026-12-13 (Ryan: crosshair still pops out): on
    // coarse-pointer devices the library's built-in crosshair
    // must stay off — it pops out on every no-tool press/hold
    // (the touch overlay only hides it while the overlay itself
    // is visible, and with the long-press crosshair disabled
    // the overlay never shows without a tool). The touch
    // overlay is the only crosshair there (tool aiming).
    // Desktop hover crosshair is untouched.
    if (isCoarsePointerDevice()) {
      chart.setStyles({ crosshair: { show: false } });
    }
    applyPriceAxisType(chart, appearance.yAxisType);
  }, [appearance, theme]);

  // Stage B (parity pass): effective cursor mode. An armed tool
  // always shows the crosshair (as before); otherwise the stored
  // cursor mode applies. Stage D: an armed zoom tool counts as an
  // armed tool here. The wrapper's data-cursor-mode drives the
  // `!important` pointer rules in globals.css (the library sets an
  // inline cursor on its own container on every mousemove, so a
  // plain style.cursor on our container never wins).
  const effectiveCursorMode: CursorMode =
    activeTool !== null || zoomArmed ? 'cross' : cursorMode;

  // 2026-12-08 (Ryan: crosshair should always show): the Stage B
  // effect that used to hide the crosshair lines unless the
  // effective cursor mode was 'cross' is deleted. The appearance
  // effect above already writes crosshair.show: true, and this was
  // the only place that ever wrote false — so the lines (plus the
  // axis price/time labels) are now always drawn, in every cursor
  // mode (Cross/Dot/Arrow/Eraser) and with or without an armed
  // tool. Deliberate deviation from strict TV cursor groups:
  // effectiveCursorMode still drives the pointer shape
  // (data-cursor-mode), the eraser click-delete and the resize
  // guards below; only the line visibility is decoupled.

  // Stage C (parity pass): apply the global hide/lock flags whenever
  // they change (toggle, hydration, symbol/interval restore). The
  // module owns the per-overlay shadow; the live values are only
  // the effective ones, and persistence corrects from the shadow.
  // Runs on mount too, but with both flags off the shadow is empty
  // and apply() is a no-op. The controller re-imposes the flags
  // after restores / draw ends / undo rebuilds; this effect covers
  // the toggle itself.
  useEffect(() => {
    const chart = engineRef.current?.getChart() ?? null;
    if (!chart) return;
    const ids = globalState.apply(chart, globalDrawing);
    for (const id of ids) drawingController.syncTextAnnotation(id);
    const cur = drawingController.getSelected();
    if (cur) drawingController.refreshSelected(cur.id);
    drawingController.refreshObjectList();
    // drawingController / globalState are Chart-owned singletons
    // (lazy ref init, never reassigned), listed only for the
    // exhaustive-deps rule.
  }, [globalDrawing, drawingController, globalState]);

  // ---- indicators -------------------------------------------------------

  /** Bumps after the indicators effect (re)creates indicators, so the
   *  legend re-renders with the new calc results (see indicatorTick
   *  on ChartLegend). The effect itself depends on [indicators] only,
   *  so this bump cannot loop. */
  const [indicatorTick, setIndicatorTick] = useState(0);
  useEffect(() => {
    engineRef.current?.setIndicators();
  }, [indicators]);

  // Clicking empty chart space dismisses a finished measure overlay.
  // No timer is needed any more (Phase 1 step 3 removes the B10
  // setTimeout(0) + 100ms last-click guard): the library's
  // onSelected/onDeselected run synchronously inside the canvas click
  // handler — before this React onClick bubbles — so by the time this
  // runs, mode already reflects the click. Only a click on empty
  // space while Idle dismisses the measure: an overlay click leaves
  // mode Selected, and a click that places a draw point leaves mode
  // Drawing — both must keep the measure (the old 100ms guard's real
  // job was exactly this: the draw's own clicks fired the overlay's
  // onClick, which is what kept the measure alive while drawing).
  // One exception, handled by a same-event marker rather than a
  // timestamp: the click that completes a measure draw
  // (measureJustDrawnRef) must not dismiss the measure it just
  // created — at that moment mode is already Idle.
  /** Right-click cancels an armed drawing tool instead of opening
   *  the menu (Ryan 2026-12-08: after selecting a tool, right-click
   *  deselects it). No menu pops up: the quick cancel gesture must
   *  not be interrupted by it. With no tool armed (and no draw in
   *  progress) the menu opens exactly as before.
   *
   *  Mid-draw right-click cancels the whole draw (the unfinished
   *  overlay is discarded) AND disarms the tool — one gesture back
   *  to a clean state. Deliberately NOT Esc's finishDrawing for
   *  path/pen: right-click is a cancel gesture, finishing would
   *  create an object instead of cancelling.
   *
   *  Touch long-press keeps the menu (mobile is out of scope): a
   *  touch press is still down when its contextmenu fires, so
   *  touchTapStartRef is non-null exactly then; a mouse right-click
   *  never sets it. */
  const handleContainerContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (touchTapStartRef.current === null) {
      if (
        activeToolRef.current !== null ||
        drawingController.getDrawingId() !== null
      ) {
        e.preventDefault();
        drawingController.cancelDrawing();
        onToolDoneRef.current();
        return;
      }
    }
    contextMenuController.handleContainerContextMenu(e);
  };

  const handleContainerClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    // Stage D: the click that ends a zoom drag must not select /
    // deselect anything. The window click capture normally swallows
    // it first; this is the fallback for the same event. Consumed
    // here so a stale flag never eats a later legitimate click.
    if (zoomDragJustEndedRef.current) {
      zoomDragJustEndedRef.current = false;
      mouseClickStartRef.current = null;
      return;
    }
    if (measureJustDrawnRef.current) {
      measureJustDrawnRef.current = false;
      mouseClickStartRef.current = null;
      return;
    }
    // Stage B: the click that completed a draw must not delete the
    // line it just created (in Eraser mode the completing click
    // lands on the new line's endpoint with the tool already
    // disarmed, so the eraser branch below would remove it at
    // once) — nor select / dismiss anything else. Consumed here;
    // a genuinely later press clears it in onContainerPointerDown.
    if (drawJustEndedRef.current) {
      drawJustEndedRef.current = false;
      mouseClickStartRef.current = null;
      return;
    }
    // Stage B (parity pass): Eraser. A short press on a drawing
    // deletes it (deleteListOverlay: one history step, deselects
    // when it was the selection); a press on empty space does
    // nothing — no select, no deselect, no measure dismiss. The
    // press already ran through the library's press-start (mode
    // Moving) and move-end (mode Selected) before this click, so
    // the delete lands with the mode back at Selected and the
    // deselect inside deleteListOverlay returns it to Idle. A
    // press-drag in eraser mode still moves the drawing (the
    // library moves it physically, as in normal mode) — only the
    // click deletes, as in TradingView.
    if (cursorModeRef.current === 'eraser') {
      const press = mouseClickStartRef.current;
      mouseClickStartRef.current = null;
      // Clicks on the container's own buttons (appearance gear,
      // object-list toggle) bubble here too and must never delete
      // a line passing underneath them (same guard as the P3
      // fallback below).
      const target = e.target as HTMLElement | null;
      if (
        press &&
        !activeToolRef.current &&
        !drawingController.getDrawingId() &&
        !(target && target.closest('button')) &&
        Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10 &&
        Date.now() - press.time < 500
      ) {
        const near = nearestOverlayAt(e.clientX, e.clientY, 10);
        if (near) drawingController.deleteListOverlay(near.id);
      }
      return;
    }
    // P3: mouse click-to-select fallback. The library's click
    // handling already ran synchronously before this React onClick
    // (its ±2px hit test wins when it lands). If this click was a
    // short press without drag and no tool is armed, select the
    // nearest overlay within 6px — the desktop-mouse equivalent
    // of the touch fallback (which uses 24px). The selection is by
    // nearest overlay, not by current mode: the library may have
    // selected on this click (then near is that overlay and the
    // refresh is a no-op), or an earlier fallback selection may
    // stand (then a click near a different overlay switches to
    // it). A blank click clears a fallback selection the library
    // never hears about — its stored click info is null after a
    // fallback select, so a later blank click produces no
    // onDeselected and only this fallback can clear it (same as
    // the touch fallback). Clicks on the container's own buttons
    // (appearance gear, object-list toggle) are excluded: they
    // bubble here too, and must never select a line passing
    // underneath them.
    const press = mouseClickStartRef.current;
    mouseClickStartRef.current = null;
    const target = e.target as HTMLElement | null;
    if (
      press &&
      !activeToolRef.current &&
      !drawingController.getDrawingId() &&
      !(target && target.closest('button')) &&
      Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10 &&
      Date.now() - press.time < 500
    ) {
      // Stage C: Ctrl/Cmd/Shift+click toggles the canvas
      // multi-select. The library already fired onSelected for this
      // click (the primary is now `near`), so toggling off must
      // restore the primary to another member; a modifier click on
      // empty space changes nothing (no deselect, no measure
      // dismiss). The eraser branch above already returned, and a
      // Shift+press on empty space is the measure gesture (Stage A),
      // which never reaches this branch with a near overlay.
      const modifiers = e.ctrlKey || e.metaKey || e.shiftKey;
      const near = nearestOverlayAt(e.clientX, e.clientY, 6);
      if (modifiers) {
        if (near) {
          if (multiSelect.has(near.id)) {
            multiSelect.remove(near.id);
            const rest = multiSelect.getIds();
            if (rest.length > 0) {
              drawingController.refreshSelected(rest[rest.length - 1]);
            } else {
              drawingController.deselect();
            }
          } else {
            multiSelect.add(near.id);
            drawingController.refreshSelected(near.id);
          }
        }
        return;
      }
      if (near) {
        if (near.id !== drawingController.getSelected()?.id) {
          drawingController.refreshSelected(near.id);
        }
        // Stage C: a plain click collapses a multi-selection to
        // this overlay alone.
        multiSelect.replace([near.id]);
        return;
      }
      if (drawingController.getSelected() !== null) {
        drawingController.deselect();
      }
    } else if (modeRef.current !== 'Idle') {
      // Not a qualifying click and an overlay / drag owns the mode:
      // never dismiss the measure from it (pre-existing gate,
      // formerly the early return above the fallback).
      return;
    }
    const chart = engineRef.current?.getChart() ?? null;
    if (!chart) return;
    // Area 1: a blank click clears ALL live measures at once.
    for (const m of chart.getOverlays({ name: MEASURE_NAME })) {
      chart.removeOverlay({ id: m.id });
    }
  };

  /**
   * The overlay id the chart itself currently holds as clicked
   * (klinecharts' internal click record), or null when it holds
   * none. Returns undefined when the internal cannot be read.
   * Guarded like lineStatsVisible in lib/chart-theme.ts:
   * getChartStore is not in the public types (10.1.1), so a
   * missing internal silently means "unknown" instead of throwing.
   * The record is what drives the library's default control-point
   * figures, so it is the source of truth for whether the chart
   * still considers an overlay selected — the React selection can
   * disagree after a tap the library treated as a miss (touch
   * fallback timer), which is the desync this fix closes.
   */
  const getChartClickOverlayId = (): string | null | undefined => {
    const chart = engineRef.current?.getChart() ?? null;
    if (!chart) return undefined;
    try {
      const store = (
        chart as unknown as {
          getChartStore?: () => {
            getClickOverlayInfo?: () => {
              overlay?: { id?: string } | null;
            };
          };
        }
      ).getChartStore?.();
      const info = store?.getClickOverlayInfo?.();
      if (!info) return undefined;
      return info.overlay?.id ?? null;
    } catch {
      return undefined;
    }
  };

  /**
   * Closest visible overlay to a tap (client coords), within
   * `radiusPx`. Anchor polyline, segment distance; single-point
   * tools count as a point. Skipped: the transient measure overlay,
   * text-annotation companions (':text'), invisible overlays, and
   * the in-progress overlay itself (its id is the active drawing
   * id) — only completed overlays are "existing objects".
   * Locked overlays stay selectable, exactly like a mouse click
   * today. Only overlays on this interval's chart exist in the
   * chart, so the search is already interval-scoped. Anchor points
   * are converted with convertToPixel({ absolute: true }) — verified
   * against klinecharts 10.1.1 source: x is container-relative and
   * absolute y is the pane top + pane-relative y, i.e. also
   * container-relative.
   * `opts.includeInterior` (default true) counts a press inside a
   * rectangle/position fill as a hit (distance 0). Pass false when
   * the caller only cares about the border/line — e.g. the P1(a)
   * armed-tool disarm, where a fill click must start a new draw
   * instead of disarming (rect-cannot-draw fix, cb481de6
   * regression: a large existing rectangle's fill blocked any new
   * draw over its whole interior).
   */
  const nearestOverlayAt = (
    clientX: number,
    clientY: number,
    radiusPx: number,
    opts?: { includeInterior?: boolean },
  ): { id: string; dist: number } | null => {
    const chart = engineRef.current?.getChart() ?? null;
    const container = containerRef.current;
    if (!chart || !container) return null;
    const rect = container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const includeInterior = opts?.includeInterior !== false;
    const drawingId = drawingControllerRef.current?.getDrawingId() ?? null;
    let best: { id: string; dist: number } | null = null;
    for (const o of chart.getOverlays()) {
      if (o.visible === false) continue;
      if (o.name === MEASURE_NAME) continue;
      if (o.id.endsWith(':text')) continue;
      if (drawingId !== null && o.id === drawingId) continue;
      const pts = o.points.filter(
        (p): p is { timestamp: number; value: number } =>
          p.timestamp !== undefined && p.value !== undefined,
      );
      if (pts.length === 0) continue;
      const coords = continuousPointsToPixels(
        chart,
        pts.map((p) => ({ timestamp: p.timestamp, value: p.value })),
        { absolute: true },
      ).filter(
        (c): c is { x: number; y: number } =>
          typeof c?.x === 'number' &&
          typeof c?.y === 'number' &&
          Number.isFinite(c.x) &&
          Number.isFinite(c.y),
      );
      if (coords.length === 0) continue;
      let d: number;
      if (
        o.name === 'horizontalRayLine' ||
        o.name === 'horizontalStraightLine'
      ) {
        // Horizontal ray / straight line: a horizontal line at the
        // anchor's price. The ray extends from the anchor to the
        // pane edge in the direction of its (off-screen) direction
        // point; the straight line spans the full pane width. The
        // generic polyline only measures to the anchor point (the
        // direction point converts to no x — its timestamp is
        // ~100 bars in the future), so a press on the line's body
        // reads as "not near" and the P1(a) disarm + tap-select
        // both miss it. Measure against the rendered line instead.
        const pane = chart.getSize('candle_pane');
        const paneW = pane?.width ?? rect.width;
        const anchor = coords[0];
        const p0 = pts[0];
        const p1 = pts[1];
        const extendsRight =
          o.name === 'horizontalStraightLine' ||
          !p1 ||
          p1.timestamp === undefined ||
          p0.timestamp === undefined ||
          p1.timestamp >= p0.timestamp;
        const x0 = extendsRight ? anchor.x : 0;
        const x1 =
          o.name === 'horizontalStraightLine'
            ? paneW
            : extendsRight
              ? paneW
              : anchor.x;
        const dx = Math.max(x0 - x, 0, x - x1);
        d = Math.hypot(dx, Math.abs(y - anchor.y));
      } else if (o.name === 'verticalStraightLine') {
        // Vertical straight line: spans the full pane height at the
        // anchor's x (same off-screen-direction-point gap as the
        // horizontal ray — the generic polyline only sees the anchor).
        const pane = chart.getSize('candle_pane');
        const paneH = pane?.height ?? rect.height;
        const anchor = coords[0];
        const dy = Math.max(0 - y, 0, y - paneH);
        d = Math.hypot(Math.abs(x - anchor.x), dy);
      } else if (
        (o.name === 'longPosition' || o.name === 'shortPosition') &&
        coords.length >= 3
      ) {
        // Position v2: the stored 3 points are [entry-left, target-right,
        // stop-right]; their polyline (p0->p1->p2) does NOT contain the
        // entry line or the box, so the generic segment distance misses
        // clicks on the entry line / inside the box (the 4-point model
        // had p3 on the entry line, so its polyline covered it). Measure
        // against the rendered box instead: 0 inside the box, else the
        // distance to its edge. Zero-risk degenerates to the entry line.
        const bx0 = Math.min(coords[0].x, coords[1].x);
        const bx1 = Math.max(coords[0].x, coords[1].x);
        const by0 = Math.min(coords[1].y, coords[2].y);
        const by1 = Math.max(coords[1].y, coords[2].y);
        const dx = Math.max(bx0 - x, 0, x - bx1);
        const dy = Math.max(by0 - y, 0, y - by1);
        if (includeInterior || dx !== 0 || dy !== 0) {
          d = Math.hypot(dx, dy);
        } else {
          // Inside the box and the caller does not count the fill
          // (P1(a) disarm): distance to the nearest edge, border only.
          d = Math.min(x - bx0, bx1 - x, y - by0, by1 - y);
        }
      } else if (
        (o.name === 'rectangle' ||
          o.name === 'priceRange' ||
          o.name === 'dateRange' ||
          o.name === 'datePriceRange') &&
        coords.length >= 2
      ) {
        // Rectangle-family: the stored points are the two diagonal
        // corners (+ derived midpoints, in save order) — the
        // polyline through them is a zigzag across the box, not the
        // border. A derived corner sits ~half the box away from
        // that polyline, so measuring against it makes a press on a
        // derived corner (or any border point away from a stored
        // point) read as "not near" — the Shift+measure gesture
        // then arms the measure tool instead of letting the press
        // grab the corner. Measure against the four border edges
        // instead (coords[0]/coords[1] are the diagonal corners).
        const a = coords[0];
        const b = coords[1];
        const leftX = Math.min(a.x, b.x);
        const rightX = Math.max(a.x, b.x);
        const topY = Math.min(a.y, b.y);
        const botY = Math.max(a.y, b.y);
        const tl = { x: leftX, y: topY };
        const tr = { x: rightX, y: topY };
        const br = { x: rightX, y: botY };
        const bl = { x: leftX, y: botY };
        d = Math.min(
          distToSegment(x, y, tl, tr),
          distToSegment(x, y, tr, br),
          distToSegment(x, y, br, bl),
          distToSegment(x, y, bl, tl),
        );
        // Interior: the fill is part of the shape — a point inside
        // the box is on the overlay (distance 0). Without this, a
        // click on the fill selects via the library's own hit test
        // but the P3 fallback (border-only distance) reads it as a
        // blank click and deselects at once, so the rectangle can
        // never be selected by clicking its fill — and the next
        // point press then has no hit circles and becomes a
        // whole-box drag. Side effects, by design: an eraser click
        // on the fill now deletes the shape, and a Shift+press on
        // the fill now grabs the shape instead of arming measure
        // (same as a Shift+press on its border since the g1 fix).
        // Only when the caller counts the interior (default); the
        // P1(a) disarm passes includeInterior: false so a fill
        // click starts a new draw instead of disarming.
        if (
          includeInterior &&
          x >= leftX &&
          x <= rightX &&
          y >= topY &&
          y <= botY
        ) {
          d = 0;
        }
      } else if (coords.length === 1) {
        d = Math.hypot(x - coords[0].x, y - coords[0].y);
      } else {
        d = Infinity;
        for (let i = 0; i < coords.length - 1; i += 1) {
          d = Math.min(d, distToSegment(x, y, coords[i], coords[i + 1]));
        }
      }
      if (d <= radiusPx && (best === null || d < best.dist)) {
        best = { id: o.id, dist: d };
      }
    }
    return best;
  };

  /**
   * Directional resize cursor over a rectangle control point (TV
   * feedback). On every pointer move over the chart, classify the
   * pointer against the 8 control points of each visible rectangle
   * (same r=13 hit radius as the point figures and the press-time
   * classification in the controller): edges give ns/ew-resize,
   * corners give the diagonal matching their geometric corner.
   * The result is applied as a data-resize-cursor attribute on the
   * wrapper (see handleContainerPointerMove); the !important rules
   * in globals.css beat the library's inline cursor, including
   * during a drag when the library force-sets 'pointer'. The same
   * classification covers hover and drag — during a point drag the
   * dragged control sits under the cursor, so the cursor stays
   * directional for the whole drag. Only rectangles: the
   * priceRange / dateRange / datePriceRange family uses the
   * library's default control points (no custom hit circles, no
   * preview bug), so their cursors are a separate follow-up.
   * Gated like the P3 click fallback: no armed tool, no draw in
   * progress, and never in eraser mode.
   */
  type ResizeCursorDir =
    | 'ns-resize'
    | 'ew-resize'
    | 'nwse-resize'
    | 'nesw-resize';
  const rectangleResizeCursorAt = (
    clientX: number,
    clientY: number,
  ): ResizeCursorDir | null => {
    if (activeToolRef.current || drawingController.getDrawingId()) {
      return null;
    }
    if (effectiveCursorMode === 'eraser') return null;
    const chart = engineRef.current?.getChart() ?? null;
    const container = containerRef.current;
    if (!chart || !container) return null;
    const rect = container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    // r=13: must match the transparent hit circles in
    // buildPointFigures (lib/chart-theme.ts) and the press-time
    // classification in the controller, or the cursor would
    // disagree with what a press grabs.
    const HIT = 13;
    let best: { dist: number; dir: ResizeCursorDir } | null = null;
    for (const o of chart.getOverlays()) {
      if (o.name !== 'rectangle' || o.visible === false) continue;
      const pts = o.points.filter(
        (p): p is { timestamp: number; value: number } =>
          p.timestamp !== undefined && p.value !== undefined,
      );
      if (pts.length < 2) continue;
      const coords = continuousPointsToPixels(
        chart,
        pts.map((p) => ({ timestamp: p.timestamp, value: p.value })),
        { absolute: true },
      ).filter(
        (c): c is { x: number; y: number } =>
          typeof c?.x === 'number' &&
          typeof c?.y === 'number' &&
          Number.isFinite(c.x) &&
          Number.isFinite(c.y),
      );
      if (coords.length < 2) continue;
      const a = coords[0];
      const b = coords[1];
      const leftX = Math.min(a.x, b.x);
      const rightX = Math.max(a.x, b.x);
      const topY = Math.min(a.y, b.y);
      const botY = Math.max(a.y, b.y);
      // Stage 1: the pointer must be near the box at all — keeps
      // the per-mousemove cost to one batched conversion per
      // rectangle in the common case.
      if (
        x < leftX - HIT ||
        x > rightX + HIT ||
        y < topY - HIT ||
        y > botY + HIT
      ) {
        continue;
      }
      // Stage 2: nearest of the 8 control points, one batched
      // conversion.
      const controls: Array<{
        i: number;
        timestamp: number;
        value: number;
      }> = [];
      for (let i = 0; i < 8; i++) {
        const p = rectangleControlPoint(pts, i);
        if (
          p !== null &&
          p.timestamp !== undefined &&
          p.value !== undefined
        ) {
          controls.push({ i, timestamp: p.timestamp, value: p.value });
        }
      }
      if (controls.length === 0) continue;
      const pxArr = continuousPointsToPixels(
        chart,
        controls.map((c) => ({ timestamp: c.timestamp, value: c.value })),
        { absolute: true },
      );
      const cx = (leftX + rightX) / 2;
      const cy = (topY + botY) / 2;
      // Plain for loop (not forEach): the `best` narrowing below
      // only stays sound in straight-line control flow.
      for (let j = 0; j < controls.length; j++) {
        const c = controls[j];
        const pc = pxArr[j];
        if (
          c === undefined ||
          !pc ||
          typeof pc.x !== 'number' ||
          typeof pc.y !== 'number' ||
          !Number.isFinite(pc.x) ||
          !Number.isFinite(pc.y)
        ) {
          continue;
        }
        const dist = Math.hypot(pc.x - x, pc.y - y);
        if (dist > HIT) continue;
        if (best !== null && dist > best.dist) continue;
        let dir: ResizeCursorDir;
        if (c.i === 2 || c.i === 4) dir = 'ns-resize';
        else if (c.i === 3 || c.i === 5) dir = 'ew-resize';
        else {
          dir =
            (pc.x < cx) === (pc.y < cy) ? 'nwse-resize' : 'nesw-resize';
        }
        best = { dist, dir };
      }
    }
    return best?.dir ?? null;
  };

  const handleContainerPointerMove = (
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (e.pointerType === 'touch') {
      // Touch crosshair follows the finger (desktop hover
      // equivalent). Resize cursors are a mouse concept; touch
      // never reaches the classification below.
      if (
        touchPointerIdsRef.current.has(e.pointerId) &&
        touchPointerIdsRef.current.size === 1
      ) {
        lastTouchClientRef.current = { x: e.clientX, y: e.clientY };
        // P2 (2026-12-10, mobile drag-jump fix): freeze the touch
        // crosshair while a drag is in progress (mode Moving or
        // Resizing) — the crosshair stays visible at its press-time
        // position and does not follow the finger, so it cannot
        // feed a stale / moving aim point into a control-point
        // drag. It resumes on the next touch (mode back to
        // Selected / Idle). The long-press timer is left alone:
        // it only fires with no tool armed, and a drag implies a
        // tool was armed or an object selected.
        // P3: below the library's CancelTap (5px Manhattan from
        // the press point) the library still treats the gesture
        // as a tap, so the crosshair and the draw preview must
        // not move yet either — the crosshair was already placed
        // at the press point by pointerdown, and the preview was
        // driven there too. Gate both on the same threshold so
        // they stay in sync with the library.
        const isDragging =
          modeRef.current === 'Moving' || modeRef.current === 'Resizing';
        const start = touchTapStartRef.current;
        const pastTapThreshold =
          !start ||
          Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) >=
            TOUCH_MOVE_MIN_MANHATTAN_PX;
        if (!isDragging && pastTapThreshold) {
          if (touchLongPressTimerRef.current) {
          // Long-press pending (no tool armed): drifting past
          // the hold allowance means a pan, not a hold — cancel
          // so the crosshair never appears for this press.
          const start = touchTapStartRef.current;
          if (
            start &&
            Math.hypot(e.clientX - start.x, e.clientY - start.y) >
              TOUCH_LONG_PRESS_MAX_MOVE_PX
          ) {
            cancelTouchLongPress();
          }
        } else if (
          touchCrosshairRef.current?.isVisible() ||
          shouldKeepTouchCrosshair()
        ) {
          // Long-press already fired, or a tool/draw owns the
          // crosshair (TV tap-to-place): follow the finger.
          publishTouchHover(
            touchCrosshairRef.current?.move(e.clientX, e.clientY) ?? null,
          );
        }
        // TV tap-to-place: the in-progress preview follows the
        // crosshair from the first pixel of the touch, so the
        // preview line is visible while aiming (not only past the
        // press-drag threshold).
        driveDrawPreviewTo(e.clientX, e.clientY);
        }
      }
      return;
    }
    // Hybrid mouse+touch: a touch press hid the built-in
    // crosshair (2026-12-13); mouse hover wants it back. Only
    // when the touch overlay is not showing (it hides the
    // built-in itself while aiming).
    if (
      e.pointerType === 'mouse' &&
      !touchCrosshairRef.current?.isVisible()
    ) {
      const chart = engineRef.current?.getChart() ?? null;
      if (chart && chart.getStyles().crosshair.show === false) {
        chart.setStyles({ crosshair: { show: true } });
      }
    }
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    // Mid-drag freeze: during a Resizing drag the stored points lag
    // the pointer by one mousemove (pointermove fires before the
    // library's mousemove updates the dragged point), so a fresh
    // classification against the stale points returns null and
    // would clear the cursor the press/hover just set — a 50px jump
    // clears it outright, a 10px step keeps it only while the lag
    // stays inside the r=13 hit radius. The pointer is on the
    // dragged control by definition during a Resizing drag, so keep
    // whatever direction was set at press/hover time for the whole
    // drag. If no direction was set (first press without a prior
    // hover), fall through to the normal classification: the next
    // small move classifies against points that have caught up.
    // Same for position point drags (Phase B §4.3).
    if (
      modeRef.current === 'Resizing' &&
      wrapper.hasAttribute('data-resize-cursor')
    ) {
      return;
    }
    const dir =
      rectangleResizeCursorAt(e.clientX, e.clientY) ??
      positionResizeCursorAt(e.clientX, e.clientY);
    if (dir) wrapper.setAttribute('data-resize-cursor', dir);
    else wrapper.removeAttribute('data-resize-cursor');
  };

  /**
   * Directional resize cursor over a position control point (Phase
   * B §4.3, TV feedback). Same shape as rectangleResizeCursorAt:
   * r=13 hit radius matching the point figures and the press-time
   * classification in the controller. Price controls (target /
   * stop midpoints, entry line) give ns-resize; time controls
   * (entryStart / entryEnd) give ew-resize — the ends move time
   * (and, since Phase B, the entry price too, but their primary
   * axis is time, matching the task's classification). Body /
   * empty space keeps the current cursor. Control-point hits win
   * over the entry-line hit; across overlays the nearest control
   * wins. Gated like the rectangle classifier: no armed tool, no
   * draw in progress, and never in eraser mode.
   */
  const positionResizeCursorAt = (
    clientX: number,
    clientY: number,
  ): ResizeCursorDir | null => {
    if (activeToolRef.current || drawingController.getDrawingId()) {
      return null;
    }
    if (effectiveCursorMode === 'eraser') return null;
    const chart = engineRef.current?.getChart() ?? null;
    const container = containerRef.current;
    if (!chart || !container) return null;
    const rect = container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    // r=13: must match the transparent hit circles in
    // buildPointFigures (lib/chart-theme.ts) and the press-time
    // classification in the controller, or the cursor would
    // disagree with what a press grabs. LINE_HIT=6 matches the
    // line-press radius in the controller.
    const HIT = 13;
    const LINE_HIT = 6;
    // Plain scalars (not a narrowed object union): control-point
    // hits win over the entry-line hit; within a tier the nearest
    // wins.
    let controlDir: ResizeCursorDir | null = null;
    let controlDist = Infinity;
    let lineDir: ResizeCursorDir | null = null;
    let lineDist = Infinity;
    for (const o of chart.getOverlays()) {
      if (
        (o.name !== 'longPosition' && o.name !== 'shortPosition') ||
        o.visible === false
      ) {
        continue;
      }
      const pts = o.points.filter(
        (p): p is { timestamp: number; value: number } =>
          p.timestamp !== undefined && p.value !== undefined,
      );
      if (pts.length < 3) continue;
      const coords = continuousPointsToPixels(
        chart,
        pts
          .slice(0, 3)
          .map((p) => ({ timestamp: p.timestamp, value: p.value })),
        { absolute: true },
      ).filter(
        (c): c is { x: number; y: number } =>
          typeof c?.x === 'number' &&
          typeof c?.y === 'number' &&
          Number.isFinite(c.x) &&
          Number.isFinite(c.y),
      );
      if (coords.length < 3) continue;
      const x0 = coords[0].x;
      const x1 = Math.max(coords[1].x, coords[2].x);
      const topY = Math.min(coords[0].y, coords[1].y, coords[2].y);
      const botY = Math.max(coords[0].y, coords[1].y, coords[2].y);
      // Stage 1: the pointer must be near the box at all.
      if (
        x < x0 - HIT ||
        x > x1 + HIT ||
        y < topY - HIT ||
        y > botY + HIT
      ) {
        continue;
      }
      // Stage 2: nearest of the 4 control points, one batched
      // conversion.
      const controls: Array<{
        i: number;
        timestamp: number;
        value: number;
      }> = [];
      for (let i = 0; i < 4; i++) {
        const p = positionControlPoint(pts.slice(0, 3), i);
        if (
          p !== null &&
          p.timestamp !== undefined &&
          p.value !== undefined
        ) {
          controls.push({ i, timestamp: p.timestamp, value: p.value });
        }
      }
      if (controls.length === 0) continue;
      const pxArr = continuousPointsToPixels(
        chart,
        controls.map((c) => ({ timestamp: c.timestamp, value: c.value })),
        { absolute: true },
      );
      // Plain for loop (not forEach): the `best` narrowing below
      // only stays sound in straight-line control flow.
      for (let j = 0; j < controls.length; j++) {
        const c = controls[j];
        const pc = pxArr[j];
        if (
          c === undefined ||
          !pc ||
          typeof pc.x !== 'number' ||
          typeof pc.y !== 'number' ||
          !Number.isFinite(pc.x) ||
          !Number.isFinite(pc.y)
        ) {
          continue;
        }
        const dist = Math.hypot(pc.x - x, pc.y - y);
        if (dist > HIT) continue;
        if (dist > controlDist) continue;
        controlDist = dist;
        controlDir = c.i === 0 || c.i === 3 ? 'ew-resize' : 'ns-resize';
      }
      // Stage 3: the entry line itself (within 6px) is a price
      // control. Only when no control point won on this overlay.
      if (controlDir === null) {
        const cx = Math.min(Math.max(x, x0), x1);
        const d = Math.hypot(x - cx, y - coords[0].y);
        if (d <= LINE_HIT && d < lineDist) {
          lineDist = d;
          lineDir = 'ns-resize';
        }
      }
    }
    return controlDir ?? lineDir;
  };

  // G1 (Phase A): press-drag drawing — press and drag to draw a
  // rectangle, release to complete (TV). Attach-once capture
  // pattern (the Shift+drag measure gesture that used to sit
  // above this was detached 2026-12-10 when Ryan removed the
  // measure tool from the toolbar).
  useEffect(() => {
    return attachPressDragDraw({
      getChart: () => engineRef.current?.getChart() ?? null,
      getDrawingId: () => drawingController.getDrawingId(),
      // P4 (2026-12-02): press-drag previews snap like click-click.
      snapPreviewPoint: (chart, overlay, x, y) =>
        drawingController.snapDrawPoint(chart, overlay, x, y),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Touch crosshair (2026-12-09): created once; the
  // controller owns its DOM inside the wrapper and updates it
  // imperatively from the pointer handlers below. Disposing
  // restores the built-in crosshair if a touch was mid-flight.
  useEffect(() => {
    const tc = createTouchCrosshair({
      getChart: () => engineRef.current?.getChart() ?? null,
      getWrapper: () => wrapperRef.current,
      getContainer: () => containerRef.current,
      lineColor: () => appearanceRef.current.crosshairColor,
      formatTime: (ts) =>
        formatTouchTime(ts, INTERVAL_MS[intervalRef.current] ?? 0),
      // 2026-12-13: never restore the built-in crosshair on
      // coarse-pointer devices (it pops out on no-tool presses);
      // the appearance effect keeps it off there.
      allowBuiltinRestore: () => !isCoarsePointerDevice(),
    });
    touchCrosshairRef.current = tc;
    return () => {
      tc.dispose();
      touchCrosshairRef.current = null;
    };
  }, []);

  // Stage D (parity pass): resolve a zoom drag rect to a time +
  // price range and apply it. Returns false when the rect is too
  // small or covers fewer than 2 bars (tool stays armed). The
  // drag rect is container-relative; the zoom math runs in the
  // candle pane's MAIN area (getSize 'main'), which excludes the
  // 64px y-axis strip on the right — the pane's root size (1120)
  // is NOT the bar space (1056; verified: from = round(to - W/s)
  // - 1 only matches the live range with W = main width). The
  // rect is translated by the main area's origin (0,0 today).
  const tryZoomFromRect = (rect: ZoomRect): boolean => {
    const engine = engineRef.current;
    const chart = engine?.getChart() ?? null;
    const container = containerRef.current;
    if (!chart || !engine || !container) return false;
    const main = chart.getSize('candle_pane', 'main');
    const paneWidth = main?.width ?? container.clientWidth;
    const paneHeight = main?.height ?? container.clientHeight;
    const mainRect: ZoomRect = {
      x1: rect.x1 - (main?.left ?? 0),
      y1: rect.y1 - (main?.top ?? 0),
      x2: rect.x2 - (main?.left ?? 0),
      y2: rect.y2 - (main?.top ?? 0),
    };
    const target = computeZoomTarget(chart, mainRect, paneWidth, paneHeight);
    if (!target) return false;
    applyZoomToRect(chart, target);
    engine.setPriceRange(target.priceFrom, target.priceTo);
    return true;
  };

  // Stage D (parity pass): zoom-drag gesture (TV magnifier). Window
  // capture, attached once; the press is only intercepted while
  // zoom is armed (see lib/drawing-zoom.ts). A successful zoom
  // leaves the tool armed (TV); Esc / tool pick / toggle / view
  // change disarm it (page-owned).
  useEffect(() => {
    return attachZoomDragGesture({
      getContainer: () => containerRef.current,
      isArmed: () => zoomArmedRef.current,
      dragJustEndedRef: zoomDragJustEndedRef,
      onRectChange: (rect) => setZoomRect(rect),
      tryZoom: tryZoomFromRect,
      onZoomApplied: () => onZoomAppliedRef.current?.(),
    });
  }, []);

  /**
   * Touch tap-to-select fallback (mobile only — mouse/pen never take
   * this path; klinecharts only calls preventDefault, never
   * stopPropagation, so these React pointer handlers still fire).
   * A tap is pointerdown -> pointerup, <20px movement
   * (TOUCH_TAP_MAX_MOVE_PX — a fingertip drifts), <500ms, with
   * no tool armed and no drawing in progress. The chart's own click
   * handling gets TOUCH_FALLBACK_WAIT_MS to select something first
   * (its ±2px hit test wins when it lands); only then do we search
   * for the nearest overlay within 24 CSS px. The wait is
   * unavoidable — the library synthesises its tap handling after
   * touchend and no compat click reaches the container (measured) —
   * but the DECISION is mode-based now (Phase 1 step 3): a transition
   * into Selected cancels the timer (the chart's own synthesis won),
   * and the callback itself only skips while a drag or an overlay
   * state owns the interaction. A tap on empty space clears the
   * selection — the fallback never re-selects the overlay it just
   * cleared, because the search runs once per tap. Keeping an
   * existing selection is stricter than making a new one: a tap
   * near the overlay selected at press time only keeps it when the
   * chart still holds it (its click record) or the tap is within
   * the desktop 6px keep radius — otherwise the library already
   * deselected it and React follows instead of re-selecting it.
   */
  /**
   * Publish the legend hover for a touch-crosshair aim point, so
   * the legend shows the candle under the finger while it drags
   * (desktop hover does the same via onCrosshairChange). The
   * library's own crosshair events keep driving the legend after
   * release, so nothing is cleared here on hide.
   */
  const publishTouchHover = (aim: TouchAimPoint | null): void => {
    if (!aim?.kline) return;
    crosshair.schedule({
      kline: aim.kline,
      index: aim.dataIndex >= 0 ? aim.dataIndex : null,
    });
  };

  /**
   * TV tap-to-place (2026-12-09, mobile): coarse-pointer check
   * for the persistent crosshair + hint bar. matchMedia is the
   * primary signal; maxTouchPoints covers emulated touch where
   * the media query may not match.
   */
  const isCoarsePointerDevice = (): boolean =>
    typeof window !== 'undefined' &&
    (window.matchMedia('(pointer: coarse)').matches ||
      navigator.maxTouchPoints > 0);

  /**
   * TV tap-to-place hint content for the in-progress draw, or
   * null when no draw is in progress. Step tools report the
   * current point (currentStep) out of totalStep - 1 points;
   * continuous tools (pen/path, totalStep 1) report continuous.
   */
  const readTapDrawHint = (): {
    step: number;
    totalPoints: number;
    continuous: boolean;
  } | null => {
    const chart = engineRef.current?.getChart() ?? null;
    const id = drawingController.getDrawingId();
    if (!chart || !id) return null;
    const overlay = chart.getOverlays({ id })[0];
    if (!overlay) return null;
    if (overlay.drawingMode === 'continuous' || overlay.totalStep <= 1) {
      return { step: 0, totalPoints: 0, continuous: true };
    }
    const totalPoints = overlay.totalStep - 1;
    const step = Math.min(
      Math.max(overlay.currentStep, 1),
      totalPoints,
    );
    return { step, totalPoints, continuous: false };
  };
  const refreshTapHint = (): void => {
    setTapDrawHint(readTapDrawHint());
  };

  /**
   * Show the persistent touch crosshair at the last touch point,
   * or at the chart centre when the user has not touched yet
   * (fresh tool arm). No-op on desktop: the built-in hover
   * crosshair already follows the mouse there.
   */
  const showPersistentTouchCrosshair = (): void => {
    const tc = touchCrosshairRef.current;
    if (!tc) return;
    const last = lastTouchClientRef.current;
    if (last) {
      tc.move(last.x, last.y);
      return;
    }
    const container = containerRef.current;
    if (!container) return;
    const r = container.getBoundingClientRect();
    tc.move(r.left + r.width / 2, r.top + r.height / 2);
  };

  /**
   * Whether the touch crosshair must stay visible after the finger
   * lifts: a tool is armed or a draw is in progress (TV
   * tap-to-place). Otherwise the old behaviour applies (hide on
   * release).
   */
  const shouldKeepTouchCrosshair = (): boolean =>
    activeToolRef.current !== null ||
    drawingController.getDrawingId() !== null;

  /**
   * Drive the in-progress draw's preview point to a touch client
   * pixel, so the preview line follows the persistent crosshair
   * from the first pixel of any touch (not only past the
   * press-drag threshold). Same conversion + magnet snap as the
   * press-drag preview. No-op when no draw is in progress.
   */
  const driveDrawPreviewTo = (clientX: number, clientY: number): void => {
    driveCurrentDrawPreview(
      {
        getChart: () => engineRef.current?.getChart() ?? null,
        getDrawingId: () => drawingController.getDrawingId(),
        snapPreviewPoint: (chart, overlay, x, y) =>
          drawingController.snapDrawPoint(chart, overlay, x, y),
      },
      clientX,
      clientY,
    );
  };

  /** Hint-bar trash: cancel the in-progress draw and disarm. */
  const cancelTapDraw = (): void => {
    touchCrosshairRef.current?.hide();
    setTapDrawHint(null);
    drawingController.cancelDrawing();
    onToolDoneRef.current();
  };

  const onContainerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // A new press on the chart ends the measure-just-drawn mark (see
    // measureJustDrawnRef): the completing click's own pointerdown
    // predates the draw end, so only a genuinely later press clears
    // it — the following click may then dismiss the measure.
    measureJustDrawnRef.current = false;
    // Stage B: same for the draw-just-ended mark (the completing
    // click must not delete the line it just created in Eraser mode).
    drawJustEndedRef.current = false;
    // P1(a): a tool is armed and this press lands on an existing
    // completed overlay — disarm the tool FIRST, so the press can
    // drag that overlay instead of placing a draw point. The
    // library's OverlayView.dispatchEvent short-circuits to
    // view-only handlers while a draw is in progress
    // (isOverlayDrawing()), so the figure mouseDownEvent — and the
    // controller's onPressedMoveStart — can never fire while a tool
    // is armed; the disarm has to happen here, in the pointerdown
    // that precedes the library's touchstart/mousedown. Removing
    // the in-progress overlay clears the store's progress info, so
    // the library then routes this same press to the figure
    // normally (implicit select → Moving/Resizing). Only when the
    // press actually hits an overlay — a miss leaves the tool armed
    // and the draw proceeds. modeRef is still 'Drawing' here; the
    // controller's onPressedMoveStart safety net (P1(a)) finishes
    // the Drawing→Selected transition when the press lands.
    // includeInterior: false — a press inside a rectangle/position
    // fill is NOT a hit here (only the border/line counts). A fill
    // click starts a new draw; without this, a large existing
    // rectangle's fill blocked any new draw over its whole
    // interior (rect-cannot-draw, cb481de6 regression). Border and
    // line presses still disarm and drag as before.
    if (modeRef.current === 'Drawing') {
      const hit = nearestOverlayAt(e.clientX, e.clientY, 14, {
        includeInterior: false,
      });
      if (hit) {
        // P2: keep the touch crosshair visible for the drag that
        // follows (the disarm effect would otherwise hide it with
        // the tool); the move handler freezes it at the press point
        // while the mode is Moving/Resizing.
        p1aKeepCrosshairRef.current = true;
        drawingController.cancelDrawing();
        onToolDoneRef.current();
      }
    }
    // Rect-magnet draw gate (pointerdown pre-click): the
    // onDrawing flip only governs the NEXT placement, so a first
    // click with no hover behind it would use the ungated
    // strong_magnet and snap mid-gap. Set the in-progress
    // overlay's mode from the press pixel now, before the
    // library's click places the point. Only while a draw is in
    // progress (mode 'Drawing'); after a P1(a) disarm above
    // there is no in-progress draw and this is a no-op. The
    // press-drag path reads the same live mode, so its first
    // point is covered too.
    if (modeRef.current === 'Drawing') {
      const container = containerRef.current;
      if (container) {
        const rect = container.getBoundingClientRect();
        drawingController.setDrawMagnetModeAt(
          e.clientX - rect.left,
          e.clientY - rect.top,
        );
      }
    }
    if (e.pointerType === 'touch') {
      // 2026-12-13: a touch press must never pop the library's
      // built-in crosshair. The appearance effect keeps it off
      // on coarse-pointer devices; this also covers hybrid
      // mouse+touch devices and any chart recreation that
      // re-applied the theme styles (show: true). Mouse move
      // restores it for desktop hover (handleContainerPointerMove).
      engineRef.current
        ?.getChart()
        ?.setStyles({ crosshair: { show: false } });
      touchTapStartRef.current = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        time: Date.now(),
      };
      // Snapshot the selection now: the library's tap synthesis
      // runs after touchend and may deselect before pointerup, so
      // the pointerup-time selection cannot tell the timer what
      // this tap started from.
      touchTapSelectedRef.current =
        drawingController.getSelected()?.id ?? null;
      // Touch crosshair (2026-12-09): with a tool armed or a draw
      // in progress (TV tap-to-place) it shows at the press point
      // immediately — the finger is already aiming, and the
      // crosshair is what makes a tap-tap second point aimable
      // instead of blind. With no tool, it was a long-press
      // (2026-12-10): the crosshair only appeared after holding
      // still for 1.5s — a tap or a pan never showed it (Ryan:
      // it popping up on every touch is annoying). Disabled
      // 2026-12-13 (TOUCH_CROSSHAIR_LONG_PRESS_ENABLED): a
      // no-tool hold now never shows it. A second finger (pinch)
      // hides it and cancels the wait.
      touchPointerIdsRef.current.add(e.pointerId);
      if (touchPointerIdsRef.current.size === 1) {
        lastTouchClientRef.current = { x: e.clientX, y: e.clientY };
        if (shouldKeepTouchCrosshair()) {
          publishTouchHover(
            touchCrosshairRef.current?.move(e.clientX, e.clientY) ?? null,
          );
        } else if (TOUCH_CROSSHAIR_LONG_PRESS_ENABLED) {
          cancelTouchLongPress();
          const px = e.clientX;
          const py = e.clientY;
          touchLongPressTimerRef.current = setTimeout(() => {
            touchLongPressTimerRef.current = null;
            // Still a single held finger and still no tool/draw:
            // show at the latest finger position (it may have
            // drifted inside the hold allowance).
            if (
              touchPointerIdsRef.current.size !== 1 ||
              shouldKeepTouchCrosshair()
            ) {
              return;
            }
            const last = lastTouchClientRef.current ?? { x: px, y: py };
            publishTouchHover(
              touchCrosshairRef.current?.move(last.x, last.y) ?? null,
            );
          }, TOUCH_CROSSHAIR_LONG_PRESS_MS);
        }
        // TV tap-to-place: the in-progress preview jumps to the
        // touch point at once (a press point has no hover behind
        // it, so the magnet gate enters here) — the preview line
        // is visible from the press, not only after a drag.
        driveDrawPreviewTo(e.clientX, e.clientY);
        refreshTapHint();
      } else {
        cancelTouchLongPress();
        touchCrosshairRef.current?.hide();
      }
      return;
    }
    // P3: record the mouse press start for the click fallback
    // (see handleContainerClick). Overwritten by each new press;
    // a stale record can only qualify if a click lands within
    // 500ms and 10px of it, which is exactly "this click belongs
    // to that press".
    if (e.pointerType === 'mouse') {
      mouseClickStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        time: Date.now(),
      };
    }
  };

  const onContainerPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    // Touch crosshair: the finger lifted. TV tap-to-place keeps
    // it where it is while a tool is armed or a draw is in
    // progress (the next tap places the point there); only with
    // no tool and no draw does it go away on release, as before.
    // (The library's own frozen crosshair stays either way.)
    if (e.pointerType === 'touch') {
      cancelTouchLongPress();
      touchPointerIdsRef.current.delete(e.pointerId);
      if (touchPointerIdsRef.current.size === 0) {
        if (!shouldKeepTouchCrosshair()) {
          touchCrosshairRef.current?.hide();
        }
        // The tap's step advance lands in the library's touchend
        // handling, which may run after this pointerup — refresh
        // the hint a beat later so it reads the new step (or
        // clears when the tap completed the draw). The refresh
        // always reads live state, so a fast second tap cannot
        // leave a stale step behind.
        if (tapHintRefreshTimerRef.current) {
          clearTimeout(tapHintRefreshTimerRef.current);
        }
        tapHintRefreshTimerRef.current = setTimeout(() => {
          tapHintRefreshTimerRef.current = null;
          refreshTapHint();
          // Y-axis tap (2026-12-10, position-mobile-short-fix):
          // a tap on the price axis places the draw point but
          // never advances the library's draw step, so a position
          // draw can sit stuck with both points committed; the
          // next tap would then complete it with the wrong price.
          // Finish it here — the tap's own price becomes the TP.
          // Deliberately NOT at pointerup: the library's touchend
          // may run after pointerup, and finishing first makes it
          // treat the tap as an empty-space click and deselect the
          // just-finished position (verified: mode ended Idle).
          // At +120ms the library has settled: a main-pane tap
          // already completed the draw (no-op here, stays
          // Selected), a y-axis tap is finished now (Selected).
          drawingController.finishStuckPositionDraw();
        }, 120);
      }
    }
    const start = touchTapStartRef.current;
    touchTapStartRef.current = null;
    if (!start || e.pointerType !== 'touch' || e.pointerId !== start.pointerId)
      return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) >= TOUCH_TAP_MAX_MOVE_PX) return;
    if (Date.now() - start.time >= 500) return;
    // A tool is armed or a drawing is in progress: the tap belongs
    // to the drawing flow, not selection.
    if (activeToolRef.current || drawingController.getDrawingId()) return;
    const tap = { x: e.clientX, y: e.clientY, time: Date.now() };
    const prev = lastTouchTapRef.current;
    lastTouchTapRef.current = tap;
    // Double-tap on the selected overlay opens its settings dialog
    // (touch equivalent of double-click). Armed tools / in-progress
    // drawings are already excluded above.
    const selectedNow = drawingController.getSelected();
    if (
      prev &&
      selectedNow &&
      tap.time - prev.time <= 300 &&
      Math.hypot(tap.x - prev.x, tap.y - prev.y) <= 20
    ) {
      const near = nearestOverlayAt(tap.x, tap.y, 24);
      if (near && near.id === selectedNow.id) {
        if (touchFallbackTimerRef.current) {
          clearTimeout(touchFallbackTimerRef.current);
          touchFallbackTimerRef.current = null;
        }
        drawingController.openDialogFor(selectedNow.id, 'style');
        return;
      }
    }
    if (touchFallbackTimerRef.current) {
      clearTimeout(touchFallbackTimerRef.current);
    }
    // Selection this tap started from (pointerdown snapshot — the
    // library may already have deselected by pointerup).
    const selectedAtTap = touchTapSelectedRef.current;
    touchFallbackTimerRef.current = setTimeout(() => {
      touchFallbackTimerRef.current = null;
      // Mode is the arbiter now, but only for the cases the timer
      // cannot decide: a drag (Moving/Resizing) or an open dialog /
      // menu owns the interaction, so the fallback must not run. In
      // every other mode it runs: Idle (nothing selected), Drawing (a
      // tool was armed inside the window — the old behaviour also
      // selected then), and Selected. Selected matters: the library
      // only changes the selection via onSelected/onDeselected, and
      // a transition into Selected cancels this timer — so a timer
      // still pending with mode Selected means the library did NOT
      // select on this tap (e.g. the selection came from an earlier
      // fallback tap, which the library never hears about: its stored
      // click info is already null, so a later blank tap produces no
      // onDeselected and only this fallback can clear it).
      if (
        modeRef.current === 'Moving' ||
        modeRef.current === 'Resizing' ||
        modeRef.current === 'Editing' ||
        modeRef.current === 'ContextMenu'
      ) {
        return;
      }
      const near = nearestOverlayAt(tap.x, tap.y, TOUCH_SELECT_RADIUS_PX);
      const selectedNow = drawingController.getSelected();
      if (!near) {
        if (selectedNow !== null) drawingController.deselect();
        return;
      }
      if (near.id === selectedAtTap) {
        // Tap near the overlay that was selected when the tap
        // began. The library has had its say by now: keep the
        // selection only if the chart still holds it (its click
        // record points at it) or the tap is effectively on the
        // line (within the desktop 6px keep radius). Otherwise
        // the library treated this tap as a miss and deselected
        // it — React must follow, or the floating bar stays open
        // while the chart's control points are gone (desync).
        // An unreadable internal (undefined) fails open: keep
        // the old behaviour instead of over-deselecting.
        const chartClickId = getChartClickOverlayId();
        if (
          chartClickId !== undefined &&
          chartClickId !== near.id &&
          near.dist > TOUCH_KEEP_RADIUS_PX
        ) {
          drawingController.deselect();
        }
        return;
      }
      if (near.id !== selectedNow?.id) {
        drawingController.refreshSelected(near.id);
      }
    }, TOUCH_FALLBACK_WAIT_MS);
  };

  /** Touch cancelled (system took over the gesture): same cleanup
   *  as pointerup — drop the pointer id and hide the crosshair
   *  when no touch remains, unless a tool is armed or a draw is
   *  in progress (TV tap-to-place keeps it then). Without this a
   *  stolen gesture could leave the overlay (and the hidden
   *  built-in crosshair) stuck. */
  const onContainerPointerCancel = (
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (e.pointerType !== 'touch') return;
    cancelTouchLongPress();
    touchPointerIdsRef.current.delete(e.pointerId);
    if (touchPointerIdsRef.current.size === 0) {
      if (!shouldKeepTouchCrosshair()) {
        touchCrosshairRef.current?.hide();
      }
    }
  };

  /** Close the object-list panel on a pointer press outside it
   *  (the toggle button itself is excluded: its click toggles).
   *  The floating bar is excluded too: it edits the selection the
   *  list shows, so closing the list on every bar click would force
   *  a reopen after each edit. Canvas / toolbar presses still close. */
  useEffect(() => {
    if (!objectListOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (objectListPanelRef.current?.contains(e.target as Node)) return;
      if (objectListToggleRef.current?.contains(e.target as Node)) return;
      if (barRef.current?.contains(e.target as Node)) return;
      setObjectListOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [objectListOpen]);

  // Legend (OHLC + indicators + countdown) lives in the memoized
  // ChartLegend component (components/ChartLegend.tsx): hover updates
  // re-render only that subtree, never this whole component
  // (Phase 1 step 2b).

  return (
    <div
      ref={wrapperRef}
      data-cursor-mode={effectiveCursorMode}
      className="relative h-full w-full"
    >
      <div
        ref={containerRef}
        onClick={handleContainerClick}
        onContextMenu={handleContainerContextMenu}
        onPointerDown={onContainerPointerDown}
        onPointerUp={onContainerPointerUp}
        onPointerCancel={onContainerPointerCancel}
        onPointerMove={handleContainerPointerMove}
        onMouseLeave={() => {
          crosshair.clear();
          wrapperRef.current?.removeAttribute('data-resize-cursor');
        }}
        className="h-full w-full"
        // Chart background: klinecharts Styles has no background
        // field (the canvas is transparent), so it lives here.
        style={{ backgroundColor: appearance.background }}
        data-testid="chart-container"
      />
      {/* Stage D (parity pass): live zoom-drag rectangle (TV
          magnifier). pointer-events-none so it never intercepts a
          press; positioned in wrapper space, which coincides with
          the container's origin. */}
      {zoomRect !== null && (
        <div
          aria-hidden
          data-testid="zoom-rect"
          className="pointer-events-none absolute z-20 border border-sky-400 bg-sky-400/10"
          style={{
            left: Math.min(zoomRect.x1, zoomRect.x2),
            top: Math.min(zoomRect.y1, zoomRect.y2),
            width: Math.abs(zoomRect.x2 - zoomRect.x1),
            height: Math.abs(zoomRect.y2 - zoomRect.y1),
          }}
        />
      )}
      {/* TV tap-to-place hint bar (mobile only, driven by
          tapDrawHint): step count + hint text + trash cancel.
          Top centre, floating-bar styling; the legend owns the
          top-left and the gear row the top-right (desktop-only),
          so this corner is free on phones. */}
      {tapDrawHint !== null && (
        <div
          data-testid="tap-draw-hint"
          className="absolute left-1/2 top-2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-md border border-tv-border bg-tv-app/75 px-3 py-1.5 text-xs text-tv-text backdrop-blur-xl"
        >
          <span className="whitespace-nowrap font-medium">
            {tapDrawHint.continuous
              ? '拖曳繪製'
              : `點擊放置第 ${tapDrawHint.step} 點（共 ${tapDrawHint.totalPoints} 點）`}
          </span>
          <span className="whitespace-nowrap text-[#9598a1]">
            {tapDrawHint.continuous ? '放開即完成' : '點擊即可完成'}
          </span>
          <button
            type="button"
            aria-label="取消繪製"
            data-testid="tap-draw-cancel"
            onClick={cancelTapDraw}
            className="flex h-6 w-6 items-center justify-center rounded text-tv-text hover:bg-tv-active active:bg-tv-active"
          >
            {/* Trash icon (same 16px trash as the toolbar's
                BarTrashIcon); inlined, not a component — a second
                function component in this file switches on the
                react-hooks v7 rules for the whole file, which flag
                pre-existing patterns elsewhere in Chart. */}
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 6h18" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
          </button>
        </div>
      )}
      {/* Item 6 (TV 版面「浮水印」): a low-contrast DOM overlay
          with the symbol name, centred over the chart. klinecharts
          has no built-in watermark, so this is a plain div —
          pointer-events-none, never intercepts a press, and it sits
          under the legend / zoom rect (z-10). Empty custom text
          falls back to the current symbol. */}
      {appearance.watermarkShow && (
        <div
          aria-hidden
          data-testid="chart-watermark"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center overflow-hidden"
        >
          <span className="select-none whitespace-nowrap text-[11vw] font-bold tracking-wide text-tv-text-strong/[0.05] md:text-[84px]">
            {appearance.watermarkText.trim() || symbol}
          </span>
        </div>
      )}
      <ChartLegend
        symbol={symbol}
        interval={interval}
        source={source}
        indicators={indicators}
        loadError={loadError}
        getChart={getChart}
        subscribeHover={crosshair.subscribe}
        upColor={appearance.candleUpColor}
        downColor={appearance.candleDownColor}
        labelColor={appearance.axisTextColor}
        indicatorTick={indicatorTick}
        connectionStatus={connectionStatus}
        okxTransport={okxTransport}
      />
      {/* K-line replay controls (bottom centre while picking /
          playing — the entry point is the top Toolbar's 重播
          button since 2026-12-05 replay-music-player, so the
          bar renders nothing while idle). */}
      <ReplayBar
        replay={replay}
        picking={replayPicking}
        className="hidden md:flex"
        onCancelPick={() => setReplayPicking(false)}
        onConfirmPick={startReplayAtPick}
        onPlay={() => engineRef.current?.playReplay()}
        onPause={() => engineRef.current?.pauseReplay()}
        onStep={() => engineRef.current?.stepReplay()}
        onStepBack={() => engineRef.current?.stepBackReplay()}
        onSpeed={(ms) => engineRef.current?.setReplaySpeed(ms)}
      />
      {/* Chart actions (settings gear + object list toggle,
          Phase 2 Step 5, G-07/G-08): portaled into Toolbar's slot
          immediately left of 登出, so they render in the top bar
          while keeping Chart-local state (object-list count/open).
          Moved from this corner 2026-12-11 (Ryan) — the old
          absolute row is gone, no duplicate buttons remain.
          Desktop-only via the top bar itself (Toolbar renders
          inside `hidden md:block`); on mobile the entries live in
          the 分析中心. */}
      {topBarSlot &&
        createPortal(
          <>
            <button
              data-testid="chart-appearance-settings"
              title="圖表設定"
              aria-label="圖表設定"
              onClick={() => onOpenAppearanceSettingsRef.current?.()}
              className="flex h-7 w-7 items-center justify-center rounded text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
            >
              <BarGearIcon />
            </button>
            <button
              ref={objectListToggleRef}
              data-testid="object-list-toggle"
              title="物件清單"
              aria-label="物件清單"
              aria-expanded={objectListOpen}
              onClick={() => drawingController.toggleObjectList()}
              className="flex h-7 items-center gap-1.5 rounded px-2 text-xs text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 14 14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <line x1="2" y1="3.5" x2="12" y2="3.5" />
                <line x1="2" y1="7" x2="12" y2="7" />
                <line x1="2" y1="10.5" x2="12" y2="10.5" />
              </svg>
              物件清單
              {objectListItems.length > 0 && (
                <span className="rounded-full bg-tv-accent px-1.5 py-px text-[10px] font-semibold text-tv-text-strong">
                  {objectListItems.length}
                </span>
              )}
            </button>
          </>,
          topBarSlot,
        )}
      {objectListOpen && (
        <div ref={objectListPanelRef}>
          <ObjectList
            items={objectListItems}
            currentIntervalLabel={INTERVAL_LABELS[interval]}
            selectedId={selected?.id ?? null}
            checkedIds={objectListChecked}
            onRowClick={drawingController.handleListRowClick}
            onToggleCheck={drawingController.toggleListCheck}
            onToggleAll={() => drawingController.toggleAllChecked()}
            onToggleVisible={drawingController.toggleListVisible}
            onToggleLock={drawingController.toggleListLock}
            onDelete={drawingController.deleteListOverlay}
            onBatch={drawingController.batchListAction}
            onClose={() => setObjectListOpen(false)}
          />
        </div>
      )}
      {(loadError !== null || saveWarning !== null) && (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex flex-col items-center gap-1 px-2">
          {loadError !== null && (
            <div className="rounded-md border border-tv-down/50 bg-tv-app/95 px-3 py-2 text-xs leading-relaxed text-[#f5c6c6] shadow-lg">
              {loadError}
            </div>
          )}
          {saveWarning !== null && (
            <div
              data-testid="save-warning"
              className="rounded-md border border-tv-warn/50 bg-tv-app/95 px-3 py-2 text-xs leading-relaxed text-[#ffe082] shadow-lg"
            >
              {saveWarning}
            </div>
          )}
        </div>
      )}
      <DrawingSelectionToolbar
        ref={toolbarRef}
        selected={selected}
        barRef={barRef}
        barIgnoreClicksUntilRef={barIgnoreClicksUntilRef}
        onApplyEdit={drawingController.applyEdit}
        onDelete={drawingController.deleteSelected}
        onClone={drawingController.copySelected}
        onDeselect={drawingController.deselect}
        onOpenDialog={drawingController.openDialogFor}
        multiIds={multiIds}
        multiInfo={
          multiIds.length > 1
            ? (() => {
                // Aggregate state of the multi-selection, for the
                // bar's multi mode (null = single mode). The live
                // overlays are the authority for lock / visible.
                const chart = engineRef.current?.getChart() ?? null;
                if (!chart) return null;
                const states = multiIds
                  .map((id) => chart.getOverlays({ id })[0])
                  .filter((o) => o !== undefined);
                if (states.length === 0) return null;
                return {
                  count: states.length,
                  allLocked: states.every((o) => o.lock === true),
                  allVisible: states.every((o) => o.visible !== false),
                };
              })()
            : null
        }
        onMultiApplyEdit={(patch) =>
          drawingController.batchApplyEditMulti(multiIds, patch)
        }
        onMultiAlign={(mode) =>
          drawingController.batchAlignMulti(multiIds, mode)
        }
        onMultiDelete={() =>
          drawingController.batchDeleteMulti(multiIds)
        }
        onMultiClone={() => drawingController.batchCloneMulti(multiIds)}
        onMultiLock={(lock) =>
          drawingController.batchSetLockMulti(multiIds, lock)
        }
        onMultiVisible={(visible) =>
          drawingController.batchSetVisibleMulti(multiIds, visible)
        }
        onMultiDeselect={() => drawingController.deselect()}
        onOpacitySliderStart={() => {
          if (!sliderHistoryPushedRef.current) {
            sliderHistoryPushedRef.current = true;
            pushHistory();
          }
        }}
        onOpacitySliderEnd={() => {
          sliderHistoryPushedRef.current = false;
        }}
        loadTemplates={() => persistence.loadTemplates()}
        saveTemplates={(next) => persistence.saveTemplates(next)}
        loadTemplateDefaults={() => persistence.loadTemplateDefaults()}
        saveTemplateDefaults={(next) =>
          persistence.saveTemplateDefaults(next)
        }
        onTemplatesChange={setTemplates}
      />
      {contextMenu !== null && (
        <>
          {/* Transparent backdrop: swallows pointer/wheel events so
              the dismissing press can never pan the chart or select
              an overlay behind the menu. Right-clicking it repositions
              the menu instead of opening the browser menu. */}
          <div
            data-testid="chart-context-menu-backdrop"
            onPointerDown={() => contextMenuController.close()}
            onContextMenu={(e) => {
              e.preventDefault();
              contextMenuController.open(e.clientX, e.clientY);
            }}
            className="absolute inset-0 z-30"
            aria-hidden="true"
          />
          <ChartContextMenu
            menuRef={contextMenuController.menuRef}
            x={contextMenu.x}
            y={contextMenu.y}
            bounds={contextMenu.bounds}
            sections={[
              [
                {
                  id: 'copy-price',
                  label:
                    contextMenu.price !== null
                      ? `複製價格 ${formatPrice(contextMenu.price)}`
                      : '複製價格',
                  disabled: contextMenu.price === null,
                },
                {
                  id: 'copy-measure',
                  label: '複製測量結果',
                  disabled: !contextMenu.hasMeasure,
                },
                {
                  id: 'add-hline',
                  label: '加入水平線',
                  disabled: contextMenu.price === null,
                },
                {
                  id: 'add-vline',
                  label: '加入垂直線',
                  disabled: contextMenu.timestamp === null,
                },
                { id: 'reset-view', label: '重設圖表檢視' },
                {
                  id: 'chart-settings',
                  label: '圖表設定',
                },
              ],
              ...(contextMenu.selectedId !== null
                ? [
                    [
                      { id: 'edit', label: '編輯…' },
                      { id: 'copy', label: '複製' },
                      {
                        id: 'lock',
                        label: contextMenu.locked ? '解鎖' : '鎖定',
                      },
                      {
                        id: 'hide',
                        label: contextMenu.visible ? '隱藏' : '顯示',
                      },
                      { id: 'front', label: '移到前面' },
                      { id: 'back', label: '移到後面' },
                      { id: 'delete', label: '刪除', danger: true },
                    ] satisfies ContextMenuItem[],
                  ]
                : []),
            ]}
            onSelect={contextMenuController.select}
          />
        </>
      )}
      {dialogDraft !== null && selected !== null && (
        <OverlaySettingsDialog
          toolName={selected.name}
          initial={dialogDraft}
          bars={dialogBars}
          initialTab={dialogTab}
          onConfirm={drawingController.applyDialog}
          onClose={drawingController.closeDialog}
          onCopy={() => {
            drawingController.copySelected();
            drawingController.closeDialog();
          }}
          onBringToFront={() => {
            drawingController.bringToFront();
            drawingController.closeDialog();
          }}
          onSendToBack={() => {
            drawingController.sendToBack();
            drawingController.closeDialog();
          }}
          onDelete={() => {
            drawingController.deleteSelected();
            drawingController.closeDialog();
          }}
          templates={templates[selected.name] ?? []}
          onApplyTemplate={(name) => {
            const tpl = (templates[selected.name] ?? []).find(
              (t) => t.name === name,
            );
            if (!tpl) return;
            toolbarRef.current?.applyTemplate(tpl);
            drawingController.closeDialog();
          }}
        />
      )}
    </div>
  );
});

export default Chart;
export { DRAWING_TOOLS };
