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
import { OkxPublicSocket } from '@/lib/ws/okx';
import { OKX_BAR, toOkxInstId } from '@/lib/datasources/okx';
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
  type YAxisType,
} from '@/lib/chart-appearance';
import {
  buildThemeChartStyles,
  type ResolvedTheme,
} from '@/lib/theme';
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
  /** Whether the chart is currently visible in the page and browser tab. */
  getChartVisible: () => boolean;
  getChartType: () => ChartType;
  getIndicators: () => string[];
  /** Appearance for the one-time init styles; later changes go through Chart's appearance effect. */
  initialAppearance: AppearanceSettings;
  /** Resolved theme at init (dark | light); later changes go
   *  through Chart's appearance effect with the theme styles. */
  initialTheme?: ResolvedTheme;
  crosshair: CrosshairController;
  onLastTick?: (atMs: number) => void;
  onConnectionStatus?: (status: BinanceSocketStatus) => void;
  /**
   * OKX chart transport ('ws' while the OKX candle socket is live,
   * 'rest' while the 5s REST poll is serving, null when not on OKX).
   * The status bar uses it so the OKX label says "OKX WS" only when
   * data actually flows over the socket — the label used to be a
   * hardcoded "OKX 輪詢" regardless of transport (2026-12-10).
   */
  onOkxTransport?: (transport: 'ws' | 'rest' | null) => void;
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
   * The chart-pan tracker reads it to tell a chart pan (Idle /
   * Selected) apart from an overlay drag (Moving / Resizing) or a
   * drawing in progress (Drawing): the library resolves the press —
   * and the mode transitions — synchronously in the pointerdown
   * dispatch, so the mode is settled by the first move event.
   */
  getInteractionMode: () => InteractionMode;
}

export interface ChartEngine {
  getChart: () => Chart | null;
  /** Pause/resume REST polling when the chart is not visible. */
  setChartVisible: (visible: boolean) => void;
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
  /** Replay cursor scrub (TV-style, 2026-12-06): the blue cursor line
   *  is draggable during an active replay. getReplayCursorX is the
   *  line's pixel x (grab-zone hit-test); setReplayScrubActive stands
   *  the pan tracker down while a scrub drag is in flight;
   *  previewReplayScrub moves ONLY the line (drag feedback);
   *  cancelReplayScrubPreview puts it back on the start bar;
   *  commitReplayScrub re-anchors the replay at the dragged bar and
   *  resumes playback iff it was playing — backward drags are served
   *  in place (getBars scrub fast-path, fix2) so the dragged bar's
   *  pixel x never moves; forward drags past the frontier still
   *  need the init load, and `anchorX` (the release pixel x) lands
   *  the new start bar exactly there instead of mid-chart.
   *  getLiveLatestTs is the newest live bar (forward-drag clamp);
   *  isReplayPlaying is the timer state (drag-start snapshot, no
   *  stale closure). */
  getReplayCursorX: () => number | null;
  setReplayScrubActive: (active: boolean) => void;
  previewReplayScrub: (ts: number) => void;
  cancelReplayScrubPreview: () => void;
  commitReplayScrub: (ts: number, resume: boolean, anchorX?: number) => void;
  getLiveLatestTs: () => number | null;
  isReplayPlaying: () => boolean;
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
/** P3 (2026-12-10, mobile drag-jump fix): Manhattan distance (px)
 *  from the press point before the custom chart pan moves the
 *  price axis — matches klinecharts' CancelTap (5px Manhattan)
 *  in _touchMoveHandler, so the app pan and the library start
 *  moving on the same frame. */
const CHART_PAN_MIN_MANHATTAN_PX = 5;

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
  setChartVisible: () => {},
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
  getReplayCursorX: () => null,
  setReplayScrubActive: () => {},
  previewReplayScrub: () => {},
  cancelReplayScrubPreview: () => {},
  commitReplayScrub: () => {},
  getLiveLatestTs: () => null,
  isReplayPlaying: () => false,
  dispose: () => {},
};

/**
 * Apply the appearance y-axis scale type to the candle pane's price
 * axis (every y-axis there except the VOL axis). The type is the
 * axis `name` — klinecharts registers 'normal' / 'percentage' /
 * 'logarithm'; overrideYAxis recreates the axis widget only when
 * the name actually changes, otherwise it just merges + lays out,
 * so calling this on every appearance change is safe. A type switch
 * recreates the axis, which drops a held manual price range
 * (createRange) — the next drag re-applies it; acceptable for a
 * settings change.
 * Used at engine init (initialAppearance) and by Chart's appearance
 * effect on later changes. The VOL axis is never touched (targeted
 * by id, not by pane).
 */
export function applyPriceAxisType(chart: Chart, type: YAxisType): void {
  const axis =
    chart
      .getYAxes({ paneId: CANDLE_PANE_ID })
      .find((a) => a.id !== VOL_AXIS_ID) ?? null;
  if (!axis) return;
  chart.overrideYAxis({
    id: axis.id,
    paneId: CANDLE_PANE_ID,
    name: type,
  });
}

