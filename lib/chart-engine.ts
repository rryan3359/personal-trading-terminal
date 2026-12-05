/**
 * lib/chart-engine.ts — ChartEngine (MASTER TASK Phase 3 Step 8).
 *
 * Owns the klinecharts instance and everything that drives it: init /
 * dispose, overlay registration, styles, symbol / period, the
 * DataLoader (getBars / subscribeBar / unsubscribeBar), the Binance
 * live socket, crosshair subscription forwarding, ResizeObserver,
 * symbol / interval switching, chart type, indicators (including the
 * VOL overlay axis) and range fitting. Origin: inline in
 * components/Chart.tsx, moved verbatim except for the mechanical
 * identifier swaps listed below (Chart-owned state is reached only
 * through opts).
 *
 * Chart stays the composition root: it creates one engine in a ref
 * (init effect), forwards prop changes (setSymbolInterval /
 * setChartType / setIndicators), and owns everything the engine
 * reports back through opts callbacks — the load-error banner, the
 * last candle, drawing restore on init load, the old view's persist
 * + reset on symbol / interval change, and the legend indicator
 * tick. The engine never touches React state, controllers or the
 * store directly.
 *
 * Identifier swaps vs the inline original (mechanical, behaviour
 * unchanged):
 * - chartRef / socketRef / liveCallbackRef / initOkRef /
 *   loadEpochRef / lastTickReportRef -> engine-local variables.
 * - symbolRef / intervalRef -> opts.getSymbol() / opts.getInterval()
 *   (read live, so DataLoader closures always see the current view).
 * - chartType / indicators props -> opts.getChartType() /
 *   opts.getIndicators() (read by the no-arg setters).
 * - appearanceRef -> opts.initialAppearance (read once, at init).
 * - setLoadError / setLastKline -> opts.onLoadError / opts.onLastKline.
 * - drawingController.restoreDrawings() -> opts.onInitLoad().
 * - persistDrawings + history clear + deselect + clearDrawingId +
 *   mode exit + tool disarm -> opts.onSymbolIntervalChange(prev, next).
 * - setIndicatorTick bump -> opts.onIndicatorTick().
 * - suppressSaveRef -> opts.suppressSaveRef (the same ref object).
 * - onLastTickRef / onConnectionStatusRef -> opts.onLastTick /
 *   opts.onConnectionStatus.
 *
 * Deliberately NOT moved (stays in Chart, with its owner):
 * - useImperativeHandle's clearDrawings / undo / redo /
 *   openObjectList: drawing / history concerns owned by
 *   DrawingController / DrawingHistoryManager; only setRange /
 *   resetView delegate here (applyRange / resetView).
 * - The appearance effect: appearance is owned by the page and
 *   applied through engine.getChart().setStyles(...).
 * - onHistoryChange: no engine path reports a history change (the
 *   HistoryManager notifies Chart directly), so it is not an opt.
 */

import {
  dispose,
  init,
  type AxisCreateRangeCallback,
  type AxisRange,
  type Chart,
  type DataLoader,
  type KLineData,
  type Period,
  type YAxis,
} from 'klinecharts';
import type { DataSourceId, Interval, Kline } from '@/lib/types';
import { BinanceKlineSocket, type BinanceSocketStatus } from '@/lib/ws/binance';
import {
  DARK_STYLES,
  registerFibonacciRetracementOverlay,
  registerFibonacciToolsOverlays,
  registerGannOverlays,
  registerGeometryOverlays,
  registerHorizontalRayOverlay,
  registerLineToolsOverlays,
  registerMeasureOverlay,
  registerPatternOverlays,
  registerPitchforkOverlays,
  registerPositionOverlays,
  registerPredictionToolsOverlays,
  registerRectangleOverlay,
  registerReplayCursorOverlay,
  registerReplayPickLineOverlay,
  registerCrossLineOverlay,
  registerSimpleTagOverlay,
  registerTextAnnotationOverlay,
  type ReplayCursorExtendData,
  type ReplayPickLineExtendData,
} from '@/lib/chart-theme';
import { formatReplayTime } from '@/lib/replay-format';
import {
  INDICATOR_OPTIONS,
  INTERVAL_MS,
  RANGES,
  type ChartType,
  type RangeId,
} from '@/lib/chart-config';
import {
  buildAppearanceStyles,
  type AppearanceSettings,
} from '@/lib/chart-appearance';
import type { CrosshairController } from '@/lib/chart-crosshair';
import type { InteractionMode } from './chart-interaction-mode';

export interface ReplayState {
  active: boolean;
  playing: boolean;
  atEnd: boolean;
  speedMs: number;
  lastTs: number | null;
  /** A previous bar exists in this replay session (false at the
   *  start bar — 上一首 has nothing to step back to). */
  canStepBack: boolean;
}

export interface ChartEngineOptions {
  getSymbol: () => string;
  getInterval: () => Interval;
  /** Data source for this view ('binance' or 'yahoo'). */
  getSource: () => DataSourceId;
  getChartType: () => ChartType;
  getIndicators: () => string[];
  /** Appearance for the one-time init styles; later changes go through Chart's appearance effect. */
  initialAppearance: AppearanceSettings;
  crosshair: CrosshairController;
  onLastTick?: (atMs: number) => void;
  onConnectionStatus?: (status: BinanceSocketStatus) => void;
  /** Report an init-load failure (null clears it). Chart owns the banner state. */
  onLoadError: (message: string | null) => void;
  /** Last loaded / live candle for the legend. */
  onLastKline: (kline: KLineData | null) => void;
  /** Replay state updates (active / playing / atEnd / speed / lastTs). */
  onReplayState?: (s: ReplayState) => void;
  /** Called after a successful init load: restore the view's drawings. */
  onInitLoad: () => void;
  /**
   * Called when symbol/interval/source actually changes, before the new
   * load: persist the old view, clear per-view history, deselect,
   * cancel any in-progress draw, leave Drawing mode and disarm the tool.
   * `prev.source` is the OLD source — the old view's drawings must be
   * persisted under it (the new source is already in the refs by the
   * time this fires).
   */
  onSymbolIntervalChange: (
    prev: { symbol: string; interval: Interval; source: DataSourceId },
    next: { symbol: string; interval: Interval; source: DataSourceId },
  ) => void;
  /** Bumps after setIndicators (re)creates indicators (legend memo). */
  onIndicatorTick: () => void;
  /**
   * Suppress-save guard owned by Chart (persist guards); the engine
   * sets it around removeOverlay in the symbol/interval switch.
   */
  suppressSaveRef: { current: boolean };
  /**
   * Current interaction mode (Phase 1 state machine, owned by Chart).
   * The main-pane vertical pan reads it to tell a chart pan (Idle /
   * Selected) apart from an overlay drag (Moving / Resizing) or a
   * drawing in progress (Drawing): the library resolves the press —
   * and the mode transitions — synchronously in the pointerdown
   * dispatch, so the mode is settled by the first move event.
   */
  getInteractionMode: () => InteractionMode;
}

export interface ChartEngine {
  getChart: () => Chart | null;
  /** Apply a symbol/interval switch (first call only records the view). */
  setSymbolInterval: () => void;
  setChartType: () => void;
  setIndicators: () => void;
  applyRange: (range: RangeId) => void;
  resetView: () => void;
  /**
   * Stage D (parity pass): hold an absolute price range (Zoom-in
   * tool). The displayed range becomes exactly [realFrom, realTo]:
   * the manual range is expanded by the axis gap first, because
   * the createRange callback deflates it back by (1 + top +
   * bottom). Cleared by symbol/interval switches, axis
   * double-click and resetView, like any manual range.
   */
  setPriceRange: (realFrom: number, realTo: number) => void;
  /** K-line replay: start at a bar, play / pause / step / speed / stop. */
  startReplay: (ts: number) => void;
  playReplay: () => void;
  pauseReplay: () => void;
  stepReplay: () => void;
  /** Step BACK one bar (music-player 上一首）: re-truncate the chart
   *  to the previous bar. No-op at the start bar. Pauses playback. */
  stepBackReplay: () => void;
  setReplaySpeed: (ms: number) => void;
  stopReplay: () => void;
  /** Replay picking cursor (TV-style): show / move / hide the blue
   *  line, the last visible bar's timestamp, and the line's pixel x. */
  setPickLine: (ts: number | null) => void;
  getLastVisibleBarTs: () => number | null;
  getPickLineX: () => number | null;
  /** Tell the engine picking is active so its chart-pan tracker
   *  stands down (a drag during picking moves the pick line). */
  setReplayPickingActive: (active: boolean) => void;
  dispose: () => void;
}

const HISTORY_LIMIT = 500;

function periodFor(interval: Interval): Period {
  switch (interval) {
    case '1m':
      return { type: 'minute', span: 1 };
    case '3m':
      return { type: 'minute', span: 3 };
    case '5m':
      return { type: 'minute', span: 5 };
    case '15m':
      return { type: 'minute', span: 15 };
    case '30m':
      return { type: 'minute', span: 30 };
    case '1h':
      return { type: 'hour', span: 1 };
    case '2h':
      return { type: 'hour', span: 2 };
    case '4h':
      return { type: 'hour', span: 4 };
    case '6h':
      return { type: 'hour', span: 6 };
    case '12h':
      return { type: 'hour', span: 12 };
    case '1d':
      return { type: 'day', span: 1 };
    case '3d':
      return { type: 'day', span: 3 };
    case '1w':
      return { type: 'week', span: 1 };
    case '1M':
      return { type: 'month', span: 1 };
  }
}

function isMainPaneIndicator(name: string): boolean {
  return INDICATOR_OPTIONS.find((o) => o.id === name)?.mainPane ?? false;
}

// klinecharts 10.1.1 PaneIdConstants.CANDLE (index.esm.js:845).
// Main-pane indicators must be created with this paneId: createIndicator
// mints a fresh indicator_pane_* whenever paneId is absent
// (index.esm.js:15702), so a bare name always opens a new sub-pane.
const CANDLE_PANE_ID = 'candle_pane';

/**
 * VOL overlay axis. A bare `{ name: 'VOL', paneId: 'candle_pane' }`
 * does NOT work: the indicator shares the pane's default y-axis,
 * whose range is computed from the candles AND the indicator's
 * values — VOL's minValue 0 drags the range to [0, maxPrice] and
 * crushes the candles into a thin band at the top (verified by
 * screenshot 2026-11-26). So VOL gets its own y-axis in the candle
 * pane (no widget: no extra ticks on the right), with a stretched
 * range: the default range is [0, maxVisibleVolume] and scaling `to`
 * by VOL_AXIS_SCALE leaves bars + volume MAs in the bottom
 * 1/VOL_AXIS_SCALE of the pane, TradingView-style. gap is 0 on this
 * axis so the scale is exact (the default gap adds top 20% /
 * bottom 10% on top of the range). The axis is created/removed
 * together with the VOL indicator in the indicators effect below.
 */
const VOL_AXIS_ID = 'vol-axis';
const VOL_AXIS_SCALE = 5;
const volAxisCreateRange: AxisCreateRangeCallback = ({
  defaultRange,
}) => {
  const from = defaultRange.from;
  const to = defaultRange.to * VOL_AXIS_SCALE;
  return {
    from,
    to,
    range: to - from,
    realFrom: from,
    realTo: to,
    realRange: to - from,
    displayFrom: from,
    displayTo: to,
    displayRange: to - from,
  };
};