export function createChartEngine(
  container: HTMLDivElement,
  opts: ChartEngineOptions,
): ChartEngine {
  /** Live socket for the current view (null while unsubscribed). */
  let socket: BinanceKlineSocket | null = null;
  /** OKX candle socket for the current view (null while unsubscribed). */
  let okxSocket: OkxPublicSocket | null = null;
  let okxSubscription: { instId: string; bar: string } | null = null;
  /** Yahoo live-poll timer (null while unsubscribed / non-Yahoo). */
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let restPollSubscribed = false;
  let chartVisible = opts.getChartVisible();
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
  /** Scrub-commit stash (2026-12-06 replay-scrub-fix2): a backward
   *  scrub's truncated chart data (bars <= the dragged bar) plus
   *  the removed bars after it, in order. Same idea as the
   *  step-back stash: klinecharts v10 has no API to remove bars,
   *  so the commit re-runs the init load and the getBars fast-path
   *  serves this stash instead of fetching. The removed bars go
   *  back to the FRONT of the forward buffer (in place), so
   *  playback continues from the dragged bar. Consumed exactly
   *  once, synchronously, in getBars; cleared by resetReplayState. */
  let replayScrubStash: {
    list: KLineData[];
    removed: KLineData[];
  } | null = null;
  /** Forward-scrub anchor (2026-12-06 replay-scrub-fix2): the
   *  release pixel x of a scrub drag that went past the frontier.
   *  The bar is not in the chart yet, so the commit still needs
   *  the init load — but the load must NOT re-centre the start bar
   *  mid-chart (seedReplayOffset): after the load,
   *  applyScrubAnchor lands the new start bar exactly on this x.
   *  skipSeedReplayOffsetOnce suppresses the seed for that one
   *  load. Both are cleared by resetReplayState and by the load
   *  itself, so a stale anchor never applies to another session. */
  let pendingScrubAnchorX: number | null = null;
  let skipSeedReplayOffsetOnce = false;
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
  /** Real-time resting position validated once (2026-12-10 mobile
   *  pan TV parity): the mobile live view rests at a NEGATIVE
   *  diffBarCount (~-7.6 bars — the last bar sits ~7 bars past the
   *  pane's right edge, so the latest candles are off-screen and
   *  the first ~76px of a left drag only brings the last bar into
   *  view, reading as "44px per 120px drag" on
   *  getOffsetRightDistance). Desktop rests at the library's
   *  intended real-time spot (+8 bars / 80px) because the chart is
   *  always visible there; mobile is created while hidden
   *  (watchlist tab) and the library clamps the count against the
   *  degenerate (<=0) width, and nothing restores it when the pane
   *  becomes visible. The ResizeObserver below re-asserts the
   *  real-time position once, the first time the container is
   *  visible with data loaded. Once-only so a deliberate user
   *  scroll (e.g. right into negative territory) is never
   *  overridden by a later resize. */
  let realTimeRestValidated = false;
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
  /** Live data cached at replay start (2026-12-06
   *  replay-exit-offset-fix3): the full live list (a copy) the chart
   *  had before the replay init load truncated it. stopReplay serves
   *  it synchronously through the getBars fast-path below, so the
   *  chart shows live data + the restored offset immediately instead
   *  of waiting seconds for the /api/klines init fetch — the paused
   *  exit showed the replay price for ~5s while that fetch was in
   *  flight (2026-12-05 17:50 verification), even though the offset
   *  itself was already restored. A background refresh (reloadData
   *  on a timer) then fetches the freshest bars, since bars may have
   *  formed during the session. Stamped with the view it belongs to:
   *  the fast-path only serves it when the symbol / interval /
   *  source still match (a mid-replay switch must not get the old
   *  symbol's bars). Null = nothing cached. */
  let replayExitStash: {
    list: KLineData[];
    symbol: string;
    interval: string;
    source: string;
  } | null = null;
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
  /** Replay scrub is active (Chart owns the flag): the user is dragging
   *  the blue cursor line to re-anchor the replay. While set, the
   *  engine's chart-pan tracker must not start (or continue) a pan —
   *  same rule as replayPickingActive: a drag on the line is a LINE
   *  drag, not a chart pan. Without this, dragging the line pans the
   *  chart instead (probe 2026-12-06: offset 460 -> 610 on a 150px
   *  left drag) while the line never moves. */
  let replayScrubActive = false;
  const setReplayScrubActive = (active: boolean) => {
    replayScrubActive = active;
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
   *  `重播：週五 2026-12-04 20:05` pill on the time axis (the current
   *  replay time — the frontier, which is the start bar at session
   *  start; it advances with every step, see syncReplayScissors),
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
  /** Label text for the time-axis pill: the CURRENT replay time
   *  (the frontier, replayLastTs), NOT the start bar — Ryan
   *  2026-12-06 15:17: the pill stayed on the anchor time while
   *  the replay played / stepped. Updated on every frontier move
   *  (stepOnce / step-back / scrub commit) via syncReplayScissors.
   *  At session start the frontier IS the start bar, so the pill
   *  initially shows the start time (and a scrub commit re-anchors
   *  it to the new start, which is also the new frontier). */
  let replayLabelText = '';
  /** Last label pushed into the overlay (dedup for
   *  syncReplayScissors: the scissors y alone cannot dedup, a
   *  frontier step can leave the glyph on the same pixel row
   *  while the time still changes). */
  let lastReplayLabelText: string | null = null;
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
  /** Container-relative pixel x of the replay cursor line (for Chart's
   *  scrub hit-test). Mirrors getPickLineX: the line is anchored at
   *  the start bar (`replayCursor`); the value is the frontier close
   *  (any in-range price works — only the x is used). Null when no
   *  replay is active. */
  const getReplayCursorX = (): number | null => {
    if (!chart || replayCursor === null || replayLastClose === null)
      return null;
    try {
      const coord = chart.convertToPixel({
        timestamp: replayCursor,
        value: replayLastClose,
      });
      const c = Array.isArray(coord) ? coord[0] : coord;
      const x = c?.x;
      return typeof x === 'number' && Number.isFinite(x) ? x : null;
    } catch {
      return null;
    }
  };
  /** Move ONLY the cursor line to `ts` (scrub drag preview): the
   *  overlay point is overridden, the session state (replayCursor /
   *  replayLastTs / buffer) is untouched — the commit happens on
   *  pointerup via commitReplayScrub. No-op when no replay is active
   *  or the overlay is gone. The time-axis pill keeps the session's
   *  start time during the drag; the commit re-creates the overlay
   *  (and the label) at the new start. */
  const previewReplayScrub = (ts: number) => {
    if (
      replayCursor === null ||
      replayCursorOverlayId === null ||
      !chart
    )
      return;
    const list = chart.getDataList();
    const value =
      replayLastClose ??
      (list.length > 0 ? list[list.length - 1].close : 0);
    chart.overrideOverlay({
      id: replayCursorOverlayId,
      points: [{ timestamp: ts, value }],
    });
  };
  /** Put the cursor line back on the start bar (scrub cancelled). */
  const cancelReplayScrubPreview = () => {
    if (replayCursor === null) return;
    previewReplayScrub(replayCursor);
  };
  /** Commit a scrub drag: re-anchor the replay at the dragged bar
   *  and resume playback iff it was playing before the drag. No-op
   *  when no replay is active. A drag that went nowhere (same bar
   *  — e.g. a pure vertical drag) skips the re-anchor but still
   *  resumes: without this the replay would stay paused after a
   *  vertical drag that started while playing.
   *
   *  BACKWARD (ts <= the frontier, fix2 2026-12-06): the bar is
   *  already in the chart, so the commit is served IN PLACE — the
   *  chart's data is truncated to ts via the getBars scrub
   *  fast-path and the offset grows by the removed bars' width,
   *  which holds the dragged bar's pixel x exactly (the mirror of
   *  compensateReplayScroll / the step-back offset rule). The
   *  previous version re-ran the full startReplay init load, whose
   *  seedReplayOffset re-centred the new start bar mid-chart: the
   *  line "snapped back" to its old x and the content shifted by
   *  the drag distance (live 2026-12-06 15:17), and the init load
   *  also re-fit the price axis (the ~1s "zoomed layout" flash).
   *  No init load here means no re-seed, no re-fit, no flash.
   *
   *  FORWARD (ts past the frontier): the bar is not in the chart
   *  yet, so the init load is still needed — startReplay with the
   *  release pixel x as the anchor (see pendingScrubAnchorX):
   *  the load skips the seed and lands the new start bar exactly
   *  on the dragged x instead of mid-chart. */
  const commitReplayScrub = (ts: number, resume: boolean, anchorX?: number) => {
    if (replayCursor === null || !chart) return;
    if (ts === replayCursor) {
      if (resume) playReplay();
      return;
    }
    if (replayLastTs !== null && ts <= replayLastTs) {
      const list = chart.getDataList();
      const idx = list.findIndex((b) => b.timestamp === ts);
      if (idx >= 0) {
        replayCursor = ts;
        replayScrubStash = {
          list: list.slice(0, idx + 1),
          removed: list.slice(idx + 1),
        };
        reloadData();
        if (resume) playReplay();
        return;
      }
      // Defensive: the bar is not in the chart after all — fall
      // through to the init-load path below.
    }
    startReplay(ts, { anchorX });
    if (resume) playReplay();
  };
  /** Land a forward-scrub start bar on its dragged pixel x (see
   *  pendingScrubAnchorX): after the init load, measure the new
   *  start bar's x and shift the offset by the difference. Growing
   *  the offset moves bars left (the step-back rule), so a positive
   *  delta (line too far right) grows it. Runs in the same load
   *  task as the seed skip, so no intermediate frame is painted.
   *  Always clears the flags, even on failure. */
  const applyScrubAnchor = () => {
    const anchorX = pendingScrubAnchorX;
    pendingScrubAnchorX = null;
    skipSeedReplayOffsetOnce = false;
    if (
      anchorX === null ||
      replayCursor === null ||
      replayLastClose === null ||
      !chart
    )
      return;
    try {
      const coord = chart.convertToPixel({
        timestamp: replayCursor,
        value: replayLastClose,
      });
      const c = Array.isArray(coord) ? coord[0] : coord;
      const x = c?.x;
      if (typeof x !== 'number' || !Number.isFinite(x)) return;
      const delta = x - anchorX;
      if (delta !== 0) {
        chart.setOffsetRightDistance(
          chart.getOffsetRightDistance() + delta,
        );
      }
    } catch {
      // Leave the seeded view; the session state is still correct.
    }
  };
  /** Latest live bar's timestamp, from the fix3 exit stash (the live
   *  data cached at replay start). A forward scrub drag is clamped
   *  to it: the replay cannot start past the newest live bar the
   *  session knows. Null when nothing was cached. */
  const getLiveLatestTs = (): number | null => {
    const list = replayExitStash?.list;
    if (!list || list.length === 0) return null;
    return list[list.length - 1].timestamp;
  };
  /** Is the replay timer running (drag-start snapshot — the engine
   *  owns the timer, so Chart never reads a stale closure). */
  const isReplayPlaying = (): boolean => replayTimer !== null;
  /** Push the current scissors price into the overlay (deduped on the
   *  pixel row AND the label: the price is the crosshair's while it
   *  is over the main pane, else the last replay bar's close; the
   *  label is the current frontier time — see replayLabelText). */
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
    // The pill follows the frontier: refresh the label from the
    // current frontier time before the dedup check, so a step that
    // leaves the glyph on the same pixel row still pushes the new
    // time (a flat close would otherwise freeze the pill).
    const labelTs = replayLastTs ?? replayCursor;
    if (labelTs !== null) replayLabelText = formatReplayTime(labelTs);
    if (y === lastScissorsPixelY && replayLabelText === lastReplayLabelText)
      return;
    lastScissorsPixelY = y;
    lastReplayLabelText = replayLabelText;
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
    lastReplayLabelText = replayLabelText;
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
  // The theme styles layer last: control-point borders are white
  // on dark, mid-grey on light.
  let chart: Chart | null = init(container, {
    styles: {
      ...DARK_STYLES,
      ...buildAppearanceStyles(opts.initialAppearance),
      ...buildThemeChartStyles(opts.initialTheme ?? 'dark'),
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

  // Y-axis scale type from the saved appearance (item 6): the
  // Styles object has no y-axis-type field, so it goes through
  // overrideYAxis here; later changes go through Chart's
  // appearance effect via the same helper.
  applyPriceAxisType(chart, opts.initialAppearance.yAxisType);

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
    if (disposed || !chart) return;
    // A tool is armed / a drag / menu / dialog owns the gesture: the
    // press belongs to that flow, not to an axis zoom. Without this
    // guard the handler claims (stopPropagation + preventDefault) a
    // touchstart on the price axis while drawing, so the library never
    // sees the tap that should place/complete the draw point — the
    // preview point is set but the draw stays "waiting for point 2",
    // and the next tap moves the point (the rectangle "bounces" away
    // from the edge). Same guard list as the main-pane pan's move
    // phase; the axis zoom itself never engaged while armed anyway
    // (the drawing flow's move handler starves its move listener).
    const mode0 = opts.getInteractionMode();
    if (
      mode0 === 'Drawing' ||
      mode0 === 'Moving' ||
      mode0 === 'Resizing' ||
      mode0 === 'ContextMenu' ||
      mode0 === 'Editing'
    )
      return;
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

  // ---- Main-pane vertical pan: RESTORED 2026-12-06 (Ryan: "上下左右都可以拖動、但不要飄移") ----
  /**
   * klinecharts' own main-pane vertical scroll (_processMainScrollingEvent
   * in index.esm.js) only shifts a y-axis when the axis is manual
   * (!getAutoCalcTickFlag) AND scrollZoomEnabled — and createOrOverrideYAxis
   * resets autoCalc to true on every call, while this app turns the price
   * axis' scrollZoomEnabled off for the anchored axis zoom above. So a
   * vertical drag on the main pane never moves the price scale out of the
   * box. The engine does it itself (since 2026-11-27), translating the
   * held manualPriceRange by (dy / paneHeight) * range — content follows
   * the finger 1:1, and the range stays manual until reset / axis
   * double-click / symbol switch clears it, exactly like an axis zoom.
   *
   * No release fling in any direction (Ryan 2026-12-06: 都不要飄移):
   * the 2026-11-27 version also flung the price scale after release,
   * and Ryan found that sliding unusable, so 9e55b6c1 removed the whole
   * vertical path (which locked vertical entirely). This restore brings
   * back only the 1:1 drag translation — on release the price range
   * stops dead, no vertical fling. The horizontal fling (a separate
   * feature Ryan approved and tuned on 2026-11-29, "可以慢一點點")
   * was removed the same day (2026-12-06: 都不要飄移), so a flick in
   * any direction stops dead on release and never drifts the price
   * scale.
   *
   * The horizontal part of the drag stays with the library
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
    // P2 hardening (2026-12-10, mobile drag-jump fix): a pan that
    // was cancelled mid-gesture (mode became a drag / drawing)
    // must not leave a pending rAF apply behind — it would push
    // the pan's range after the handoff and move the axis under
    // the drag. The completion path (pointerup) cancels it too.
    if (axisDragApplyRaf !== 0) {
      cancelAnimationFrame(axisDragApplyRaf);
      axisDragApplyRaf = 0;
    }
    chartPan = null;
  };
  const onChartPanPointerDown = (e: MouseEvent | TouchEvent) => {
    if (disposed || !chart) return;
    // Replay picking / scrub owns the gesture: a drag moves the pick
    // line (picking) or the cursor line (scrub), not the chart (see
    // replayPickingActive / replayScrubActive above).
    if (replayPickingActive || replayScrubActive) return;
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
    // Picking / scrub started mid-pan (e.g. the button was hit while a
    // drag was in flight): hand the gesture to the pick / cursor line.
    if (replayPickingActive || replayScrubActive) {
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
    // P3 (2026-12-10, mobile drag-jump fix): do not pan until the
    // finger / pointer has moved past the library's CancelTap
    // (5px Manhattan) from the press point — the library ignores
    // moves below it, so the app pan must too, or the first frames
    // move the axis while the library still treats the gesture as
    // a tap. Below the threshold the gesture is a tap, not a pan:
    // leave chartPan.moved false and do not touch the range.
    const manhattan =
      Math.abs(p.x - chartPan.startX) +
      Math.abs(p.y - chartPan.containerTop - chartPan.startY);
    if (manhattan < CHART_PAN_MIN_MANHATTAN_PX) return;
    // Any displacement counts as a move — the old code only set this on
    // the vertical path, so a horizontal-only drag never flung (probe).
    if (p.x !== chartPan.startX || p.y !== chartPan.startY)
      chartPan.moved = true;
    // Vertical pan (restored 2026-12-06, 1:1, no inertia): translate
    // the base range captured at pointerdown by (dy / paneHeight) *
    // range. The touch default is suppressed while a vertical drag is
    // in flight, exactly as before, so the page never scrolls under
    // the finger during a chart drag.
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
    if (pan?.moved) {
      if (axisDragApplyRaf !== 0) {
        cancelAnimationFrame(axisDragApplyRaf);
        axisDragApplyRaf = 0;
      }
      applyPriceAxisRange();
    }
    chartPan = null;
    // Touch: the library's own touch fling starts in its touchend
    // handler (container handlers run before this window handler).
    // Cancel it UNCONDITIONALLY — there is no release fling at all
    // (Ryan 2026-12-06: 都不要飄移), so the library's fling must
    // never run either. It used to be cancelled only when our fling
    // started, so a tiny touch grab that our distance gate rejected
    // still slid on the library's fling (~16px after a 10px grab,
    // probe 2026-11-29).
    // scrollByDistance(0, 0) is a no-op when no library fling runs.
    if (pan && pan.touchId !== null) chart?.scrollByDistance(0, 0);
    // No release fling in any direction (Ryan 2026-12-06: 都不要飄移):
    // the view stops dead where the pointer stopped. The library's
    // own touch fling was already cancelled above.
  };
  window.addEventListener('mousedown', onChartPanPointerDown, true);
  window.addEventListener('touchstart', onChartPanPointerDown, {
    capture: true,
    passive: false,
  });


  // First load generation (see loadEpoch).
  loadEpoch += 1;
  chart.setSymbol({ ticker: opts.getSymbol(), pricePrecision: 2, volumePrecision: 0 });
  chart.setPeriod(periodFor(opts.getInterval()));

  // ---- REST live polling (Yahoo / OKX fallback) ---------------------
  // Yahoo uses REST polling; OKX polls only while its WebSocket is down.
  // The last bar is polled every 5s
  // through /api/klines (limit=2). Both returned bars are fed through
  // liveCallback so the forming bar updates and a new bar appends —
  // the same callback the Binance socket uses, so the chart treats
  // them identically. The route's 15s intraday cache means most polls
  // are cache hits; a failed poll is ignored and retried next tick.
  const clearRestPoll = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
  const disconnectOkxSocket = () => {
    const oldSocket = okxSocket;
    okxSocket = null;
    if (oldSocket && okxSubscription) {
      oldSocket.unsubscribeCandles(okxSubscription.instId, okxSubscription.bar);
    }
    okxSubscription = null;
    oldSocket?.disconnect();
    opts.onOkxTransport?.(null);
  };
  const startRestPoll = () => {
    clearRestPoll();
    if (
      !restPollSubscribed ||
      !chartVisible ||
      !opts.getChartVisible() ||
      replayCursor !== null ||
      (opts.getSource() !== 'yahoo' && opts.getSource() !== 'okx')
    ) return;
    void pollRestLastBar();
    pollTimer = setInterval(() => {
      void pollRestLastBar();
    }, 5000);
  };
  const setChartVisible = (visible: boolean) => {
    chartVisible = visible;
    if (!visible) {
      clearRestPoll();
      return;
    }
    startRestPoll();
  };
  const pollRestLastBar = async (): Promise<void> => {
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
      // ---- scrub-commit fast path (2026-12-06 replay-scrub-fix2) ----
      // commitReplayScrub stashed the chart's own data truncated to
      // the dragged bar, plus the removed bars after it; serve it
      // directly (no network) and re-anchor the session in place.
      // Fully synchronous (no await before the return), so the
      // commit is one atomic view update. Deliberately skips the
      // rest of the init branch: no onInitLoad (no drawing restore
      // — the replay cursor overlay must survive), no
      // fetchReplayPage (the buffer stays valid, with the removed
      // bars unshifted to its front), no createReplayCursorLine
      // (the overlay already exists — re-creating it would leak a
      // duplicate) and, crucially, NO seedReplayOffset (the
      // re-centring that made the line "snap back" to mid-chart
      // and shifted the content by the drag distance, live
      // 2026-12-06 15:17) and no data replacement (no price-axis
      // re-fit flash).
      // Offset: removing N bars shifts every remaining bar N *
      // barSpace to the right (see the step-back comment), so grow
      // the offset by N * barSpace to hold the dragged bar's pixel
      // x — the mirror of compensateReplayScroll.
      if (type === 'init' && replayScrubStash !== null) {
        const stash = replayScrubStash;
        replayScrubStash = null;
        if (replayCursor === null || stash.list.length === 0) {
          // Replay ended between the stash and the load (a symbol
          // switch clears the stash in resetReplayState, so this
          // is defensive only): fall through to the normal fetch.
        } else {
          const list = stash.list;
          const removed = stash.removed;
          replayLastTs = list[list.length - 1].timestamp;
          replayLastClose = list[list.length - 1].close;
          // In place: an in-flight fetchReplayPage pushes to this
          // same array, so never reassign it.
          replayBuffer.unshift(...removed);
          callback(list, { backward: false, forward: true });
          if (chart && removed.length > 0) {
            const barSpace = chart.getBarSpace().bar;
            if (barSpace > 0) {
              chart.setOffsetRightDistance(
                chart.getOffsetRightDistance() + removed.length * barSpace,
              );
            }
          }
          // Move the cursor line to the new start bar (the preview
          // already put the point here; this makes it exact) and
          // refresh the pill to the new frontier time.
          if (replayCursorOverlayId !== null && chart) {
            chart.overrideOverlay({
              id: replayCursorOverlayId,
              points: [{ timestamp: replayCursor, value: replayLastClose }],
            });
          }
          syncReplayScissors();
          opts.onLastKline(list[list.length - 1]);
          emitReplay();
          return;
        }
      }
      // ---- exit-restore fast path (2026-12-06
      // replay-exit-offset-fix3) ----
      // stopReplay stashed the pre-replay live data; serve it
      // synchronously so the chart shows live data + the restored
      // offset immediately, instead of waiting seconds for the
      // /api/klines init fetch (the paused-state exit showed the
      // replay price for ~5s while that fetch was in flight).
      // Consumed exactly once. Deliberately skips onInitLoad (no
      // drawing wipe — overlays survive the data swap, like the
      // step-back path); the header is updated here, and a
      // background refresh (reloadData on a timer) fetches the
      // freshest bars, with the existing pendingExitRestore
      // re-applying the offset on that load. Guarded by
      // replayCursor === null (an exit, not a replay load) and by
      // the stash's symbol / interval / source stamp.
      if (type === 'init' && replayExitStash !== null && replayCursor === null) {
        const stash = replayExitStash;
        replayExitStash = null;
        const sameView =
          stash.symbol === opts.getSymbol() &&
          stash.interval === opts.getInterval() &&
          stash.source === opts.getSource();
        if (sameView && stash.list.length > 0) {
          const list = stash.list;
          initOk = true;
          opts.onLoadError(null);
          opts.onLastKline(list[list.length - 1]);
          callback(list, {
            backward: false,
            forward: list.length >= HISTORY_LIMIT,
          });
          // Offset: the sync restore in resetReplayState already
          // set it, and _addData('init') re-sets it to its current
          // value — but re-assert it explicitly so the view is the
          // live offset even if a writer landed between. Do NOT
          // clear pendingExitRestore: the background refresh below
          // re-applies it on its init load.
          if (chart && pendingExitRestore !== null) {
            chart.setOffsetRightDistance(pendingExitRestore);
          }
          // Background refresh: fetch the freshest bars (bars may
          // have formed during the replay). Deferred a tick so it
          // does not re-enter setDataLoader while this load is
          // still being processed. Guarded: a new replay or
          // dispose cancels it.
          setTimeout(() => {
            if (!disposed && replayCursor === null) reloadData();
          }, 0);
          return;
        }
        // Mismatched / empty stash: discard, fall through to the
        // normal fetch.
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
          // created at its final position. Skipped for a forward
          // scrub commit (skipSeedReplayOffsetOnce): the load must
          // not re-centre the start bar mid-chart — applyScrubAnchor
          // below lands it on the dragged x instead.
          if (replayCursor !== null && !skipSeedReplayOffsetOnce)
            seedReplayOffset();
          opts.onInitLoad();
          // (Re)create the TV-style replay marker AFTER the init-load
          // restoreDrawings wipe (see createReplayCursorLine): fixed
          // at the START bar, with the start-time label + scissors.
          if (replayCursor !== null && replayLastTs !== null) {
            createReplayCursorLine(klines[klines.length - 1].close);
          }
          // Forward scrub commit: land the new start bar on its
          // dragged pixel x (see pendingScrubAnchorX). No-op unless
          // a scrub anchor is pending.
          if (replayCursor !== null) applyScrubAnchor();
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
        // fix2 (scrub fix2): same for a failed scrub load — a stale
        // anchor must never land a later session's start bar.
        pendingScrubAnchorX = null;
        skipSeedReplayOffsetOnce = false;
      }
    },
    subscribeBar: ({ callback }) => {
      liveCallback = callback;
      // Replay mode: no live socket — bars are fed one by one from
      // the replay buffer (stepOnce) through liveCallback.
      if (replayCursor !== null) {
        restPollSubscribed = false;
        clearRestPoll();
        socket?.disconnect();
        socket = null;
        disconnectOkxSocket();
        opts.onConnectionStatus?.('closed');
        return;
      }
      socket?.disconnect();
      socket = null;
      disconnectOkxSocket();
      restPollSubscribed = false;
      clearRestPoll();
      // The last init load delivered no data (unknown/delisted symbol):
      // do not open a socket that can never receive candles.
      if (!initOk) {
        opts.onConnectionStatus?.('closed');
        return;
      }
      // Yahoo remains REST polled. OKX prefers its public candle socket
      // and uses the same poll only while that socket is unavailable.
      if (opts.getSource() === 'yahoo') {
        restPollSubscribed = true;
        if (chartVisible && opts.getChartVisible()) startRestPoll();
        return;
      }
      if (opts.getSource() === 'okx') {
        const instId = toOkxInstId(opts.getSymbol());
        const bar = OKX_BAR[opts.getInterval()];
        if (!instId || !bar) {
          restPollSubscribed = true;
          opts.onOkxTransport?.('rest');
          if (chartVisible && opts.getChartVisible()) startRestPoll();
          return;
        }
        const newOkxSocket = new OkxPublicSocket();
        okxSocket = newOkxSocket;
        okxSubscription = { instId, bar };
        newOkxSocket.subscribeCandles(instId, bar, ({ row }) => {
          const timestamp = Number(row[0]);
          const open = Number.parseFloat(String(row[1]));
          const high = Number.parseFloat(String(row[2]));
          const low = Number.parseFloat(String(row[3]));
          const close = Number.parseFloat(String(row[4]));
          const volume = Number.parseFloat(String(row[5]));
          if (!Number.isFinite(timestamp) || !Number.isFinite(close)) return;
          const kline: Kline = {
            timestamp,
            open,
            high,
            low,
            close,
            volume,
            closed: row[8] === '1' || row[8] === 1,
          };
          liveCallback?.(kline as KLineData);
          opts.onLastKline(kline as KLineData);
          const now = Date.now();
          if (now - lastTickReport >= 1000) {
            lastTickReport = now;
            opts.onLastTick?.(now);
          }
        });
        newOkxSocket.connect((status) => {
          if (okxSocket !== newOkxSocket) return;
          opts.onConnectionStatus?.(status);
          if (status === 'live') {
            restPollSubscribed = false;
            opts.onOkxTransport?.('ws');
            clearRestPoll();
          } else {
            restPollSubscribed = true;
            opts.onOkxTransport?.('rest');
            if (chartVisible && opts.getChartVisible()) startRestPoll();
          }
        });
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
      restPollSubscribed = false;
      clearRestPoll();
      socket?.disconnect();
      socket = null;
      disconnectOkxSocket();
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
    lastReplayLabelText = null;
    replayStepBackStash = null;
    replayScrubStash = null;
    pendingScrubAnchorX = null;
    skipSeedReplayOffsetOnce = false;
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
  const startReplay = (ts: number, scrub?: { anchorX?: number }) => {
    if (!chart) return;
    // fix3: cache the live data before the replay init load
    // truncates it (see replayExitStash). Only on a fresh start —
    // if a session was somehow active the chart holds replay data,
    // not live data. A copy: the chart's list is replaced by the
    // init load, so the cached array is never mutated by replay.
    if (replayCursor === null) {
      const live = chart.getDataList();
      if (live.length > 0) {
        replayExitStash = {
          list: live.slice(),
          symbol: opts.getSymbol(),
          interval: opts.getInterval(),
          source: opts.getSource(),
        };
      }
    }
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
    // fix2 (scrub fix2): a forward scrub commit passes its release
    // pixel x — the init load must skip the mid-chart seed and
    // land the new start bar on the dragged x (see
    // pendingScrubAnchorX / applyScrubAnchor). Set AFTER
    // resetReplayState, which clears these flags.
    if (scrub?.anchorX !== undefined && scrub.anchorX !== null) {
      pendingScrubAnchorX = scrub.anchorX;
      skipSeedReplayOffsetOnce = true;
    }
    emitReplay();
    reloadData();
  };
  const stopReplay = () => {
    if (replayCursor === null) return;
    resetReplayState();
    emitReplay();
    reloadData();
  };

  /** Re-assert the library's real-time resting position once the
   *  container is visible (see realTimeRestValidated): if the
   *  last-bar count is meaningfully negative, the latest candles
   *  are off-screen right (the mobile hidden-create clamp) and the
   *  first left drag's offset reads short. scrollToRealTime lands
   *  at the initial right offset (80px / +8 bars), where the last
   *  bar is visible and a left drag moves the offset 1:1 from the
   *  first pixel. No-op during replay (the seeded replay margin
   *  owns the offset then), while a pan is in flight (never fight
   *  the user's gesture), and after the one validation. The count
   *  is derived from the visible range (realTo - dataCount - 0.5)
   *  because getOffsetRightDistance clamps negatives to 0 and
   *  cannot see a negative count. */
  const restoreRealTimeRestingPosition = (): void => {
    if (
      disposed ||
      !chart ||
      realTimeRestValidated ||
      replayCursor !== null ||
      chartPan !== null
    )
      return;
    if (container.clientWidth <= 0) return;
    const list = chart.getDataList();
    if (list.length === 0) return;
    const range = chart.getVisibleRange();
    const derived = range.realTo - list.length - 0.5;
    realTimeRestValidated = true;
    if (derived < -0.5) {
      // Defer one frame: a scrollToRealTime issued synchronously
      // inside the ResizeObserver callback does not stick (trace
      // 2026-12-10: derived=-7.5 computed, scroll called, yet
      // lastDiff stayed -7.6 — the layout the observer fired for
      // is still settling and re-clamps the count). rAF runs after
      // the new layout is committed, so the scroll lands.
      requestAnimationFrame(() => {
        if (disposed || !chart || replayCursor !== null || chartPan !== null) return;
        chart.scrollToRealTime();
      });
    }
  };

  resizeObserver = new ResizeObserver(() => {
    chart?.resize();
    restoreRealTimeRestingPosition();
  });
  resizeObserver.observe(container);

  const getChart = () => chart;

  const setSymbolInterval = () => {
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
      if (prev.source !== source && prev.symbol === symbol && prev.interval === interval) {
        // Source-only switch (Binance BTCUSDT -> OKX BTCUSDT): neither
        // setter moved, so klinecharts never fires getBars("init") and
        // never re-runs subscribeBar — the chart keeps the old source's
        // candles and live feed. The same gap bites on mount: the page
        // restores a saved OKX view after the engine already issued a
        // Binance init load, the change branch bumps loadEpoch (orphaning
        // that load) and no OKX load is ever issued, leaving the chart
        // blank. Force a fresh init load through the existing reload
        // path (setDataLoader -> resetData -> init load + resubscribe).
        reloadData();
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
    clearRestPoll();
    replayGen += 1;
    socket?.disconnect();
    socket = null;
    disconnectOkxSocket();
    liveCallback = null;
    chart = null;
    dispose(container);
  };

  return {
    getChart,
    setChartVisible,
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
    getReplayCursorX,
    setReplayScrubActive,
    previewReplayScrub,
    cancelReplayScrubPreview,
    commitReplayScrub,
    getLiveLatestTs,
    isReplayPlaying,
    dispose: disposeEngine,
  };
}