/**
 * Anchored price-axis drag zoom (Ryan 2026-11-27, item 7: "拉右邊價格
 * 軸的地方縮放 K 線會跑掉、怪怪的"). Two causes, both verified by CDP
 * probe (probe-axis-clean.mjs, 390px):
 *
 * 1. Hit area: the mobile floating drawing bar sits at the right edge
 *    (rect x∈[342,382], y∈[295,553]) over the price-axis widget
 *    (x∈[326,390], 64px wide), so a finger on the axis usually grabs
 *    the bar instead — the bar drags, the axis never sees the gesture.
 *    Fixed separately by moving the bar's default position to the
 *    left edge (TV-style, DrawingBar.tsx).
 *
 * 2. Zoom math: klinecharts' built-in axis drag
 *    (_processYAxisScalingEvent, index.esm.js) computes
 *    `scaleFactor = event.pageY / startPageY` — an absolute-coordinate
 *    ratio, not a drag distance — and `_zoomYAxis` scales the range
 *    symmetrically around the visible range CENTRE. Measured: the
 *    same 100px drag shrank the range to 68.75% at y=320→220 but only
 *    83.33% at y=600→500, and the price under the finger moved
 *    (60583.29 → 60555.40). The candle under the finger jumps away:
 *    that is the "runs away".
 *
 * Fix (public API only, no klinecharts internals): the engine turns
 * off the built-in axis scaling for the price axis
 * (`scrollZoomEnabled: false`) and installs its own `createRange`
 * callback, which returns a held manual range when one exists and
 * the auto-fit defaultRange otherwise. Axis drags (mouse + touch)
 * and wheel events starting on the axis widget are intercepted on
 * `window` in the capture phase — before klinecharts' own container
 * listeners — and drive an ANCHORED zoom: the price under the
 * finger stays at the same pixel, and the scale factor depends only
 * on the drag distance (`exp(dy / 300)`), never on the absolute
 * screen position. Double-clicking the axis clears the manual range
 * (auto-fit resumes, TV behaviour); so do symbol/interval switches
 * and 重設檢視. Main-pane pinch (time zoom) is untouched — only
 * gestures starting on the axis are intercepted, and only when the
 * event target is a canvas inside the chart container (overlay
 * buttons / sheets are siblings, never intercepted).
 *
 * The price axis id is generated per chart creation
 * (`yAxis_<ts>_1`, verified by probe-axis-id.mjs), so it is
 * discovered at runtime via getYAxes (the axis that is not the VOL
 * axis), never hardcoded. `overrideYAxis` without a `name` change
 * does not recreate the axis widget (createOrOverrideYAxis only
 * recreates when the name changes), it just merges + lays out —
 * safe to call once per animation frame during a drag.
 */
const AXIS_DRAG_SCALE_PX = 300; // e-fold drag distance: 300px = ~2.72x
const AXIS_WHEEL_SCALE_PX = 600; // one 120-deltaY wheel notch = ~1.22x
const AXIS_SCALE_MIN = 0.05;
const AXIS_SCALE_MAX = 20;

/**
 * Range the context menu's 重設圖表檢視 restores. No default-range
 * constant exists in the codebase (page starts with activeRange null
 * and never calls setRange on mount); 1M is the middle preset —
 * change this one line to retarget the reset.
 */
const DEFAULT_RESET_RANGE: RangeId = '1M';

/** Engine with no chart (init failed): every method is a no-op, exactly
 *  as the old init effect's early return left Chart (chartRef null, no
 *  cleanup registered, every later effect guarding on a null chart). */
const NULL_ENGINE: ChartEngine = {
  getChart: () => null,
  setSymbolInterval: () => {},
  setChartType: () => {},
  setIndicators: () => {},
  applyRange: () => {},
  resetView: () => {},
  setPriceRange: () => {},
  startReplay: () => {},
  playReplay: () => {},
  pauseReplay: () => {},
  stepReplay: () => {},
  stepBackReplay: () => {},
  setReplaySpeed: () => {},
  stopReplay: () => {},
  setPickLine: () => {},
  getLastVisibleBarTs: () => null,
  getPickLineX: () => null,
  setReplayPickingActive: () => {},
  dispose: () => {},
};

export function createChartEngine(
  container: HTMLDivElement,
  opts: ChartEngineOptions,
): ChartEngine {
  /** Live socket for the current view (null while unsubscribed). */
  let socket: BinanceKlineSocket | null = null;
  /** Yahoo live-poll timer (null while unsubscribed / non-Yahoo). */
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let liveCallback: ((data: KLineData) => void) | null = null;
  /** Whether the last init load delivered data (gates the live socket). */
  let initOk = true;
  /**
   * Data-load generation. Incremented once per symbol/interval switch
   * (and once at first load); each getBars captures the epoch at fetch
   * start and drops its response if a newer generation has begun, so a
   * late response from the old symbol/interval can never overwrite the
   * new one. F3 fix.
   */
  let loadEpoch = 0;
  /** K-line replay state (null cursor = replay off / live mode). */
  let replayCursor: number | null = null;
  let replayLastTs: number | null = null;
  let replayBuffer: KLineData[] = [];
  let replayEnded = false;
  let replayFetching = false;
  let replayTimer: ReturnType<typeof setInterval> | null = null;
  let replaySpeedMs = 1000;
  let replayGen = 0;
  /** Step-back stash (2026-12-05 replay-music-player): the chart's
   *  own data minus its last bar, plus the removed bar. klinecharts
   *  v10 has no API to remove a bar, so step-back re-runs the init
   *  load and the getBars fast-path below serves this stash instead
   *  of fetching. Consumed exactly once, synchronously, in getBars;
   *  cleared by resetReplayState. */
  let replayStepBackStash: {
    list: KLineData[];
    removed: KLineData;
  } | null = null;
  /** Right-space budget for replay (2026-12-05 replay-music-player):
   *  compensateReplayScroll absorbs each appended bar by shrinking
   *  the offset, but the init load only leaves ~80px (8 bars) of
   *  right space — after ~8 net forward steps the offset hits 0 and
   *  the "fixed" start line starts drifting left one barSpace per
   *  step (probe D4: 771 -> 761 after 10 net steps). Seed a large
   *  right margin once per replay session (half the chart width, so
   *  the start bar sits mid-chart like TV) so the line stays fixed
   *  for dozens of bars. Reset by resetReplayState. */
  let replayOffsetSeeded = false;
  /** Live right offset saved at replay start (2026-12-05
   *  replay-exit-offset): seedReplayOffset() sets a half-width right
   *  margin when a replay session starts, and the live init load
   *  after the session ends does NOT reset it — klinecharts only
   *  assigns _offsetRightDistance in the constructor and in
   *  setOffsetRightDistance, so the seeded margin survives the live
   *  reload and the latest bar sat mid-chart (~48% across) with
   *  empty space right after 退出重播. startReplay saves the live
   *  offset here; resetReplayState restores it when a session ends.
   *  Stored as a PIXEL distance (not a bar count): getOffsetRightDistance
   *  is exact when the count is >= 0, but it clamps a NEGATIVE count
   *  to 0 — and the mobile live view naturally sits at a negative
   *  count (~-7.5 bars: the last bar sits ~7 bars past the pane's
   *  right edge, probe 2026-12-05). So when the offset reads 0, the
   *  count is derived from the visible range instead
   *  (realTo - dataCount - 0.5, the true count rounded to the nearest
   *  half-bar) and a negative derived count is saved as a negative
   *  distance, which setOffsetRightDistance accepts (no clamping
   *  under the bar_count scroll-limit role). Null = no session. */
  let replayPreOffset: number | null = null;
  /** Pending post-exit view restore (2026-12-05 replay-exit-offset-fix2).
   *  resetReplayState restores the pre-replay right offset
   *  synchronously, but the live reload that follows re-applies the
   *  library's stored offset inside _addData('init') — and on the
   *  live site that restore proved unreliable (2026-12-05 15:53
   *  verification: first exit restored only after ~3s, second never
   *  restored in 18s, although the local probe could not reproduce
   *  it under slow fetch / WS-via-proxy / rapid pause-exit / two
   *  sessions / 1500px / 29-overlay storm — the app-side write
   *  sequence traced clean, so the clobber is a live-only writer
   *  the probe cannot see). So the restore is ALSO applied here,
   *  after the init load's data + drawings are in place, as the
   *  last offset write of the exit sequence, with a read-back
   *  check. Set only by resetReplayState's restore branch;
   *  cleared once applied or when a new replay starts. Never
   *  applied while a replay is active (the seeded offset owns the
   *  view then). */
  let pendingExitRestore: number | null = null;
  /** Apply pendingExitRestore as the last offset write after an init
   *  load (see above). No-op when nothing is pending, while a
   *  replay is active, or before the chart exists. The read-back
   *  re-apply covers a clobber landing between the write and the
   *  read; the read-back uses the derived count (realTo - dataCount
   *  - 0.5) because getOffsetRightDistance clamps negatives to 0
   *  and cannot verify a negative — mobile — target. */
  const applyPendingExitRestore = () => {
    if (pendingExitRestore === null || replayCursor !== null || !chart) return;
    const target = pendingExitRestore;
    pendingExitRestore = null;
    chart.setOffsetRightDistance(target);
    // Read-back: getOffsetRightDistance() clamps negatives to 0, so
    // it cannot verify a negative (mobile) target — compare the
    // derived count instead (realTo - dataCount - 0.5, the same
    // derivation startReplay uses to save a negative offset).
    // One repair pass if it still differs by more than a bar.
    const barSpace = chart.getBarSpace().bar;
    if (barSpace > 0) {
      const range = chart.getVisibleRange();
      const derived = range.realTo - chart.getDataList().length - 0.5;
      if (Math.abs(derived - target / barSpace) > 1) {
        chart.setOffsetRightDistance(target);
      }
    }
  };
  /** Replay picking is active (Chart owns the flag): the blue pick
   *  line is showing and the user is dragging / tapping it into
   *  place. While set, the engine's chart-pan tracker must not start
   *  (or continue) a pan — a mouse drag during picking is a LINE
   *  drag, not a chart pan. Without this, the window-level
   *  onChartPanPointerDown (registered at mount, so it fires before
   *  Chart's container-level stopPropagation) pans the chart under
   *  the drag and the line overshoots (2026-12-05 probe: the line
   *  landed at x=74 for a drag to x=342). Touch was unaffected: the
   *  library's pointerdown sets the mode to Moving, which cancels
   *  the engine pan; mouse never gets that mode. */
  let replayPickingActive = false;
  const setReplayPickingActive = (active: boolean) => {
    replayPickingActive = active;
  };
  const emitReplay = () =>
    opts.onReplayState?.({
      active: replayCursor !== null,
      playing: replayTimer !== null,
      atEnd: replayEnded && replayBuffer.length === 0,
      speedMs: replaySpeedMs,
      lastTs: replayLastTs,
      canStepBack:
        replayCursor !== null &&
        replayLastTs !== null &&
        replayLastTs !== replayCursor,
    });
  /** TV-style replay marker (2026-12-05 replay-line-tv): a FIXED blue
   *  vertical line at the replay START bar (`replayCursor`), a blue
   *  `重播：週五 2026-12-04 20:05` pill on the time axis (the start
   *  time), and a scissors glyph that follows the crosshair (else the
   *  last replay bar's close). One custom `replayCursor` overlay
   *  (registered in lib/chart-theme.ts), NOT a drawing — never
   *  persisted, never selectable (`lock: true`), never in the object
   *  list / undo history. Created once after the init load (the
   *  restoreDrawings wipe removes all overlays, so it is (re)created
   *  AFTER onInitLoad, never before) and never moved; a symbol /
   *  interval switch removes it via resetReplayState. */
  let replayCursorOverlayId: string | null = null;
  /** Close of the last replayed bar (the frontier) — the scissors
   *  fallback when there is no crosshair. */
  let replayLastClose: number | null = null;
  /** Crosshair's price while it is over the main pane, else null. */
  let replayCrosshairValue: number | null = null;
  /** Fixed label text for the session (the start bar's time). */
  let replayLabelText = '';
  /** Latest crosshair event awaiting the coalesced scissors update. */
  let pendingReplayCrosshair: unknown = undefined;
  /** Last scissors pixel y (dedup: skip the overlay update when the
   *  glyph would land on the same row). */
  let lastScissorsPixelY: number | null = null;
  /** Pending rAF for a coalesced scissors update. */
  let replayScissorsRaf = 0;
  const removeReplayCursorLine = () => {
    if (replayScissorsRaf !== 0) {
      cancelAnimationFrame(replayScissorsRaf);
      replayScissorsRaf = 0;
    }
    pendingReplayCrosshair = undefined;
    if (replayCursorOverlayId === null || !chart) return;
    chart.removeOverlay({ id: replayCursorOverlayId });
    replayCursorOverlayId = null;
    lastScissorsPixelY = null;
  };
  /** TV-style picking cursor (2026-12-05 replay-pick-drag): a blue
   *  vertical line with a blue-circle handle at the top, at the
   *  candidate start bar, over the FULL chart (no truncation while
   *  picking). One custom `replayPickLine` overlay (registered in
   *  lib/chart-theme.ts), NOT a drawing — never persisted, never
   *  selectable (`lock: true`), never in the object list / undo
   *  history. Owned by Chart's picking state (setPickLine(null) on
   *  confirm / cancel / symbol change); resetReplayState also removes
   *  it so it never survives into playback. */
  let pickLineOverlayId: string | null = null;
  let pickLineTs: number | null = null;
  /** Price the handle sits at (top of the candle pane), computed once
   *  per picking session; null until computed. */
  let pickHandleValue: number | null = null;
  const removePickLine = () => {
    pickLineTs = null;
    pickHandleValue = null;
    if (pickLineOverlayId === null || !chart) return;
    chart.removeOverlay({ id: pickLineOverlayId });
    pickLineOverlayId = null;
  };
  /** Price at ~16px from the top of the candle pane (the handle's
   *  row). Fallback: the last bar's close. Null when there is no
   *  data. */
  const computePickHandleValue = (): number | null => {
    if (!chart) return null;
    try {
      const p = chart.convertFromPixel([{ x: 0, y: 16 }], {
        paneId: 'candle_pane',
        absolute: true,
      });
      const pt = Array.isArray(p) ? p[0] : p;
      const v = pt?.value;
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    } catch {
      // Fall through to the last-close fallback.
    }
    const list = chart.getDataList();
    const last = list[list.length - 1];
    return last?.close ?? null;
  };
  /** Show / move / hide the picking line. Null hides it. */
  const setPickLine = (ts: number | null) => {
    if (ts === null) {
      removePickLine();
      return;
    }
    if (!chart) return;
    if (pickHandleValue === null) {
      pickHandleValue = computePickHandleValue();
    }
    if (pickHandleValue === null) return;
    pickLineTs = ts;
    const ext: ReplayPickLineExtendData = { handleValue: pickHandleValue };
    if (pickLineOverlayId !== null) {
      chart.overrideOverlay({
        id: pickLineOverlayId,
        points: [{ timestamp: ts, value: pickHandleValue }],
        extendData: ext,
      });
      return;
    }
    const created = chart.createOverlay({
      name: 'replayPickLine',
      points: [{ timestamp: ts, value: pickHandleValue }],
      extendData: ext,
      lock: true,
      visible: true,
      groupId: 'ptt-replay-pick',
      styles: {
        line: { color: '#2962ff', size: 1 },
        point: {
          color: 'transparent',
          borderColor: 'transparent',
          radius: 0,
          activeColor: 'transparent',
          activeBorderColor: 'transparent',
        },
      },
    });
    pickLineOverlayId = Array.isArray(created) ? created[0] : created;
  };
  /** Timestamp of the last visible bar (the pick line's initial
   *  position, like TV). Null when there is no data. */
  const getLastVisibleBarTs = (): number | null => {
    if (!chart) return null;
    const list = chart.getDataList();
    if (list.length === 0) return null;
    const range = chart.getVisibleRange();
    const idx = Math.min(
      list.length - 1,
      Math.max(0, Math.floor(range.realTo)),
    );
    return list[idx]?.timestamp ?? null;
  };
  /** Container-relative pixel x of the pick line (for Chart's drag
   *  hit-test). Null when there is no line. */
  const getPickLineX = (): number | null => {
    if (!chart || pickLineTs === null || pickHandleValue === null)
      return null;
    try {
      const coord = chart.convertToPixel({
        timestamp: pickLineTs,
        value: pickHandleValue,
      });
      const c = Array.isArray(coord) ? coord[0] : coord;
      const x = c?.x;
      return typeof x === 'number' && Number.isFinite(x) ? x : null;
    } catch {
      return null;
    }
  };
  /** Push the current scissors price into the overlay (deduped on the
   *  pixel row). The price is the crosshair's while it is over the
   *  main pane, else the last replay bar's close. */
  const syncReplayScissors = () => {
    if (replayCursorOverlayId === null || !chart) return;
    // The controller's last point is null exactly when the mouse is
    // off the chart (its clear() runs on container mouseleave, which
    // the onCrosshairChange action never fires for). Consult it here
    // so a stale crosshair price never survives a leave — e.g. when
    // the hover was already null over the empty right space and
    // clear() therefore publishes nothing to the hover subscriber.
    const offChart = opts.crosshair.getLastPoint() === null;
    const value =
      !offChart && replayCrosshairValue !== null
        ? replayCrosshairValue
        : replayLastClose;
    if (value === null || !Number.isFinite(value)) return;
    const coord = chart.convertToPixel({ value });
    const c = Array.isArray(coord) ? coord[0] : coord;
    const y = c?.y;
    if (typeof y !== 'number' || !Number.isFinite(y)) return;
    if (y === lastScissorsPixelY) return;
    lastScissorsPixelY = y;
    const ext: ReplayCursorExtendData = {
      labelText: replayLabelText,
      scissorsValue: value,
    };
    chart.overrideOverlay({ id: replayCursorOverlayId, extendData: ext });
  };
  /** Keep the replay line's PIXEL x fixed (TV behaviour). Appending a
   *  bar auto-scrolls the chart: the visible range slides right one
   *  bar, so the start bar's x drops by one barSpace (the x of a bar
   *  is totalBarSpace - (dataCount + count - dataIndex - 0.5) *
   *  barSpace, and the append raises dataCount by 1 while count —
   *  offset / barSpace — is unchanged). Absorb the new bar into the
   *  empty right space instead: shrink the offset right distance by
   *  one barSpace, which drops count by 1 and slides the range back.
   *  Once the empty space is exhausted (offset < barSpace) the chart
   *  scrolls normally — TV does the same once its right margin is
   *  full. Only runs during replay. */
  const compensateReplayScroll = () => {
    if (replayCursor === null || !chart) return;
    const barSpace = chart.getBarSpace().bar;
    const offset = chart.getOffsetRightDistance();
    if (barSpace > 0 && offset >= barSpace) {
      chart.setOffsetRightDistance(offset - barSpace);
    }
  };
  /** Seed the replay right-space budget once per session (see
   *  replayOffsetSeeded): put the start bar ~mid-chart so dozens
   *  of appended bars fit in the empty right space before
   *  compensateReplayScroll runs out of offset. Rounded to a whole
   *  number of bars so the offset/count stays integral (the
   *  library rounds the visible range, and a fractional count can
   *  land a bar half a space off). Only runs on the fresh replay
   *  init load — the step-back fast-path never reaches here, and
   *  resetReplayState clears the flag. */
  const seedReplayOffset = () => {
    if (replayCursor === null || replayOffsetSeeded || !chart) return;
    const size = chart.getSize();
    const barSpace = chart.getBarSpace().bar;
    if (!size || size.width <= 0 || barSpace <= 0) return;
    replayOffsetSeeded = true;
    const bars = Math.max(1, Math.round(size.width * 0.5 / barSpace));
    chart.setOffsetRightDistance(bars * barSpace);
  };
  /** Create the marker once, anchored to the START bar. */
  const createReplayCursorLine = (startClose: number) => {
    if (replayCursor === null || !chart) return;
    replayLabelText = formatReplayTime(replayCursor);
    replayLastClose = startClose;
    replayCrosshairValue = null;
    lastScissorsPixelY = null;
    const ext: ReplayCursorExtendData = {
      labelText: replayLabelText,
      scissorsValue: startClose,
    };
    const created = chart.createOverlay({
      name: 'replayCursor',
      points: [{ timestamp: replayCursor, value: startClose }],
      extendData: ext,
      lock: true,
      visible: true,
      groupId: 'ptt-replay-cursor',
      styles: {
        line: { color: '#2962ff', size: 1 },
        point: {
          color: 'transparent',
          borderColor: 'transparent',
          radius: 0,
          activeColor: 'transparent',
          activeBorderColor: 'transparent',
        },
      },
    });
    replayCursorOverlayId = Array.isArray(created) ? created[0] : created;
    // Seed the dedup with the created glyph's row so the first
    // crosshair move does not re-push the same position.
    if (replayCursorOverlayId !== null) {
      const coord = chart.convertToPixel({ value: startClose });
      const c = Array.isArray(coord) ? coord[0] : coord;
      const y = c?.y;
      lastScissorsPixelY =
        typeof y === 'number' && Number.isFinite(y) ? y : null;
    }
  };
  /** Crosshair handler for the scissors (a second `onCrosshairChange`
   *  subscriber next to the CrosshairController's — `subscribeAction`
   *  supports several callbacks per action type). rAF-coalesced: the
   *  crosshair fires at 60-125 Hz and the overlay update is a pane
   *  redraw, so at most one per frame; the pending event always holds
   *  the latest crosshair position. */
  const handleReplayCrosshair = (data?: unknown) => {
    if (replayCursor === null || !chart) return;
    pendingReplayCrosshair = data;
    if (replayScissorsRaf !== 0) return;
    replayScissorsRaf = requestAnimationFrame(() => {
      replayScissorsRaf = 0;
      const cross = pendingReplayCrosshair as
        | { x?: number; y?: number; paneId?: string }
        | undefined;
      pendingReplayCrosshair = undefined;
      if (replayCursor === null || !chart) return;
      if (cross?.x === undefined || cross?.y === undefined) {
        // Crosshair left the chart — fall back to the frontier close.
        replayCrosshairValue = null;
        syncReplayScissors();
        return;
      }
      // Only the main pane's crosshair is a price; the volume pane's
      // y is a volume, not a price.
      if (cross.paneId !== undefined && cross.paneId !== 'candle_pane') {
        replayCrosshairValue = null;
        syncReplayScissors();
        return;
      }
      const point = chart.convertFromPixel(
        [{ x: cross.x, y: cross.y }],
        cross.paneId ? { paneId: cross.paneId } : undefined,
      );
      const p = Array.isArray(point) ? point[0] : point;
      if (typeof p?.value === 'number' && Number.isFinite(p.value)) {
        replayCrosshairValue = p.value;
        syncReplayScissors();
      }
    });
  };
  /** The container's onMouseLeave clears the CrosshairController
   *  directly (components/Chart.tsx) — klinecharts never fires the
   *  onCrosshairChange action for a leave, so handleReplayCrosshair
   *  above never learns the mouse left and the scissors would keep
   *  its last price. The controller publishes a null hover on clear,
   *  so subscribe to it: a null hover means off-chart, fall back to
   *  the frontier close. Non-null hovers are ignored — the action
   *  handler already set the price for those. (syncReplayScissors
   *  also consults getLastPoint(), which covers the case where the
   *  hover was already null over the empty right space and clear()
   *  therefore publishes nothing.) */
  const handleReplayHover: Parameters<CrosshairController['subscribe']>[0] = (
    target,
  ) => {
    if (replayCursor === null || !chart) return;
    if (target.kline === null && target.index === null) {
      if (replayCrosshairValue !== null) {
        replayCrosshairValue = null;
        syncReplayScissors();
      }
    }
  };
  /** Last time onLastTick was reported (throttle: at most once a second). */
  let lastTickReport = 0;
  /** Last applied symbol/interval/source (first setSymbolInterval call only records it). */
  let prevSymbolInterval: {
    symbol: string;
    interval: Interval;
    source: DataSourceId;
  } | null = null;
  let disposed = false;
  let resizeObserver: ResizeObserver | null = null;
  /**
   * Anchored price-axis zoom (item 7): manual price range held by the
   * price axis' createRange callback (null = auto-fit). Written by
   * axis drags / wheel, cleared by symbol/interval switches,
   * double-click on the axis and resetView.
   */
  let manualPriceRange: AxisRange | null = null;
  /** In-flight anchored axis drag, or null. */
  let axisDrag: {
    startY: number;
    anchorPrice: number;
    baseRange: AxisRange;
    paneHeight: number;
    containerTop: number;
    moved: boolean;
  } | null = null;
  /** Pending rAF for the per-frame price-axis layout during a drag. */
  let axisDragApplyRaf = 0;

  registerRectangleOverlay();
  registerHorizontalRayOverlay();
  registerCrossLineOverlay();
  registerLineToolsOverlays();
  registerPredictionToolsOverlays();
  registerFibonacciRetracementOverlay();
  registerFibonacciToolsOverlays();
  registerPitchforkOverlays();
  registerGannOverlays();
  registerPatternOverlays();
  registerMeasureOverlay();
  registerTextAnnotationOverlay();
  registerSimpleTagOverlay();
  registerReplayCursorOverlay();
  registerReplayPickLineOverlay();
  registerGeometryOverlays();
  registerPositionOverlays();

  // Appearance styles layer on top of DARK_STYLES: the overlay
  // styles (point/line/rect) still come from DARK_STYLES, the rest
  // from the user's appearance (defaults = the DARK_STYLES look).
  let chart: Chart | null = init(container, {
    styles: {
      ...DARK_STYLES,
      ...buildAppearanceStyles(opts.initialAppearance),
    },
  });
  if (!chart) return NULL_ENGINE;

  // The top-left legend is the only OHLC readout: the built-in
  // tooltip draws its own line at the same spot and the two overlap
  // (screenshot 2026-11-24). Hide it entirely; the legend follows
  // the crosshair instead (subscribed below).
  chart.setStyles({ candle: { tooltip: { showRule: 'none' } } });
  // Same for indicator tooltips: the HTML legend already shows
  // every indicator's values (read from the same computed results,
  // following the crosshair), while the built-in tooltips duplicate
  // them at each pane's top-left and overlap the legend — e.g. the
  // MA60 value ghosting over the OHLC row (Ryan's screenshots
  // 2026-11-26). This also covers the VOL tooltip, which would
  // otherwise land in the candle pane now that VOL is overlaid
  // there. Sub-pane (RSI/MACD) values stay visible via the legend.
  chart.setStyles({ indicator: { tooltip: { showRule: 'none' } } });

  // Legend follows the crosshair (TradingView behaviour): while the
  // mouse hovers a candle the legend shows that candle; when the
  // mouse leaves it falls back to the last candle. Note the action
  // payload is only { x, y, paneId } (no kLineData despite the
  // Crosshair type), so the hovered candle is resolved through
  // convertFromPixel -> dataIndex into the loaded list. Publishing
  // is rAF-throttled with same-target dedup (see CrosshairController
  // in lib/chart-crosshair.ts): a 60-125 Hz mouse must not
  // re-render Chart once per event.
  chart.subscribeAction(
    'onCrosshairChange',
    opts.crosshair.handleCrosshairChange,
  );
  // The replay scissors follows the crosshair (a second subscriber;
  // subscribeAction supports several callbacks per action type).
  chart.subscribeAction('onCrosshairChange', handleReplayCrosshair);
  // The controller's null-hover publish is the only mouseleave signal
  // (see handleReplayHover); unsubscribed in disposeEngine.
  const unsubscribeReplayHover = opts.crosshair.subscribe(handleReplayHover);

  // Debug handle for browser-console inspection
  // (e.g. __pttChart.getOverlays(), __pttChart.getVisibleRange()).
  (window as unknown as { __pttChart?: Chart }).__pttChart = chart;

  chart.setZoomEnabled(true);
  chart.setScrollEnabled(true);

  // ---- Anchored price-axis drag zoom (item 7) ----
  /** The price axis: every y-axis in the candle pane except VOL. */
  const getPriceAxis = (): YAxis | null => {
    if (!chart) return null;
    return (
      chart
        .getYAxes({ paneId: CANDLE_PANE_ID })
        .find((a) => a.id !== VOL_AXIS_ID) ?? null
    );
  };
  /**
   * Axis gap rates (top / bottom) as fractions of the displayed
   * range. The public YAxis type does not declare `gap`; the runtime
   * axis carries it (YAxisImp.override merges it). Fall back to the
   * measured defaults (top 0.2 / bottom 0.1) if unreadable. Shared by
   * priceAxisCreateRange (deflate) and setPriceRange (inflate).
   */
  const axisGapRates = (): { top: number; bottom: number } => {
    const axis = getPriceAxis();
    const gap = (
      axis as unknown as {
        gap?: { top?: number; bottom?: number };
      } | null
    )?.gap;
    const H = chart?.getSize(CANDLE_PANE_ID)?.height ?? 0;
    let top = gap?.top ?? 0.2;
    let bottom = gap?.bottom ?? 0.1;
    if (top >= 1 && H > 0) top /= H;
    if (bottom >= 1 && H > 0) bottom /= H;
    return { top, bottom };
  };
  /** Price-axis range override: manual range when one is held, else auto-fit.
   *  NOTE: createRangeImp expands whatever this returns by the axis
   *  gap (default top 20% / bottom 10% of the range, index.esm.js),
   *  so a held manual range is deflated by (1 + top + bottom) here —
   *  otherwise the gap would re-expand it on every layout and the
   *  anchor price would drift (verified by probe-axis-install.mjs:
   *  a 1145.9 range came back as 1489.69 = ×1.3). Auto-fit
   *  (manualPriceRange null) returns defaultRange untouched, so the
   *  default view keeps its gap exactly as before. */
  const priceAxisCreateRange: AxisCreateRangeCallback = ({
    defaultRange,
  }) => {
    if (manualPriceRange === null) return defaultRange;
    const axis = getPriceAxis();
    const { top: topRate, bottom: bottomRate } = axisGapRates();
    const R = manualPriceRange.realTo - manualPriceRange.realFrom;
    const Rret = R / (1 + topRate + bottomRate);
    const realToRet = manualPriceRange.realTo - topRate * Rret;
    const realFromRet = realToRet - Rret;
    const from = axis
      ? axis.realValueToValue(realFromRet, { range: manualPriceRange })
      : realFromRet;
    const to = axis
      ? axis.realValueToValue(realToRet, { range: manualPriceRange })
      : realToRet;
    const displayFrom = axis
      ? axis.realValueToDisplayValue(realFromRet, {
          range: manualPriceRange,
        })
      : realFromRet;
    const displayTo = axis
      ? axis.realValueToDisplayValue(realToRet, { range: manualPriceRange })
      : realToRet;
    return {
      from,
      to,
      range: to - from,
      realFrom: realFromRet,
      realTo: realToRet,
      realRange: Rret,
      displayFrom,
      displayTo,
      displayRange: displayTo - displayFrom,
    };
  };
  /** Push the held (or cleared) manual range through a layout. */
  const applyPriceAxisRange = () => {
    if (!chart) return;
    const axis = getPriceAxis();
    if (!axis || !axis.id) return;
    chart.overrideYAxis({
      id: axis.id,
      paneId: CANDLE_PANE_ID,
      createRange: priceAxisCreateRange,
    });
  };
  /**
   * Stage D (parity pass): hold an absolute price range (Zoom-in
   * tool). The inverse of priceAxisCreateRange's deflation: the
   * displayed range must come out as exactly [realFrom, realTo],
   * so the held manual range is expanded by the axis gap first
   * (top above, bottom below). Built the same way anchoredRangeFrom
   * builds its range (value -> real -> display conversions with the
   * current range as base).
   */
  const setPriceRange = (realFrom: number, realTo: number): void => {
    cancelChartFling();
    if (!chart) return;
    const axis = getPriceAxis();
    if (!axis) return;
    const delta = realTo - realFrom;
    if (!(delta > 0) || !Number.isFinite(delta)) return;
    const { top, bottom } = axisGapRates();
    const base = axis.getRange();
    const heldRealFrom = realFrom - bottom * delta;
    const heldRealTo = realTo + top * delta;
    const from = axis.realValueToValue(heldRealFrom, { range: base });
    const to = axis.realValueToValue(heldRealTo, { range: base });
    const displayFrom = axis.realValueToDisplayValue(heldRealFrom, {
      range: base,
    });
    const displayTo = axis.realValueToDisplayValue(heldRealTo, {
      range: base,
    });
    manualPriceRange = {
      from,
      to,
      range: to - from,
      realFrom: heldRealFrom,
      realTo: heldRealTo,
      realRange: heldRealTo - heldRealFrom,
      displayFrom,
      displayTo,
      displayRange: displayTo - displayFrom,
    };
    applyPriceAxisRange();
  };
  /** rAF-throttled apply: a 60-120 Hz pointer must not re-layout per event. */
  const schedulePriceAxisApply = () => {
    if (axisDragApplyRaf !== 0) return;
    axisDragApplyRaf = requestAnimationFrame(() => {
      axisDragApplyRaf = 0;
      applyPriceAxisRange();
    });
  };
  /**
   * Anchored range: same total range as klinecharts' zoom (base.range
   * × scale) but centred so `anchor` stays at pixel `anchorY`
   * (pane-relative) instead of around the range centre. Built the
   * same way `_zoomYAxis` builds its range (value → real → display
   * conversions with the base range as params).
   */
  const anchoredRangeFrom = (
    axis: YAxis,
    base: AxisRange,
    anchor: number,
    anchorY: number,
    paneHeight: number,
    scale: number,
  ): AxisRange | null => {
    const s = Math.min(
      AXIS_SCALE_MAX,
      Math.max(AXIS_SCALE_MIN, scale),
    );
    const R = base.range * s;
    if (!Number.isFinite(R) || R <= 0 || paneHeight <= 0) return null;
    const toPrime = anchor + (anchorY / paneHeight) * R;
    const fromPrime = toPrime - R;
    const realFrom = axis.valueToRealValue(fromPrime, { range: base });
    const realTo = axis.valueToRealValue(toPrime, { range: base });
    const displayFrom = axis.realValueToDisplayValue(realFrom, {
      range: base,
    });
    const displayTo = axis.realValueToDisplayValue(realTo, {
      range: base,
    });
    return {
      from: fromPrime,
      to: toPrime,
      range: R,
      realFrom,
      realTo,
      realRange: realTo - realFrom,
      displayFrom,
      displayTo,
      displayRange: displayTo - displayFrom,
    };
  };
  /** Left edge (CSS px, viewport) of the price-axis widget. */
  const axisStartX = (): number => {
    const rect = container.getBoundingClientRect();
    const w = getPriceAxis()?.getAutoSize() || 64;
    return rect.left + rect.width - w;
  };
  /** Only gestures whose target is a canvas inside the chart container
   *  are axis gestures: overlay buttons / sheets live outside it. */
  const isAxisEventTarget = (e: Event): boolean => {
    const t = e.target;
    return t instanceof HTMLCanvasElement && container.contains(t);
  };
  const pointerClient = (
    e: MouseEvent | TouchEvent,
  ): { x: number; y: number } | null => {
    if (e instanceof MouseEvent) return { x: e.clientX, y: e.clientY };
    const t = e.touches[0] ?? e.changedTouches[0];
    return t ? { x: t.clientX, y: t.clientY } : null;
  };
  /** Price at a pane-relative y (any x inside the main pane works). */
  const priceAtY = (y: number): number => {
    if (!chart) return NaN;
    const conv = chart.convertFromPixel([{ x: 100, y }]);
    const pt = Array.isArray(conv) ? conv[0] : conv;
    return typeof pt?.value === 'number' ? pt.value : NaN;
  };
  const onAxisPointerDown = (e: MouseEvent | TouchEvent) => {
    // A new press cancels any in-flight inertia (the user grabbed the chart).
    cancelChartFling();
    if (disposed || !chart) return;
    const p = pointerClient(e);
    if (!p || !isAxisEventTarget(e) || p.x < axisStartX()) return;
    // Axis region: take over from klinecharts before its container
    // listeners run (window capture beats them). Its drag would scale
    // around the range centre with scaleFactor = pageY/startPageY.
    e.stopPropagation();
    e.preventDefault();
    const axis = getPriceAxis();
    if (!axis) return;
    const rect = container.getBoundingClientRect();
    const y = p.y - rect.top;
    const H = chart.getSize(CANDLE_PANE_ID)?.height ?? rect.height;
    if (y < 0 || y > H) return; // below the candle pane (x-axis strip)
    const anchorPrice = priceAtY(y);
    if (!Number.isFinite(anchorPrice)) return;
    axisDrag = {
      startY: y,
      anchorPrice,
      baseRange: { ...axis.getRange() },
      paneHeight: H,
      containerTop: rect.top,
      moved: false,
    };
    if (e instanceof MouseEvent) {
      window.addEventListener('mousemove', onAxisPointerMove);
      window.addEventListener('mouseup', onAxisPointerUp, { once: true });
    } else {
      window.addEventListener('touchmove', onAxisPointerMove, {
        passive: false,
      });
      window.addEventListener('touchend', onAxisPointerUp, { once: true });
      window.addEventListener('touchcancel', onAxisPointerUp, {
        once: true,
      });
    }
  };
  const onAxisPointerMove = (e: MouseEvent | TouchEvent) => {
    if (!axisDrag || disposed || !chart) return;
    const p = pointerClient(e);
    if (!p) return;
    e.preventDefault();
    const axis = getPriceAxis();
    if (!axis) return;
    axisDrag.moved = true;
    const y = p.y - axisDrag.containerTop;
    const next = anchoredRangeFrom(
      axis,
      axisDrag.baseRange,
      axisDrag.anchorPrice,
      axisDrag.startY,
      axisDrag.paneHeight,
      Math.exp((y - axisDrag.startY) / AXIS_DRAG_SCALE_PX),
    );
    if (!next) return;
    manualPriceRange = next;
    schedulePriceAxisApply();
  };
  const onAxisPointerUp = () => {
    if (axisDragApplyRaf !== 0) {
      cancelAnimationFrame(axisDragApplyRaf);
      axisDragApplyRaf = 0;
    }
    window.removeEventListener('mousemove', onAxisPointerMove);
    window.removeEventListener('touchmove', onAxisPointerMove);
    // The mouseup/touchend/touchcancel listeners were { once: true }.
    if (axisDrag?.moved) applyPriceAxisRange();
    axisDrag = null;
  };
  const onAxisWheel = (e: WheelEvent) => {
    if (disposed || !chart) return;
    if (!isAxisEventTarget(e) || e.clientX < axisStartX()) return;
    e.stopPropagation();
    e.preventDefault();
    const axis = getPriceAxis();
    if (!axis) return;
    const rect = container.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const H = chart.getSize(CANDLE_PANE_ID)?.height ?? rect.height;
    if (y < 0 || y > H) return;
    const anchorPrice = priceAtY(y);
    if (!Number.isFinite(anchorPrice)) return;
    const next = anchoredRangeFrom(
      axis,
      { ...axis.getRange() },
      anchorPrice,
      y,
      H,
      Math.exp(e.deltaY / AXIS_WHEEL_SCALE_PX),
    );
    if (!next) return;
    manualPriceRange = next;
    applyPriceAxisRange();
  };
  const onAxisDblClick = (e: MouseEvent) => {
    if (disposed || !chart) return;
    if (manualPriceRange === null) return;
    if (!isAxisEventTarget(e) || e.clientX < axisStartX()) return;
    // Double-click the axis resets the price scale to auto-fit.
    // klinecharts' own reset only fires when an axis is manual
    // (autoCalc false); ours rides on createRange with autoCalc
    // still true, so the reset is taken here.
    e.stopPropagation();
    e.preventDefault();
    manualPriceRange = null;
    applyPriceAxisRange();
  };
  // Install: turn off klinecharts' built-in axis scaling (drag /
  // wheel / pinch on the price axis) and hand the range to the
  // createRange callback above; window capture listeners take the
  // gestures over. Listeners are removed in disposeEngine.
  {
    const axis = getPriceAxis();
    if (axis?.id) {
      chart.overrideYAxis({
        id: axis.id,
        paneId: CANDLE_PANE_ID,
        scrollZoomEnabled: false,
        createRange: priceAxisCreateRange,
      });
    }
  }
  window.addEventListener('mousedown', onAxisPointerDown, true);
  window.addEventListener('touchstart', onAxisPointerDown, {
    capture: true,
    passive: false,
  });
  window.addEventListener('wheel', onAxisWheel, {
    capture: true,
    passive: false,
  });
  window.addEventListener('dblclick', onAxisDblClick, true);

  // ---- Main-pane vertical pan (Ryan 2026-11-27: "主圖也是上下沒辦法動") ----
  /**
   * klinecharts' own main-pane vertical scroll (_processMainScrollingEvent
   * in index.esm.js) only shifts a y-axis when the axis is manual
   * (!getAutoCalcTickFlag) AND scrollZoomEnabled — and createOrOverrideYAxis
   * resets autoCalc to true on every call, while this app turns the price
   * axis' scrollZoomEnabled off for the anchored axis zoom above. So a
   * vertical drag on the main pane never moves the price scale (probe:
   * an 80px down-drag moves the 60000px by 0-6px; a horizontal drag
   * moves the time range fine). TradingView pans the price scale on a
   * vertical chart drag, so the engine does it itself, reusing the
   * manualPriceRange + createRange mechanism: a vertical main-pane drag
   * translates the held price range by (dy / paneHeight) * range —
   * content follows the finger 1:1 — and the range stays manual until
   * reset / axis double-click / symbol switch clears it, exactly like
   * an axis zoom.
   *
   * The horizontal part of the same drag stays with the library
   * (store.scroll): this handler never stops propagation, so the
   * library still pans time, drags overlays and handles selection.
   * Whether the press is a chart pan or an overlay drag / drawing is
   * decided by the mode: Drawing/ContextMenu/Editing are excluded at
   * pointerdown (they are set before the press); Moving/Resizing are
   * excluded on the first move (the library resolves the press and the
   * mode transitions synchronously in the pointerdown dispatch, before
   * any move event). A tap (no move) shifts nothing, so tap-to-deselect
   * is unaffected. A second finger cancels the pan; the library keeps
   * its time pinch zoom.
   */
  let chartPan: {
    startX: number;
    startY: number;
    baseRange: AxisRange;
    paneHeight: number;
    containerTop: number;
    touchId: number | null;
    moved: boolean;
    /** Pointer samples for the release fling (last ~150ms kept). */
    samples: { x: number; y: number; t: number }[];
  } | null = null;
  /** Pure translation of a price range: shift from/to by (dy/H)*range. */
  const translatedRangeFrom = (
    axis: YAxis,
    base: AxisRange,
    dy: number,
    paneHeight: number,
  ): AxisRange | null => {
    const R = base.range;
    if (!Number.isFinite(R) || R <= 0 || paneHeight <= 0) return null;
    const d = R * (dy / paneHeight);
    const fromPrime = base.from + d;
    const toPrime = base.to + d;
    const realFrom = axis.valueToRealValue(fromPrime, { range: base });
    const realTo = axis.valueToRealValue(toPrime, { range: base });
    const displayFrom = axis.realValueToDisplayValue(realFrom, {
      range: base,
    });
    const displayTo = axis.realValueToDisplayValue(realTo, {
      range: base,
    });
    return {
      from: fromPrime,
      to: toPrime,
      range: toPrime - fromPrime,
      realFrom,
      realTo,
      realRange: realTo - realFrom,
      displayFrom,
      displayTo,
      displayRange: displayTo - displayFrom,
    };
  };
  const cancelChartPan = () => {
    window.removeEventListener('mousemove', onChartPanPointerMove);
    window.removeEventListener('touchmove', onChartPanPointerMove);
    chartPan = null;
  };
  const onChartPanPointerDown = (e: MouseEvent | TouchEvent) => {
    // A new press cancels any in-flight inertia (the user grabbed the chart).
    cancelChartFling();
    if (disposed || !chart) return;
    // Replay picking owns the gesture: a drag moves the pick line,
    // not the chart (see replayPickingActive above).
    if (replayPickingActive) return;
    // A tool is armed / a menu or dialog is open: the press belongs
    // to that flow, not to a chart pan.
    const mode0 = opts.getInteractionMode();
    if (
      mode0 === 'Drawing' ||
      mode0 === 'ContextMenu' ||
      mode0 === 'Editing'
    )
      return;
    if (e instanceof MouseEvent && e.button !== 0) return;
    const p = pointerClient(e);
    if (!p || !isAxisEventTarget(e) || p.x >= axisStartX()) return;
    const rect = container.getBoundingClientRect();
    const y = p.y - rect.top;
    const H = chart.getSize(CANDLE_PANE_ID)?.height ?? rect.height;
    if (y < 0 || y > H) return; // below the candle pane (x-axis strip / sub-panes)
    if (e instanceof TouchEvent && e.touches.length !== 1) return;
    // Capture the base range HERE (pointerdown, window capture runs
    // before the library's container handlers): the library's scroll
    // layout on the first move re-fits the auto-fit range and the
    // value read at the first move is already wobbled (probe-pan-dbg:
    // 3187.32 -> 3138.83 before the pan computed anything). The axis
    // zoom captures its baseRange at pointerdown for the same reason.
    const axis0 = getPriceAxis();
    if (!axis0) return;
    chartPan = {
      startX: p.x,
      startY: y,
      baseRange: { ...axis0.getRange() },
      paneHeight: H,
      containerTop: rect.top,
      touchId:
        e instanceof TouchEvent
          ? (e.touches[0]?.identifier ?? null)
          : null,
      moved: false,
      samples: [],
    };
    if (e instanceof MouseEvent) {
      window.addEventListener('mousemove', onChartPanPointerMove);
      window.addEventListener('mouseup', onChartPanPointerUp, { once: true });
    } else {
      window.addEventListener('touchmove', onChartPanPointerMove, {
        passive: false,
      });
      window.addEventListener('touchend', onChartPanPointerUp, { once: true });
      window.addEventListener('touchcancel', onChartPanPointerUp, {
        once: true,
      });
    }
  };
  const onChartPanPointerMove = (e: MouseEvent | TouchEvent) => {
    if (!chartPan || disposed || !chart) return;
    // Picking started mid-pan (e.g. the button was hit while a drag
    // was in flight): hand the gesture to the pick line.
    if (replayPickingActive) {
      cancelChartPan();
      return;
    }
    let p: { x: number; y: number } | null = null;
    if (e instanceof TouchEvent) {
      if (e.touches.length !== 1) {
        cancelChartPan();
        return;
      }
      const t = [...e.touches].find(
        (tt) => tt.identifier === chartPan?.touchId,
      );
      if (!t) {
        cancelChartPan();
        return;
      }
      p = { x: t.clientX, y: t.clientY };
    } else {
      p = { x: e.clientX, y: e.clientY };
    }
    // Overlay drag / drawing / menu owns this gesture — hands off.
    // The mode is settled by now: the library fires onPressedMoveStart
    // (and the mode transitions) synchronously in the pointerdown
    // dispatch, before any move event.
    const mode = opts.getInteractionMode();
    if (
      mode === 'Moving' ||
      mode === 'Resizing' ||
      mode === 'Drawing' ||
      mode === 'ContextMenu' ||
      mode === 'Editing'
    ) {
      cancelChartPan();
      return;
    }
    // Velocity samples for the release fling — recorded for every move,
    // including horizontal-only drags where dy === 0 below.
    const now = performance.now();
    chartPan.samples.push({ x: p.x, y: p.y, t: now });
    while (
      chartPan.samples.length > 2 &&
      now - chartPan.samples[0].t > FLING_VELOCITY_WINDOW_MS + 50
    )
      chartPan.samples.shift();
    // Any displacement counts as a move — the old code only set this on
    // the vertical path, so a horizontal-only drag never flung (probe).
    if (p.x !== chartPan.startX || p.y !== chartPan.startY)
      chartPan.moved = true;
    // Preload older data before a fast leftward drag reaches the wall.
    maybePreloadForward(panVelocity(chartPan.samples)?.vx ?? 0);
    const axis = getPriceAxis();
    if (!axis) {
      cancelChartPan();
      return;
    }
    const y = p.y - chartPan.containerTop;
    const dy = y - chartPan.startY;
    if (dy === 0) return;
    const next = translatedRangeFrom(
      axis,
      chartPan.baseRange,
      dy,
      chartPan.paneHeight,
    );
    if (!next) return;
    if (e instanceof TouchEvent) e.preventDefault();
    chartPan.moved = true;
    manualPriceRange = next;
    schedulePriceAxisApply();
  };
  const onChartPanPointerUp = () => {
    window.removeEventListener('mousemove', onChartPanPointerMove);
    window.removeEventListener('touchmove', onChartPanPointerMove);
    // The mouseup/touchend/touchcancel listeners were { once: true }.
    const pan = chartPan;
    const v = pan?.moved ? panVelocity(pan.samples) : null;
    // Net drag distance (pointerdown -> last move sample, 2D): the
    // release-velocity gate alone lets a tiny fast grab fling, so both
    // gates must pass. Samples are client coords; startY is
    // container-relative, hence + containerTop.
    const lastSample = pan?.samples[pan.samples.length - 1];
    const dragDistancePx =
      pan && lastSample
        ? Math.hypot(
            lastSample.x - pan.startX,
            lastSample.y - (pan.startY + pan.containerTop),
          )
        : 0;
    flingDebug.lastDragDistancePx = dragDistancePx;
    if (pan?.moved) {
      if (axisDragApplyRaf !== 0) {
        cancelAnimationFrame(axisDragApplyRaf);
        axisDragApplyRaf = 0;
      }
      applyPriceAxisRange();
    }
    chartPan = null;
    // Touch: the library's own touch fling started in its touchend
    // handler (container handlers run before this window handler).
    // Cancel it UNCONDITIONALLY — the fling decision below is ours
    // alone. It used to be cancelled only when our fling started, so
    // a tiny touch grab that our distance gate rejects still slid on
    // the library's fling (~16px after a 10px grab, probe 2026-11-29).
    // scrollByDistance(0, 0) is a no-op when no library fling runs.
    if (pan && pan.touchId !== null) chart?.scrollByDistance(0, 0);
    if (
      v &&
      Math.hypot(v.vx, v.vy) >= FLING_MIN_START_VELOCITY_PX_S &&
      dragDistancePx > FLING_MIN_DRAG_DISTANCE_PX
    ) {
      // Ours uses the recent (last-100ms) velocity instead of the
      // library's whole-gesture average.
      startChartFling(v.vx, v.vy);
    }
  };
  window.addEventListener('mousedown', onChartPanPointerDown, true);
  window.addEventListener('touchstart', onChartPanPointerDown, {
    capture: true,
    passive: false,
  });

  // ---- Chart inertia (fling) after a chart-pan drag (Ryan 2026-11-29) ----
  /**
   * klinecharts 10.1.1 only flings after a TOUCH scroll (touchEndEvent:
   * total-displacement velocity, decay 0.975/frame, horizontal only);
   * a mouse drag stops dead on release, and the vertical pan (ours,
   * manualPriceRange) never has inertia on either input. dmcharts /
   * TradingView keep sliding after release, so the engine adds its own
   * fling for both inputs and both axes, driven by the RECENT velocity
   * (last 100ms of pointer moves — a slow start + fast flick must fling
   * on the flick, which the library's whole-gesture average gets wrong).
   *
   * Horizontal: public chart.scrollByDistance(dx, 0) per frame
   * (incremental: each call re-snapshots the offset, so per-frame
   * deltas compose). Vertical: translate the held manualPriceRange by
   * the frame's dy, exactly like the drag. One rAF loop, one velocity
   * vector, per-frame decay; no React state during the fling.
   *
   * Touch: the library's own fling starts in its touchend handler
   * (container first); onChartPanPointerUp cancels it with a
   * scrollByDistance(0) before starting ours, so the two never stack.
   *
   * Edge preload: the library only starts a forward (older-data) load
   * when the visible range already sits at from === 0, so a fast fling
   * would stall at the wall while the fetch is in flight. The fling
   * (and fast drags) therefore ask the store to start the forward load
   * early, when the left edge is within the projected fling distance +
   * margin. Private API, guarded like resetChartClickOverlay in
   * drawing-controller.ts: if a future klinecharts removes it, the
   * preload silently no-ops and the library's own edge-triggered load
   * still fires when from hits 0.
   */
  const FLING_FRAME_MS = 1000 / 60;
  // Tune 2026-11-29 (Ryan: "可以慢一點點"): 0.95 -> 0.94. Single friction
  // knob — it scales the whole fling curve uniformly (distance and stop
  // time both drop ~17-20%: at a 1770 px/s release, ~592px/1378ms ->
  // ~492px/~1100ms), while the velocity model (80 px/s start threshold,
  // 5000 px/s cap, 30 px/s stop, 100ms window) is untouched, so the fling
  // stays clearly perceptible. A velocity multiplier would only shorten
  // the distance without changing the decay feel; changing the cap would
  // only affect extreme flicks. Same constant for mouse and touch —
  // one code path, one set of parameters, by design.
  const FLING_DECAY_PER_FRAME = 0.94; // velocity x0.94 per 16.67ms frame
  const FLING_MIN_START_VELOCITY_PX_S = 80; // slower release = no visible fling
  // Filter 2026-11-29 (Ryan: 輕點抓一點點放開也會滑): release velocity
  // alone cannot tell a flick from a tiny grab — 10px in 60ms is already
  // ~165 px/s, past the 80 px/s gate — and click jitter wobbles a few px
  // while pressing/releasing. The fling therefore also requires the
  // pointer to have travelled a minimum NET distance from pointerdown to
  // release (2D straight-line, not path length: dragging out and back to
  // the start is not a flick). 20px sits well above jitter (<5px) and
  // well below a real flick (hundreds of px); same gate for mouse/touch.
  const FLING_MIN_DRAG_DISTANCE_PX = 20;
  const FLING_MAX_VELOCITY_PX_S = 5000; // clamp wild flicks
  const FLING_STOP_VELOCITY_PX_S = 30; // below this the fling is over
  const FLING_VELOCITY_WINDOW_MS = 100; // velocity from the last 100ms of moves
  const FLING_PRELOAD_MARGIN_PX = 100; // preload when edge is within projected distance + this
  const FLING_STUCK_FRAMES = 3; // consecutive frames with no movement = clamped

  /** Probe-visible fling state (zero production impact). */
  const flingDebug = {
    active: false,
    vx: 0,
    vy: 0,
    preloadCalls: 0,
    lastPreloadAt: 0,
    /** Net drag distance (px) of the last finished pan gesture. */
    lastDragDistancePx: 0,
  };
  (window as unknown as { __pttInertia?: typeof flingDebug }).__pttInertia =
    flingDebug;

  let chartFling: {
    vx: number;
    vy: number;
    lastT: number;
    raf: number;
    stuckX: number;
  } | null = null;

  const cancelChartFling = () => {
    if (!chartFling) return;
    cancelAnimationFrame(chartFling.raf);
    chartFling = null;
    flingDebug.active = false;
    flingDebug.vx = 0;
    flingDebug.vy = 0;
  };

  /** Recent velocity (px/s) from pointer samples, or null if untrustworthy. */
  const panVelocity = (
    samples: { x: number; y: number; t: number }[],
  ): { vx: number; vy: number } | null => {
    if (samples.length < 2) return null;
    const last = samples[samples.length - 1];
    let first = last;
    for (let i = samples.length - 1; i >= 0; i--) {
      if (last.t - samples[i].t <= FLING_VELOCITY_WINDOW_MS) first = samples[i];
      else break;
    }
    const dt = (last.t - first.t) / 1000;
    if (dt < 0.02) return null;
    let vx = (last.x - first.x) / dt;
    let vy = (last.y - first.y) / dt;
    const mag = Math.hypot(vx, vy);
    if (mag > FLING_MAX_VELOCITY_PX_S) {
      const s = FLING_MAX_VELOCITY_PX_S / mag;
      vx *= s;
      vy *= s;
    }
    return { vx, vy };
  };

  /** Start a forward (older-data) load early; no-op when one is in flight. */
  const preloadForwardData = () => {
    if (!chart) return;
    try {
      const store = (
        chart as unknown as {
          getChartStore?: () => {
            _processDataLoad?: (type: string) => void;
            _loading?: boolean;
          };
        }
      ).getChartStore?.();
      if (
        typeof store?._processDataLoad !== 'function' ||
        store._loading === true
      )
        return;
      store._processDataLoad('forward');
      flingDebug.preloadCalls += 1;
      flingDebug.lastPreloadAt = Date.now();
    } catch {
      // Internal API unavailable — the edge-triggered load still works.
    }
  };

  /** When scrolling toward older data, preload if the edge is within reach.
   * Sign (corrected 2026-11-29 — the earlier diag-directions note was
   * inverted): pointer moving RIGHT (vx > 0) scrolls the view toward
   * older data — the content moves right, from decreases toward 0, and
   * the forward load fires at from === 0. Pointer LEFT (vx < 0) moves
   * the view toward newer data (offset grows toward the future wall),
   * where no load is needed. Verified by convertFromPixel: a 300px left
   * drag moves the centre bar 455 -> 484 (newer); scrollByDistance(+3350)
   * moves from 731 -> 396 (older). */
  const maybePreloadForward = (vxPxS: number) => {
    if (!chart || vxPxS <= 0) return;
    const range = chart.getVisibleRange();
    const barSpace = chart.getBarSpace().bar;
    if (!barSpace || barSpace <= 0) return;
    const pxToEdge = range.from * barSpace;
    const vFrame = (Math.abs(vxPxS) * FLING_FRAME_MS) / 1000;
    const remainingPx = vFrame / (1 - FLING_DECAY_PER_FRAME);
    if (pxToEdge <= remainingPx + FLING_PRELOAD_MARGIN_PX)
      preloadForwardData();
  };

  const startChartFling = (vx: number, vy: number) => {
    if (!chart || disposed) return;
    cancelChartFling();
    chartFling = {
      vx,
      vy,
      lastT: performance.now(),
      raf: 0,
      stuckX: 0,
    };
    flingDebug.active = true;
    flingDebug.vx = vx;
    flingDebug.vy = vy;
    const step = (now: number) => {
      if (!chartFling || disposed || !chart) {
        cancelChartFling();
        return;
      }
      const dt = Math.min(50, Math.max(0, now - chartFling.lastT));
      chartFling.lastT = now;
      const decay = Math.pow(FLING_DECAY_PER_FRAME, dt / FLING_FRAME_MS);
      const dx = (chartFling.vx * dt) / 1000;
      const dy = (chartFling.vy * dt) / 1000;
      chartFling.vx *= decay;
      chartFling.vy *= decay;
      flingDebug.vx = chartFling.vx;
      flingDebug.vy = chartFling.vy;
      if (Math.abs(dx) >= 0.01) {
        // Stuck = the view's left edge barely moved despite a large step.
        // realFrom (not offset) works in both regimes: offset is pinned
        // at 0 while scrolling into the past, and from is pinned while
        // scrolling into the future margin. Gate on >= 1 bar/frame so
        // integer rounding of realFrom cannot false-trigger near stop.
        const barSpace = chart.getBarSpace().bar;
        const realFromBefore = chart.getVisibleRange().realFrom;
        chart.scrollByDistance(dx, 0);
        const realFromAfter = chart.getVisibleRange().realFrom;
        if (
          barSpace > 0 &&
          Math.abs(dx) >= barSpace &&
          Math.abs(realFromAfter - realFromBefore) <
            (Math.abs(dx) / barSpace) * 0.5
        ) {
          chartFling.stuckX += 1;
          if (chartFling.stuckX >= FLING_STUCK_FRAMES) chartFling.vx = 0;
        } else {
          chartFling.stuckX = 0;
        }
      }
      if (Math.abs(dy) >= 0.01) {
        const axis = getPriceAxis();
        const H = chart.getSize(CANDLE_PANE_ID)?.height ?? 0;
        const base =
          manualPriceRange ?? (axis ? { ...axis.getRange() } : null);
        if (axis && base && H > 0) {
          const next = translatedRangeFrom(axis, base, dy, H);
          if (next) {
            manualPriceRange = next;
            schedulePriceAxisApply();
          }
        }
      }
      maybePreloadForward(chartFling.vx);
      if (
        Math.hypot(chartFling.vx, chartFling.vy) < FLING_STOP_VELOCITY_PX_S
      ) {
        cancelChartFling();
        applyPriceAxisRange();
        return;
      }
      chartFling.raf = requestAnimationFrame(step);
    };
    chartFling.raf = requestAnimationFrame(step);
  };

  /** A wheel gesture during a fling ends the fling (the user took over). */
  const onWheelCancelFling = () => cancelChartFling();
  window.addEventListener('wheel', onWheelCancelFling, {
    capture: true,
    passive: true,
  });

  // First load generation (see loadEpoch).
  loadEpoch += 1;
  chart.setSymbol({ ticker: opts.getSymbol(), pricePrecision: 2, volumePrecision: 0 });
  chart.setPeriod(periodFor(opts.getInterval()));

  // ---- Yahoo live polling --------------------------------------------
  // Yahoo has no WebSocket: the last bar is polled every 5s through
  // /api/klines (limit=2). Both returned bars are fed through
  // liveCallback so the forming bar updates and a new bar appends —
  // the same callback the Binance socket uses, so the chart treats
  // them identically. The route's 15s intraday cache means most polls
  // are cache hits; a failed poll is ignored and retried next tick.
  const clearYahooPoll = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
  const pollYahooLastBar = async (): Promise<void> => {
    if (disposed || replayCursor !== null) return;
    const epoch = loadEpoch;
    try {
      const params = new URLSearchParams({
        source: opts.getSource(),
        symbol: opts.getSymbol(),
        interval: opts.getInterval(),
        limit: '2',
      });
      const res = await fetch(`/api/klines?${params.toString()}`);
      if (!res.ok) return;
      const json = (await res.json()) as { klines: KLineData[] };
      const bars = json.klines ?? [];
      if (bars.length === 0 || epoch !== loadEpoch || disposed) return;
      for (const bar of bars) {
        liveCallback?.(bar);
      }
      const last = bars[bars.length - 1];
      opts.onLastKline(last);
      const now = Date.now();
      if (now - lastTickReport >= 1000) {
        lastTickReport = now;
        opts.onLastTick?.(now);
      }
      opts.onConnectionStatus?.('live');
    } catch {
      // A failed poll leaves the last bar in place; the next tick retries.
    }
  };

  const dataLoader: DataLoader = {
    getBars: async ({ type, timestamp, callback }) => {
      // klinecharts v10 DataLoader semantics (verified against the
      // installed bundle's StoreImp._processDataLoad/_addData):
      // - 'init': replace all data. The chart passes timestamp=null.
      // - 'backward': load bars NEWER than `timestamp` (which is the
      //   NEWEST loaded bar); the chart appends the result. Triggered
      //   when the view sits at the right edge and more.backward is true.
      // - 'forward': load bars OLDER than `timestamp` (which is the
      //   OLDEST loaded bar); the chart prepends the result. Triggered
      //   when the view scrolls to the left edge and more.forward is true.
      // Getting this backwards duplicates the whole dataset on every
      // load (the chart concatenates, it does not dedupe).
      // Capture this load's generation; a response that arrives after
      // a newer generation began is dropped below (no callback — the
      // library is safe: setSymbol/setPeriod/setDataLoader all go
      // through resetData, which clears _loading and issues the new
      // generation's init load synchronously; verified against the
      // installed klinecharts 10.1.1 bundle, StoreImp.resetData).
      // ---- step-back fast path (2026-12-05 replay-music-player) ----
      // stepBackReplay stashed the chart's own data minus its last
      // bar; serve it directly (no network) and re-truncate the
      // chart to the previous bar. Fully synchronous (no await
      // before the return), so rapid repeated taps each see the
      // updated data. Deliberately skips the rest of the init
      // branch: no onInitLoad (no drawing restore — the replay
      // cursor overlay must survive), no fetchReplayPage (the
      // buffer stays valid, with the removed bar unshifted to its
      // front), no createReplayCursorLine (the overlay already
      // exists — re-creating it would leak a duplicate).
      // Offset: removing one bar shifts every remaining bar one
      // barSpace to the right (verified against the installed
      // klinecharts 10.1.1 bundle: resetData does NOT reset the
      // offset, and _addData('init') re-sets it to its current
      // value), so grow the offset by one barSpace to hold the
      // start line's pixel x — the mirror of
      // compensateReplayScroll, which shrinks it when a bar is
      // appended.
      if (type === 'init' && replayStepBackStash !== null) {
        const stash = replayStepBackStash;
        replayStepBackStash = null;
        if (replayCursor === null || stash.list.length === 0) {
          // Replay ended between the stash and the load (a symbol
          // switch clears the stash in resetReplayState, so this
          // is defensive only): fall through to the normal fetch.
        } else {
          const list = stash.list;
          replayLastTs = list[list.length - 1].timestamp;
          replayLastClose = list[list.length - 1].close;
          replayBuffer.unshift(stash.removed);
          callback(list, { backward: false, forward: true });
          if (chart) {
            const barSpace = chart.getBarSpace().bar;
            if (barSpace > 0) {
              chart.setOffsetRightDistance(
                chart.getOffsetRightDistance() + barSpace,
              );
            }
          }
          syncReplayScissors();
          opts.onLastKline(list[list.length - 1]);
          emitReplay();
          return;
        }
      }
      const epoch = loadEpoch;
      // During replay the chart is frozen at the replay cursor: never
      // load newer bars past it (a 'backward' load would append live
      // bars beyond the replay point).
      const replaying = replayCursor !== null;
      if (replaying && type === 'backward') {
        callback([], { backward: false });
        return;
      }
      try {
        const params = new URLSearchParams({
          source: opts.getSource(),
          symbol: opts.getSymbol(),
          interval: opts.getInterval(),
          limit: String(HISTORY_LIMIT),
        });
        // Replay init load ends at the picked start bar (endTime is
        // inclusive, so the last loaded bar IS the replay start bar).
        if (replaying && type === 'init') {
          params.set('endTime', String(replayCursor));
        }
        if (type === 'backward' && timestamp) {
          // Newer than the newest loaded bar. Binance startTime is
          // inclusive, so +1ms excludes the boundary bar itself.
          params.set('startTime', String(timestamp + 1));
        } else if (type === 'forward' && timestamp) {
          // Older than the oldest loaded bar. Binance endTime is
          // inclusive, so -1ms excludes the boundary bar itself.
          params.set('endTime', String(timestamp - 1));
        }
        const res = await fetch(`/api/klines?${params.toString()}`);
        if (!res.ok) throw new Error(`klines API ${res.status}`);
        const json = (await res.json()) as { klines: Kline[] };
        const klines = (json.klines ?? []) as KLineData[];
        const hasMore = klines.length >= HISTORY_LIMIT;
        // Stale generation: drop silently. No callback, no state
        // writes, no restoreDrawings — the newer generation owns the chart.
        if (epoch !== loadEpoch) return;
        if (type === 'init') {
          // No newer bars exist beyond the latest (live updates arrive
          // via the WebSocket); older history does exist.
          if (klines.length === 0) {
            // Empty init: the chart callback clears the old candles,
            // so say so instead of leaving a blank chart unexplained,
            // and do not restore drawings onto a symbol with no data.
            initOk = false;
            opts.onLoadError(
              `無法載入 ${opts.getSymbol()} 的 K 線資料，請檢查標的或稍後再試。`,
            );
            opts.onLastKline(null);
            callback(klines, { backward: false, forward: false });
            return;
          }
          initOk = true;
          // Replay init: the last loaded bar is the replay start bar
          // (klines is non-empty here — the empty case returned above).
          // Prime the forward buffer with the bars after it.
          if (replayCursor !== null) {
            replayLastTs = klines[klines.length - 1].timestamp;
            replayBuffer = [];
            replayEnded = false;
            replayFetching = false;
            void fetchReplayPage();
            emitReplay();
          }
          opts.onLoadError(null);
          opts.onLastKline(klines[klines.length - 1]);
          callback(klines, { backward: false, forward: hasMore });
          // Fresh replay start: seed the right-space budget (see
          // seedReplayOffset) so the fixed start line survives
          // dozens of appended bars instead of ~8. Runs before
          // onInitLoad / createReplayCursorLine so the marker is
          // created at its final position.
          if (replayCursor !== null) seedReplayOffset();
          opts.onInitLoad();
          // (Re)create the TV-style replay marker AFTER the init-load
          // restoreDrawings wipe (see createReplayCursorLine): fixed
          // at the START bar, with the start-time label + scissors.
          if (replayCursor !== null && replayLastTs !== null) {
            createReplayCursorLine(klines[klines.length - 1].close);
          }
          // fix2: exit restore, last write (see pendingExitRestore).
          // No-op unless a replay just exited (replayCursor null +
          // flag set) — the replay's own init load is unaffected.
          applyPendingExitRestore();
        } else if (type === 'forward') {
          callback(klines, { forward: hasMore });
        } else {
          // 'backward': more newer bars only exist if a full page came back.
          callback(klines, { backward: hasMore });
        }
      } catch {
        // Stale generation: same drop — not even an error state, the
        // newer generation's own load reports its own outcome.
        if (epoch !== loadEpoch) return;
        if (type === 'init') {
          initOk = false;
          opts.onLoadError(
            `無法載入 ${opts.getSymbol()} 的 K 線資料，請檢查標的或稍後再試。`,
          );
        }
        callback([], { backward: false, forward: false });
        // fix2: even a failed exit reload must not leave a stale
        // pending restore behind (the next load would otherwise
        // apply an offset saved for a dead session).
        applyPendingExitRestore();
      }
    },
    subscribeBar: ({ callback }) => {
      liveCallback = callback;
      // Replay mode: no live socket — bars are fed one by one from
      // the replay buffer (stepOnce) through liveCallback.
      if (replayCursor !== null) {
        socket?.disconnect();
        socket = null;
        opts.onConnectionStatus?.('closed');
        return;
      }
      socket?.disconnect();
      // The last init load delivered no data (unknown/delisted symbol):
      // do not open a socket that can never receive candles.
      if (!initOk) {
        opts.onConnectionStatus?.('closed');
        return;
      }
      // Yahoo has no WebSocket: poll the last bar every 5s instead.
      if (opts.getSource() === 'yahoo') {
        clearYahooPoll();
        void pollYahooLastBar();
        pollTimer = setInterval(() => {
          void pollYahooLastBar();
        }, 5000);
        return;
      }
      const newSocket = new BinanceKlineSocket();
      socket = newSocket;
      newSocket.connect(
        opts.getSymbol(),
        opts.getInterval(),
        (kline) => {
          liveCallback?.(kline as KLineData);
          opts.onLastKline(kline as KLineData);
          // Last-tick time for the status bar, throttled to once a
          // second (the display only has second precision).
          const now = Date.now();
          if (now - lastTickReport >= 1000) {
            lastTickReport = now;
            opts.onLastTick?.(now);
          }
        },
        (status) => opts.onConnectionStatus?.(status),
      );
    },
    unsubscribeBar: () => {
      liveCallback = null;
      clearYahooPoll();
      socket?.disconnect();
      socket = null;
    },
  };
  chart.setDataLoader(dataLoader);

  // ---- K-line replay -------------------------------------------------
  // State lives in replayCursor (null = live) + replayBuffer (bars
  // after the cursor, fetched ahead in pages). Playback feeds bars to
  // the chart through liveCallback — the same callback the live socket
  // uses — so the chart treats each replayed bar as a live update.
  const clearReplayTimer = () => {
    if (replayTimer !== null) {
      clearInterval(replayTimer);
      replayTimer = null;
    }
  };
  const resetReplayState = () => {
    clearReplayTimer();
    replayGen += 1;
    // A session was active: the replay init load seeded a half-width
    // right margin, and the live load that follows (stopReplay's
    // reloadData, or the new symbol's init load after a switch
    // mid-replay) does not reset it. Restore the offset the live
    // chart had before the session, so the latest bar returns to
    // where it was (right edge) instead of sitting mid-chart with
    // empty space right. The init load does not touch the offset
    // (it only assigns it in the constructor / setOffsetRightDistance),
    // so restoring here — before the reload — persists through it.
    // The saved distance may be negative (mobile live view, see
    // replayPreOffset); setOffsetRightDistance accepts it.
    // No-op when no session was active (fresh start) or nothing was
    // saved.
    if (replayCursor !== null && replayPreOffset !== null && chart) {
      chart.setOffsetRightDistance(replayPreOffset);
      // fix2: remember it for the post-init re-apply (see
      // pendingExitRestore) — the live reload's _addData('init')
      // re-applies the library's stored offset, which proved able
      // to clobber this synchronous restore on the live site.
      pendingExitRestore = replayPreOffset;
      replayPreOffset = null;
    }
    replayCursor = null;
    replayLastTs = null;
    replayBuffer = [];
    replayEnded = false;
    replayFetching = false;
    replayLastClose = null;
    replayCrosshairValue = null;
    replayLabelText = '';
    replayStepBackStash = null;
    replayOffsetSeeded = false;
    removeReplayCursorLine();
    removePickLine();
  };
  const reloadData = () => {
    if (!chart) return;
    loadEpoch += 1;
    chart.setDataLoader({ ...dataLoader });
  };
  const fetchReplayPage = async (): Promise<void> => {
    if (replayFetching || replayEnded || replayLastTs === null) return;
    replayFetching = true;
    const gen = replayGen;
    const from =
      (replayBuffer.length > 0
        ? replayBuffer[replayBuffer.length - 1].timestamp
        : replayLastTs) + 1;
    try {
      const params = new URLSearchParams({
        source: opts.getSource(),
        symbol: opts.getSymbol(),
        interval: opts.getInterval(),
        limit: String(HISTORY_LIMIT),
        startTime: String(from),
      });
      const res = await fetch(`/api/klines?${params.toString()}`);
      let ks: KLineData[];
      if (res.ok) {
        const json = (await res.json()) as { klines: KLineData[] };
        ks = json.klines ?? [];
      } else {
        // The route answers 502 kind:'empty' when the provider returns
        // zero bars — for a forward page that is the normal end-of-data
        // signal (the picked bar is the latest), not a failure. Treat
        // it as an empty page so replay ends cleanly; without this the
        // catch below kills the timer with atEnd stuck false (the
        // picked-latest-bar case never reaches the end). Any other
        // failure still throws and pauses (see catch).
        const errJson = (await res
          .json()
          .catch(() => null)) as { kind?: string } | null;
        if (errJson?.kind === 'empty') {
          ks = [];
        } else {
          throw new Error(`klines API ${res.status}`);
        }
      }
      if (gen !== replayGen) return;
      replayBuffer.push(...ks);
      if (ks.length < HISTORY_LIMIT) replayEnded = true;
    } catch {
      if (gen === replayGen) pauseReplay();
    } finally {
      if (gen === replayGen) {
        replayFetching = false;
        emitReplay();
      }
    }
  };
  const stepOnce = (): boolean => {
    const bar = replayBuffer.shift();
    if (!bar) {
      void fetchReplayPage();
      return false;
    }
    replayLastTs = bar.timestamp;
    replayLastClose = bar.close;
    liveCallback?.(bar);
    // Absorb the new bar into the empty right space so the line's
    // pixel x stays fixed (see compensateReplayScroll).
    compensateReplayScroll();
    opts.onLastKline(bar);
    // The line stays fixed at the start bar; only the scissors
    // fallback (the frontier close) moves with the new bar.
    syncReplayScissors();
    if (replayBuffer.length < 50) void fetchReplayPage();
    return true;
  };
  const pauseReplay = () => {
    clearReplayTimer();
    emitReplay();
  };
  const startTimer = () => {
    clearReplayTimer();
    replayTimer = setInterval(() => {
      stepOnce();
      if (replayEnded && replayBuffer.length === 0) pauseReplay();
      else emitReplay();
    }, replaySpeedMs);
  };
  const playReplay = () => {
    if (replayCursor === null || replayTimer !== null) return;
    if (replayEnded && replayBuffer.length === 0) return;
    startTimer();
    emitReplay();
  };
  const stepReplay = () => {
    if (replayCursor === null) return;
    clearReplayTimer();
    stepOnce();
    emitReplay();
  };
  /** Step BACK one bar (music-player 上一首， 2026-12-05
   *  replay-music-player). Pauses playback (the timer would
   *  otherwise step forward again on the next tick), then re-runs
   *  the init load with the chart's own data minus its last bar —
   *  see the getBars fast-path. No-op when replay is off, at the
   *  start bar (nothing earlier in this session), or when the
   *  chart has fewer than two bars. The removed bar goes back to
   *  the FRONT of the forward buffer (in the fast-path), so the
   *  next step-forward replays exactly the bar that was removed. */
  const stepBackReplay = () => {
    if (replayCursor === null || replayLastTs === null) return;
    if (replayLastTs === replayCursor) return;
    if (!chart) return;
    const list = chart.getDataList();
    if (list.length < 2) return;
    const removed = list[list.length - 1];
    // The chart's last bar must be the frontier; if it is not,
    // the chart and the engine have drifted — do not guess.
    if (removed.timestamp !== replayLastTs) return;
    clearReplayTimer();
    replayStepBackStash = { list: list.slice(0, -1), removed };
    reloadData();
  };
  const setReplaySpeed = (ms: number) => {
    replaySpeedMs = ms;
    if (replayTimer !== null) startTimer();
    emitReplay();
  };
  const startReplay = (ts: number) => {
    if (!chart) return;
    resetReplayState();
    // Save the live view's right offset BEFORE the replay init load
    // seeds it to half the chart width (see replayPreOffset).
    // Saved after resetReplayState: if a session was somehow active,
    // the reset just restored the offset saved at that session's
    // start, so this still captures the live offset.
    // getOffsetRightDistance() is exact when the count is >= 0, but
    // it clamps a negative count to 0 — so when it reads 0, derive
    // the count from the visible range (realTo is the unclamped,
    // rounded right edge: count = realTo - dataCount - 0.5) and
    // save a negative distance when the count is negative (the
    // mobile live view sits at ~-7.5 bars). setOffsetRightDistance
    // accepts a negative distance (no clamping under bar_count).
    const offset = chart.getOffsetRightDistance();
    if (offset > 0) {
      replayPreOffset = offset;
    } else {
      const range = chart.getVisibleRange();
      const derivedCount =
        range.realTo - chart.getDataList().length - 0.5;
      replayPreOffset =
        derivedCount < 0
          ? derivedCount * chart.getBarSpace().bar
          : 0;
    }
    replayCursor = ts;
    // fix2: a previous session's pending restore (if any) must not
    // survive into this session — the seeded offset owns the view
    // now, and applyPendingExitRestore is guarded by replayCursor
    // anyway; clearing here keeps the flag's meaning exact.
    pendingExitRestore = null;
    emitReplay();
    reloadData();
  };
  const stopReplay = () => {
    if (replayCursor === null) return;
    resetReplayState();
    emitReplay();
    reloadData();
  };

  resizeObserver = new ResizeObserver(() => chart?.resize());
  resizeObserver.observe(container);

  const getChart = () => chart;

  const setSymbolInterval = () => {
    cancelChartFling();
    const symbol = opts.getSymbol();
    const interval = opts.getInterval();
    const source = opts.getSource();
    if (!chart) return;
    // A new symbol/interval is about to load: drop any stale error
    // and legend (including a hovered candle from the old symbol).
    opts.onLoadError(null);
    opts.onLastKline(null);
    opts.crosshair.clear();
    const prev = prevSymbolInterval;
    if (prev === null) {
      prevSymbolInterval = { symbol, interval, source };
      return;
    }
    if (prev.symbol !== symbol || prev.interval !== interval || prev.source !== source) {
      // New symbol/interval = new price scale: drop any manual
      // axis-zoom range so the next load auto-fits (item 7).
      manualPriceRange = null;
      // The old view's drawings / history / selection / draw state
      // belong to Chart (DrawingController / HistoryManager / mode
      // machine): Chart persists the old view and resets them before
      // the new load starts (see onSymbolIntervalChange in Chart.tsx).
      // A source switch counts as a symbol change: the view, its
      // drawings key and its live feed all change with it.
      opts.onSymbolIntervalChange(prev, { symbol, interval, source });
      // New load generation: the setSymbol/setPeriod below (each firing
      // its own getBars("init")) belong to this one generation. This must
      // sit inside the change branch — setSymbolInterval also re-runs without a
      // change (dev double-invoke), and incrementing there would orphan
      // the in-flight load with no replacement load issued.
      // A symbol/interval switch exits replay: the new view loads live.
      if (replayCursor !== null) {
        resetReplayState();
        emitReplay();
      }
      loadEpoch += 1;
    }
    prevSymbolInterval = { symbol, interval, source };
    opts.suppressSaveRef.current = true;
    try {
      chart.removeOverlay();
      // Call only the setter that actually changed: each one triggers
      // its own getBars("init") load.
      if (prev.symbol !== symbol) {
        chart.setSymbol({ ticker: symbol, pricePrecision: 2, volumePrecision: 0 });
      }
      if (prev.interval !== interval) {
        chart.setPeriod(periodFor(interval));
      }
    } finally {
      opts.suppressSaveRef.current = false;
    }
    // getBars("init") fires from setSymbol/setPeriod and restores drawings.
  };

  const setChartType = () => {
    if (!chart) return;
    chart.setStyles({ candle: { type: opts.getChartType() } });
  };

  const setIndicators = () => {
    if (!chart) return;
    const indicators = opts.getIndicators();
    const desired = new Set(indicators);
    for (const ind of chart.getIndicators()) {
      const shouldBeMain = isMainPaneIndicator(ind.name);
      const isMain = ind.paneId === CANDLE_PANE_ID;
      // Remove when undesired OR in the wrong pane: flipping an
      // indicator's mainPane flag (e.g. VOL moving from its own pane
      // into the candle pane) otherwise leaves the existing instance
      // in its old pane forever — the creation loop below only adds
      // names that are absent. Removing an indicator also drops its
      // now-empty pane.
      if (!desired.has(ind.name) || shouldBeMain !== isMain) {
        chart.removeIndicator({ name: ind.name });
      }
    }
    const current = new Set(chart.getIndicators().map((i) => i.name));
    // VOL needs its own y-axis in the candle pane (see VOL_AXIS_ID
    // above): create it before the VOL indicator, drop it when VOL
    // is off. getYAxes filters by pane + id; createYAxis with an
    // existing id would just re-override it, so the existence check
    // keeps this a no-op on every other indicators change.
    const wantVol = desired.has('VOL');
    const volAxisExists = chart
      .getYAxes({ paneId: CANDLE_PANE_ID })
      .some((a) => a.id === VOL_AXIS_ID);
    if (wantVol && !volAxisExists) {
      chart.createYAxis({
        id: VOL_AXIS_ID,
        paneId: CANDLE_PANE_ID,
        position: 'right',
        inside: true,
        needWidget: false,
        gap: { top: 0, bottom: 0 },
        createRange: volAxisCreateRange,
      });
    } else if (!wantVol && volAxisExists) {
      chart.removeYAxis({ id: VOL_AXIS_ID });
    }
    for (const name of indicators) {
      if (!current.has(name)) {
        if (name === 'VOL') {
          // Own y-axis (see above): without it VOL shares the price
          // axis and crushes the candles.
          chart.createIndicator(
            { name, paneId: CANDLE_PANE_ID, yAxisId: VOL_AXIS_ID },
            true,
          );
        } else {
          // isStack=true is required for main-pane indicators: addIndicator
          // clears the other indicators in the pane when isStack is false,
          // so MA/EMA/BOLL sharing candle_pane would delete each other.
          chart.createIndicator(
            isMainPaneIndicator(name)
              ? { name, paneId: CANDLE_PANE_ID }
              : name,
            isMainPaneIndicator(name),
          );
        }
      }
    }
    // Re-render the legend after (re)creating indicators: their calc
    // results only exist now, and the render carrying the new
    // `indicators` prop ran before this effect (see indicatorTick).
    // (the bump goes through onIndicatorTick; the Chart effect that
    // calls setIndicators depends on [indicators] only, so this
    // cannot loop.)
    opts.onIndicatorTick();
  };

  /**
   * Fit a calendar range into the chart width, pinned to the latest
   * candle. The span is capped by the candles actually loaded (500 per
   * init load, more on scroll), so wide ranges on short intervals show
   * the widest available window.
   */
  const applyRange = (range: RangeId) => {
    cancelChartFling();
    if (!chart) return;
    const data = chart.getDataList();
    if (data.length === 0) return;
    const intervalMs = INTERVAL_MS[opts.getInterval()] ?? 0;
    if (intervalMs <= 0) return;
    const def = RANGES.find((r) => r.id === range);
    let count: number;
    if (range === 'all') {
      count = data.length;
    } else if (range === 'ytd') {
      const yearStart = new Date(new Date().getFullYear(), 0, 1).getTime();
      const inYear = data.filter((d) => d.timestamp >= yearStart).length;
      count = inYear > 0 ? inYear : data.length;
    } else if (def?.ms) {
      count = Math.min(
        data.length,
        Math.max(1, Math.ceil(def.ms / intervalMs)),
      );
    } else {
      count = data.length;
    }
    const width = container.clientWidth;
    if (width <= 0) return;
    const space = Math.min(50, Math.max(2, width / count));
    chart.setBarSpace(space);
    chart.scrollToRealTime();
  };

  /** Restore the default view (DEFAULT_RESET_RANGE, see above). */
  const resetView = () => {
    cancelChartFling();
    // 重設檢視 also restores the auto-fit price scale (item 7).
    manualPriceRange = null;
    applyPriceAxisRange();
    applyRange(DEFAULT_RESET_RANGE);
  };

  const disposeEngine = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('mousedown', onAxisPointerDown, true);
    window.removeEventListener('touchstart', onAxisPointerDown, true);
    window.removeEventListener('wheel', onAxisWheel, true);
    window.removeEventListener('dblclick', onAxisDblClick, true);
    window.removeEventListener('mousemove', onAxisPointerMove);
    window.removeEventListener('touchmove', onAxisPointerMove);
    window.removeEventListener('mousedown', onChartPanPointerDown, true);
    window.removeEventListener('touchstart', onChartPanPointerDown, true);
    window.removeEventListener('mousemove', onChartPanPointerMove);
    window.removeEventListener('touchmove', onChartPanPointerMove);
    window.removeEventListener('wheel', onWheelCancelFling, true);
    cancelChartFling();
    delete (window as unknown as { __pttInertia?: unknown }).__pttInertia;
    if (axisDragApplyRaf !== 0) {
      cancelAnimationFrame(axisDragApplyRaf);
      axisDragApplyRaf = 0;
    }
    axisDrag = null;
    resizeObserver?.disconnect();
    unsubscribeReplayHover();
    opts.crosshair.dispose();
    chart?.unsubscribeAction(
      'onCrosshairChange',
      opts.crosshair.handleCrosshairChange,
    );
    chart?.unsubscribeAction('onCrosshairChange', handleReplayCrosshair);
    // Stop any replay playback; bump the generation so in-flight
    // replay fetches drop their results instead of touching state.
    clearReplayTimer();
    clearYahooPoll();
    replayGen += 1;
    socket?.disconnect();
    socket = null;
    liveCallback = null;
    chart = null;
    dispose(container);
  };

  return {
    getChart,
    setSymbolInterval,
    setChartType,
    setIndicators,
    applyRange,
    resetView,
    setPriceRange,
    startReplay,
    playReplay,
    pauseReplay,
    stepReplay,
    stepBackReplay,
    setReplaySpeed,
    stopReplay,
    setPickLine,
    getLastVisibleBarTs,
    getPickLineX,
    setReplayPickingActive,
    dispose: disposeEngine,
  };
}
