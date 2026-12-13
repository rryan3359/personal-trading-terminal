/**
 * lib/drawing-controller.ts — DrawingController (MASTER TASK Phase 3 Step 7).
 *
 * Owns the drawing core that used to live inline in
 * components/Chart.tsx: overlayCreate / armOverlay / restoreDrawings,
 * selection (refreshSelected / applyEdit / deleteSelected /
 * copySelected / bringToFront / sendToBack), text annotations
 * (syncTextAnnotation / syncAllTextAnnotations), deselect /
 * resetChartClickOverlay / finishDrawing / currentOverlayMode, the
 * settings-dialog handlers (dialogDraftFromSelected / openDialogFor /
 * closeDialog / applyDialog) and the object-list handlers
 * (refreshObjectList / toggleListCheck / handleListRowClick /
 * patchStoredOverlay / toggleListVisible / toggleListLock /
 * deleteListOverlay / batchListAction / toggleObjectList).
 * Pure TypeScript, no React: Chart holds a single instance in a ref.
 *
 * Behaviour is unchanged from the inline version:
 * - Selection lives in a controller ref and is mirrored to Chart's
 *   React state through onSelectionChange (floating bar / dialog
 *   rendering only); the mode follow on deselect (Selected -> Idle)
 *   runs here, next to the selection it observes.
 * - The dialog draft state stays in Chart: openDialogFor hands the
 *   built draft to onDialogOpen, closeDialog reports through
 *   onDialogClose; the pending-text id (a just-drawn standalone text
 *   annotation removed when its dialog closes empty) lives here.
 * - The object list is a projection of readMergedList, mirrored to
 *   Chart through onObjectListChange; the checked set lives here and
 *   is pruned by refreshObjectList. The panel open state stays in
 *   Chart (read / written through getObjectListOpen /
 *   setObjectListOpen).
 * - The style helpers (parseLineColor / logicalLineStyle /
 *   stylesForOverlay / defaultPriceLabel / isHorizontalTool) move
 *   here from Chart (Step 3 left them for Step 7); parseLineColor
 *   and logicalLineStyle are exported for Chart's lineParsers
 *   injection into the persistence layer. SelectedOverlayState moves
 *   here too; Chart re-exports it.
 * - Persist results reach Chart through onSaveWarning (same rule as
 *   Chart's persistDrawings wrapper: a skipped write leaves the
 *   banner untouched).
 * - History notifications still come from the DrawingHistoryManager
 *   itself (its onChange callback, wired by Chart); there is no
 *   separate onHistoryChange dep here.
 */

import type {
  Chart,
  DeepPartial,
  Overlay,
  OverlayCreate,
  OverlayMode,
  OverlayStyle,
} from 'klinecharts';
import {
  DRAWING_TOOLS,
  INTERVAL_MS,
  extendForOverlay,
  lineFamilyOf,
  orderPointsForExtend,
  overlayNameForExtend,
  type DrawingTool,
  type ExtendId,
  type LineEndMarker,
  type LineFamily,
  type LineStyleId,
  type StatsLabelMode,
} from '@/lib/chart-config';
import {
  FIB_LEVEL_COLORS,
  GANN_FAN_ANGLES,
  cancelRectangleDrag as cancelRectangleDragInTheme,
  cancelRayDrag as cancelRayDragInTheme,
  computeRectanglePoints,
  consumeRayDragCancelled,
  consumeRectangleDragCancelled,
  fibExtendOf,
  fibLevelsOf,
  gannExtendOf,
  gannOptionsOf,
  hexToRgba,
  isFibTool,
  isGannTool,
  isPatternTool,
  isPitchforkTool,
  isPositionTool,
  isRayDragCancelled,
  markPositionDragEnd,
  markPositionDragStart,
  markRayDragEnd,
  markRayDragStart,
  markRayLineDragEnd,
  markRayLineDragStart,
  markRectangleDragEnd,
  markRectangleDragStart,
  measureStatsLines,
  normalizeRectanglePoints,
  pitchExtendOf,
  pitchOptionsOf,
  patternOptionsOf,
  rectangleControlPoint,
  setSelectedOverlayForPoints,
} from '@/lib/chart-theme';
import {
  readPositionSettings,
  type PositionSettings,
} from '@/lib/position-calc';
import {
  continuousPointsToPixels,
  msPerPixelX,
} from '@/lib/continuous-x';
import {
  bodyDragSnapShift,
  createDragMagnetGate,
  createStickyMagnet,
  dragMagnetCandle,
  dragMagnetEngaged,
  dragMagnetReleaseTarget,
  dragMagnetTarget,
  magnetGlideSettled,
  snapDragMagnetCursor,
  stepDragMagnet,
  stepMagnetGlide,
  stickyMagnetValue,
  type DragMagnetGate,
  type StickyMagnet,
} from '@/lib/drawing-drag-magnet';
import {
  POSITION_DEFAULTS,
  POSITION_V2,
  clampPositionPoints,
  computePoints,
  createPositionPointsFromDraw,
  migratePositionPoints,
  positionControlIdFromPointIndex,
  positionControlPoint,
  resolveTickSize,
  type PositionControlId,
  type PositionCursor,
  type PositionPoint,
  type PositionSnapConfig,
} from '@/lib/position-v2';
import type { InteractionModeController } from '@/lib/chart-interaction-mode';
import type { DrawingHistoryManager } from '@/lib/drawing-history';
import {
  isInView,
  MEASURE_NAME,
  normalizeZLevels,
  parseOverlayText,
  parseVisibleIntervals,
  TEXT_ANNOTATION_NAME,
  toSavedOverlay,
  validateSavedOverlay,
  type OverlayLineParsers,
} from '@/lib/drawing-model';
import type { DrawingPersistence } from '@/lib/drawing-persistence';
import type {
  DrawingGlobalState,
  GlobalDrawingFlags,
} from '@/lib/drawing-global-state';
import type { DrawingMultiSelect } from '@/lib/drawing-multiselect';
import {
  applyShiftConstrainOnMoveEnd,
  applyShiftShapeConstrainOnMoveEnd,
  isConstrainableTool,
  isShapeConstrainableTool,
} from '@/lib/drawing-shift-constrain';
import {
  computeDragDelta,
  dominantAxis,
  lockPointsToAxis,
  shiftPoints,
  type AxisLock,
} from '@/lib/drawing-axis-lock';
import {
  alignTargets,
  boundsOf,
  distributeTargets,
  type AlignBox,
  type AlignMode,
} from '@/lib/drawing-align';
import { nudgeStepFor, type NudgeDirection } from '@/lib/drawing-nudge';
import {
  DEFAULT_OVERLAY_STYLE,
  DEFAULT_OVERLAY_TEXT,
  drawingsKey,
  loadDrawingsStore,
  newOverlayId,
  recordDeletedDrawingIds,
  saveDrawingsStore,
  saveLastOverlayStyleForTool,
  saveLastPositionInputs,
  saveLastTextStyleForTool,
  type MagnetMode,
  type OverlayStylePatch,
  type OverlayText,
  type SavedOverlay,
  type ToolMemory,
} from '@/lib/store';
import {
  INTERVAL_LABELS,
  type DataSourceId,
  type Interval,
} from '@/lib/types';
import type {
  ObjectListBatchAction,
  ObjectListItem,
} from '@/components/ObjectList';
import type {
  DialogTab,
  OverlayDialogDraft,
} from '@/components/OverlaySettingsDialog';

/** Snapshot of one selected overlay for the floating edit bar and the
 *  settings dialog. Points/text/visibility/extend are read from the
 *  live overlay (extend is derived from the overlay name + point order). */
export interface SelectedOverlayState {
  id: string;
  name: string;
  color: string;
  opacity: number;
  size: number;
  style: LineStyleId;
  lock: boolean;
  visible: boolean;
  /** undefined = shown on every interval. */
  visibleIntervals: string[] | undefined;
  fillOpacity: number;
  isRect: boolean;
  zLevel: number;
  points: Array<{ timestamp: number; value: number }>;
  /** Attached text. null = none. */
  text: OverlayText | null;
  /** simpleTag only: Y-axis tag text ('' = show the price). */
  tagText: string;
  extend: ExtendId;
  /** Show the price on the right Y axis (needDefaultYAxisFigure). */
  priceLabel: boolean;
  rectBorder: boolean;
  rectMiddleLine: boolean;
  rectFill: boolean;
  /** Closed geometry shapes (ellipse, triangle): fill on/off. */
  fill: boolean;
  /** Stage F: explicit fill colour for closed shapes (null = the
   *  fill follows the line colour). */
  fillColor: string | null;
  /** Stage F: line-tool end markers (segment / straightLine /
   *  rayLine / arrow). */
  markerStart: LineEndMarker;
  markerEnd: LineEndMarker;
  /** Stage F: line-tool midpoint dot. */
  midDot: boolean;
  /** Stage F: line-tool stats label visibility. */
  statsLabel: StatsLabelMode;
  fibTrendline: boolean;
  fibLevelColors: string[];
  fibExtend: 'left' | 'right' | 'both';
  fibBackground: boolean;
  fibLevelText: boolean;
  /** Fibonacci levels (ratios, or sequence numbers for time zones). */
  fibLevels: number[];
  /** Fibonacci: per-level on/off, parallel to fibLevels (missing = on). */
  fibLevelEnabled: boolean[];
  /** Pitchfork: line extension, median/outer visibility, median bold. */
  pitchExtend: 'none' | 'right' | 'both';
  showMedian: boolean;
  showOuter: boolean;
  medianBold: boolean;
  /** Gann fan: line extension, per-angle visibility, 1x1 bold, angle labels. */
  gannExtend: 'none' | 'right' | 'both';
  gannAnglesEnabled: boolean[];
  gannMainBold: boolean;
  gannAngleText: boolean;
  /** Gann square/box: grid divisions, diagonals, midlines, scale labels. */
  gannGrid: number;
  gannShowDiagonal: boolean;
  gannShowMidlines: boolean;
  gannShowLabels: boolean;
  /** Pattern tools: point labels, neckline, dashed AD/XD, ratios. */
  patternShowLabels: boolean;
  patternShowNeckline: boolean;
  patternShowDashed: boolean;
  patternShowRatios: boolean;
  /** Position tools: target/RR fallback for legacy 2-point saves. */
  posRR: number;
  /** Position tools: calculation inputs + display options (see
   *  lib/position-calc.ts). Read from extendData, defaults applied. */
  posAccount: number;
  posRiskMode: 'percent' | 'amount';
  posRisk: number;
  posLeverage: number;
  posLotSize: number;
  posQtyPrecision: number;
  posProfitColor: string;
  posRiskColor: string;
  posTextSize: number;
  posStats: 'all' | 'qty-pnl' | 'balance';
  posCompact: boolean;
  posShowStats: boolean;
}

/** Horizontal tools show their price on the right Y axis. */
function isHorizontalTool(name: string): boolean {
  return (
    name === 'horizontalStraightLine' ||
    name === 'horizontalRayLine' ||
    name === 'horizontalSegment' ||
    name === 'priceLine'
  );
}

/** Line tools with Stage F end markers / midpoint dot / stats label:
 *  the 'line' family (segment / straightLine / rayLine) plus arrow. */
function isLineTool(name: string): boolean {
  return lineFamilyOf(name) === 'line' || name === 'arrow';
}

/** Closed shapes with an independent fill colour (Stage F):
 *  rectangle, ellipse, triangle, and the retracement background. */
function hasFillColor(name: string): boolean {
  return (
    name === 'rectangle' ||
    name === 'ellipse' ||
    name === 'triangle' ||
    name === 'fibonacciRetracement'
  );
}

/**
 * Default for the Y-axis price label (needDefaultYAxisFigure).
 * simpleTag is the exception: its own Y-axis tag already shows the
 * price, so the default price mark would double up on the axis.
 */
function defaultPriceLabel(name: string): boolean {
  if (name === 'simpleTag') return false;
  return (
    isHorizontalTool(name) ||
    name === 'rectangle' ||
    // Stage E: the cross line's horizontal arm is a price line, so
    // its Y-axis price label defaults on like the other line tools.
    name === 'crossLine' ||
    isPositionTool(name) ||
    isFibTool(name)
  );
}

/**
 * Parse a live line color back into hex + opacity. The chart stores the
 * line color as rgba (hex + opacity synthesized by stylesForOverlay);
 * old saves and plain hex colors read back as opacity 1.
 */
export function parseLineColor(
  color: string | undefined,
): { color: string; opacity: number } {
  if (!color) return { color: DEFAULT_OVERLAY_STYLE.color, opacity: 1 };
  const m =
    /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(
      color,
    );
  if (m) {
    const hex =
      '#' +
      [m[1], m[2], m[3]]
        .map((v) => Number(v).toString(16).padStart(2, '0'))
        .join('');
    return {
      color: hex,
      opacity: m[4] !== undefined ? Number(m[4]) : 1,
    };
  }
  return { color, opacity: 1 };
}

/**
 * Map a live line style back to the floating bar's logical style.
 * 'dotted' is stored on the chart as dashed + dashedValue [1, 4];
 * plain dashed uses [6, 4].
 */
export function logicalLineStyle(
  line: { style?: string; dashedValue?: number[] } | undefined,
): LineStyleId {
  if (line?.style !== 'dashed') return 'solid';
  const dv = line.dashedValue;
  return Array.isArray(dv) && dv[0] === 1 && dv[1] === 4
    ? 'dotted'
    : 'dashed';
}

/** klinecharts overlay styles for one drawing. */
function stylesForOverlay(
  style: OverlayStylePatch,
  fillOpacity?: number,
  fillColor?: string | null,
): DeepPartial<OverlayStyle> {
  const opacity = style.opacity ?? 1;
  const lineColor = hexToRgba(style.color, opacity);
  const dashed = style.style !== 'solid';
  const dashedValue = style.style === 'dotted' ? [1, 4] : [6, 4];
  const line = {
    color: lineColor,
    size: style.size,
    style: (dashed ? 'dashed' : 'solid') as 'solid' | 'dashed',
    ...(dashed ? { dashedValue } : {}),
  };
  return {
    line,
    rect: {
      style: 'stroke_fill',
      color: hexToRgba(
        // Stage F: an explicit fill colour wins, else the fill
        // follows the line colour (same rule as fillColorOf in
        // lib/chart-theme.ts).
        fillColor ?? style.color,
        fillOpacity ?? DEFAULT_OVERLAY_STYLE.fillOpacity,
      ),
      borderColor: lineColor,
      borderSize: style.size,
      borderStyle: (dashed ? 'dashed' : 'solid') as 'solid' | 'dashed',
      ...(dashed ? { borderDashedValue: dashedValue } : {}),
    },
  };
}

/** Line parsers for toSavedOverlay (see lib/drawing-model.ts). */
const lineParsers: OverlayLineParsers = {
  parseLineColor,
  logicalLineStyle,
};

/** Deterministic id of a main line's accompanying text annotation. */
const textAnnotationId = (mainId: string): string => `${mainId}:text`;

/**
 * Compat-click suppression window after a draw ends and auto-selects
 * (B10, third timer). The tap that ended a draw produces a browser
 * compatibility click which lands on the freshly rendered floating
 * bar; time is the only discriminator. Set only by the Drawing ->
 * Selected transition (draw end with auto-select).
 */
const BAR_COMPAT_CLICK_SUPPRESS_MS = 300;

/**
 * Stage E (item 5): pointer displacement (px) before the Shift axis
 * lock engages on a whole-overlay drag. Below it the overlay follows
 * the raw pointer; once engaged the axis is held for the drag.
 */
const AXIS_LOCK_MIN_PX = 4;

/** Stage E (item 3): quiet window (ms) that ends an arrow-key nudge burst. */
const NUDGE_BURST_MS = 400;

/**
 * Rectangle control-point hit radius (px, pane coordinates). Must
 * match the transparent hit circles in buildPointFigures
 * (lib/chart-theme.ts, r=13): the press-time classification in
 * onPressedMoveStart and the circles must agree, or a press the
 * user sees land on a point classifies as a body drag.
 */
const RECT_CONTROL_POINT_HIT_RADIUS = 13;

/** Dependencies injected by Chart (all read at call time, never captured). */
export interface DrawingControllerDeps {
  getChart: () => Chart | null;
  getSymbol: () => string;
  getInterval: () => string;
  /**
   * Stage D (parity pass): the data source the drawings belong to.
   * The store is keyed `${source}:${symbol}` (v4). Optional —
   * defaults to Binance when Chart does not pass it.
   */
  getSource?: () => DataSourceId;
  getActiveTool: () => DrawingTool | null;
  getContinuousDraw: () => boolean;
  onToolDone: () => void;
  getMagnetMode: () => MagnetMode;
  isModifierHeld: () => boolean;
  /**
   * Per-tool remembered settings (2026-12-05 drawing-tool-memory):
   * this tool's last-used line/fill style (+ text style for text
   * tools), falling back to the built-in default — deliberately
   * NOT to the legacy global last style (that value is another
   * tool's last style and would leak across tools). Replaces the
   * old global-only getLastOverlayStyle dep — every read site is
   * per-tool now, so a style edited on one tool can never leak
   * into another tool's next drawing. `tool` is a DrawingTool name
   * (typed string here because saved/selected overlay names are
   * plain strings).
   */
  getToolMemory: (tool: string) => ToolMemory;
  /** Last-used position settings (account / risk / leverage / ...). */
  getLastPositionInputs: () => PositionSettings;
  /**
   * Position rewrite v2: the cursor's { timestamp, value } from the
   * crosshair controller's last point, or null when the mouse is off
   * the chart. Used to anchor a pasted position at the cursor.
   */
  getCursorPoint?: () => PositionCursor | null;
  mode: InteractionModeController;
  history: DrawingHistoryManager;
  persistence: DrawingPersistence;
  suppressSaveRef: { current: boolean };
  restoringRef: { current: boolean };
  lastRestoredKeyRef: { current: string | null };
  barIgnoreClicksUntilRef: { current: number };
  measureJustDrawnRef: { current: boolean };
  drawJustEndedRef: { current: boolean };
  getObjectListOpen: () => boolean;
  setObjectListOpen: (open: boolean) => void;
  onSelectionChange: (selected: SelectedOverlayState | null) => void;
  onDialogOpen: (
    draft: OverlayDialogDraft,
    tab: DialogTab,
    bars: Array<{ timestamp: number }>,
  ) => void;
  onDialogClose: () => void;
  onObjectListChange: (items: ObjectListItem[], checked: string[]) => void;
  onSaveWarning: (warning: string | null) => void;
  /**
   * Stage A (parity pass): live-draw preview hook, called from
   * onDrawing after the P2 gate + P9 normalise, with the live
   * preview overlay. The hook mutates preview points in place (same
   * pattern as the P9 normaliser); it never overrideOverlays.
   */
  onDrawingPreview?: (chart: Chart, overlay: Overlay) => void;
  /**
   * Stage A (parity pass): live Shift-held state (hotkeys module).
   * Used for the drag-end constrain and Ctrl+drag clone.
   */
  isShiftHeld?: () => boolean;
  /**
   * Stage C (parity pass): chart-level hide/lock flags (page-owned,
   * persisted `ptt:drawings-global`) and the shadow map + apply
   * for them (lib/drawing-global-state.ts). Absent = pre-Stage-C
   * callers; every Stage C hook no-ops then.
   */
  getGlobalDrawingState?: () => GlobalDrawingFlags;
  globalState?: DrawingGlobalState;
  /**
   * Stage C: canvas multi-select set (Chart-owned,
   * lib/drawing-multiselect.ts). The controller keeps it in sync
   * when a selection is removed / replaced by its own actions;
   * the click-toggle itself lives in Chart.
   */
  multiSelect?: DrawingMultiSelect;
}

export interface DrawingController {
  overlayCreate: (saved: SavedOverlay) => OverlayCreate;
  armOverlay: (
    tool: DrawingTool,
    presetPoints?: Array<{ timestamp: number; value: number }>,
  ) => void;
  restoreDrawings: () => void;
  refreshSelected: (
    id: string | null,
    opts?: { fromDrawEnd?: boolean },
  ) => void;
  applyEdit: (
    patch: Partial<Omit<SelectedOverlayState, 'id' | 'name' | 'isRect'>>,
    pushHist?: boolean,
  ) => void;
  deleteSelected: () => void;
  copySelected: () => void;
  /**
   * Area 1: copy the live measure stats text to the clipboard.
   * Measure overlays are never persisted and never selected, so
   * they cannot go through the SavedOverlay clipboard; the text is
   * built from measureStatsLines instead. Returns whether anything
   * was copied.
   */
  copyMeasure: () => boolean;
  /** Stage E (item 8): every selected drawing as SavedOverlays (for Ctrl+C). */
  getSelectedSavedList: () => SavedOverlay[];
  /**
   * Stage E (item 8): paste SavedOverlay copies shifted by offsetPx
   * (Ctrl+V). One history step for the whole paste; the pasted set
   * stays selected.
   */
  pasteSavedList: (
    savedList: SavedOverlay[],
    offsetPx: { x: number; y: number },
  ) => void;
  /**
   * Stage E (item 3): move every selected drawing one arrow-key step.
   * Returns true when anything moved.
   */
  nudgeSelected: (dir: NudgeDirection) => boolean;
  bringToFront: () => void;
  sendToBack: () => void;
  syncTextAnnotation: (mainId: string) => void;
  syncAllTextAnnotations: () => void;
  deselect: () => void;
  clearSelection: () => void;
  resetChartClickOverlay: () => void;
  finishDrawing: (id: string) => boolean;
  /**
   * Mobile y-axis tap (2026-12-10, position-mobile-short-fix): a tap
   * that lands on the price (y) axis places the draw point (at
   * touchStart) but never reaches the library's draw-step handler
   * (it lives on the main widget's OverlayView), so a position draw
   * stays in progress with 2 raw points and the next tap completes
   * it with the wrong price (TP ≈ entry → R:R 0.00). Finish such a
   * stuck draw — position tool, last placement step, 2 complete
   * points — via the same forceComplete + onDrawEnd sequence as a
   * normal completion. Returns false when nothing is stuck.
   * Deliberately NOT a widening of finishDrawing: Esc still cancels
   * a position draw instead of finishing it.
   */
  finishStuckPositionDraw: () => boolean;
  currentOverlayMode: () => OverlayMode;
  /**
   * P4 (2026-12-02): magnet snap for a raw press-drag preview point
   * (pane-relative cursor x/y). Replicates the library's
   * _coordinateToPoint Y rules for the single magnet
   * ('strong_magnet' while on) so a press-drag preview snaps
   * exactly like a click-click preview. Returns null when the
   * cursor converts to no point.
   */
  snapDrawPoint: (
    chart: Chart,
    overlay: Overlay,
    x: number,
    y: number,
  ) => { timestamp: number; dataIndex?: number; value: number } | null;
  getSelected: () => SelectedOverlayState | null;
  getDrawingId: () => string | null;
  clearDrawingId: () => void;
  cancelDrawing: () => boolean;
  /**
   * Rect-magnet draw gate (pointerdown pre-click): set the
   * in-progress overlay's mode from a pane-coordinate press
   * pixel, before the library's click places the point.
   * Returns false when no draw is in progress.
   */
  setDrawMagnetModeAt: (paneX: number, paneY: number) => boolean;
  /**
   * Position v2 (rule 4): cancel an in-progress position drag
   * (Esc / window blur) — restore the mousedown snapshot. Returns
   * whether a drag was cancelled.
   */
  cancelPositionDrag: () => boolean;
  /**
   * Rectangle (rule 4): cancel an in-progress rectangle drag
   * (Esc / window blur) — restore the mousedown snapshot. The
   * drag stays marked cancelled so the following mouseup restores
   * it explicitly and skips the release compensation / Shift
   * constrain. Returns whether a drag was cancelled.
   */
  cancelRectangleDrag: () => boolean;
  /**
   * Horizontal ray (rule 4): cancel an in-progress ray drag
   * (Esc / window blur) — restore the mousedown snapshot. The
   * drag stays marked cancelled so the following mouseup restores
   * it explicitly and skips the release snap / compensation.
   * Returns whether a drag was cancelled.
   */
  cancelRayDrag: () => boolean;
  cancelPendingArmPush: () => void;
  openDialogFor: (
    id: string,
    tab: DialogTab,
    opts?: { fromDrawEnd?: boolean },
  ) => void;
  closeDialog: () => void;
  applyDialog: (draft: OverlayDialogDraft) => void;
  refreshObjectList: () => void;
  toggleListCheck: (id: string) => void;
  handleListRowClick: (id: string) => void;
  toggleListVisible: (id: string) => void;
  toggleListLock: (id: string) => void;
  deleteListOverlay: (id: string) => void;
  batchListAction: (action: ObjectListBatchAction) => void;
  /**
   * Stage C (parity pass): canvas multi-select batch actions. Every
   * method is one history step for the whole batch (one push at the
   * start, one persist at the end). batchApplyEditMulti only takes
   * the style fields (color / size / style / opacity / fillOpacity);
   * lock / visible go through batchSetLockMulti /
   * batchSetVisibleMulti.
   */
  batchDeleteMulti: (ids: string[]) => void;
  batchSetLockMulti: (ids: string[], lock: boolean) => void;
  batchSetVisibleMulti: (ids: string[], visible: boolean) => void;
  batchApplyEditMulti: (
    ids: string[],
    patch: Partial<Omit<SelectedOverlayState, 'id' | 'name' | 'isRect'>>,
    pushHist?: boolean,
  ) => void;
  batchCloneMulti: (ids: string[]) => void;
  /**
   * Area 3: align / distribute every id in the batch. One history
   * step for the whole batch (same rule as the other batch actions).
   * 'distributeH' / 'distributeV' spread the members evenly along
   * one axis; the six AlignMode values align against the
   * selection's bounding box.
   */
  batchAlignMulti: (
    ids: string[],
    mode: AlignMode | 'distributeH' | 'distributeV',
  ) => void;
  toggleObjectList: () => void;
  toggleAllChecked: () => void;
}

export function createDrawingController(
  deps: DrawingControllerDeps,
): DrawingController {
  /**
   * Stage D (parity pass): the drawings-store key for a symbol.
   * The store is keyed `${source}:${symbol}` (v4); the source
   * defaults to Binance when Chart does not pass getSource.
   */
  const storeKeyFor = (symbol: string): string =>
    drawingsKey(deps.getSource?.() ?? 'binance', symbol);
  const selectedRef: { current: SelectedOverlayState | null } = {
    current: null,
  };
  const drawingIdRef: { current: string | null } = { current: null };
  /**
   * P4 (TV Parity Audit Phase B) drag-time magnet state. While an
   * overlay is dragged its live magnet mode is saved here and the
   * overlay is switched to 'normal', so the drag delta comes from
   * raw coordinates instead of OHLC-snapped ones (audit R4: the
   * magnet drifts a dragged anchor 18px in y). Restored in
   * onPressedMoveEnd; no snap is applied on release (Ryan's
   * default). Keyed by overlay id; at most one drag runs at a time.
   * Caveat: the library captures the press point (snapped, old mode)
   * before onPressedMoveStart runs, so a whole-overlay drag's move
   * delta is measured against that snapped press point. Anchor drags
   * are exact (the anchor is set straight to the raw move point);
   * whole drags carry a release error equal to the press-point snap
   * offset — corrected at move end by the item 4 compensation below
   * (applyDragReleaseCompensation), not here. Position
   * control-point drags carry the same release error (their custom
   * points route through eventPressedOtherMove, which is
   * delta-based like a whole drag) — corrected by the point-drag
   * compensation beside it.
   */
  const dragMagnetSavedRef: { current: Map<string, OverlayMode> } = {
    current: new Map(),
  };
  /**
   * P3 (2026-12-02) drag-time magnet gate state (see
   * lib/drawing-drag-magnet.ts). Set at press start for a
   * control-point drag with the magnet on, stepped once per
   * mousemove in onPressedMoving, read at move end
   * (gate.snappedLive decides whether the Item 4 compensation
   * must be skipped — it would rebuild from the raw press ->
   * release delta and undo the snap). Only one drag runs at a
   * time, so a single gate is enough. Body drags never set it —
   * they carry their own press-time magnet flag in
   * dragBodyMagnetRef below; position tools carry theirs in the
   * drag session instead.
   */
  const dragMagnetGateRef: { current: DragMagnetGate | null } = {
    current: null,
  };
  /**
   * Body-drag magnet (2026-12-12, Ryan: objects only interacted
   * with the magnet when first drawn — dragging them afterward
   * had no magnet effect, because body drags were magnet-free by
   * the old spec). Press-time magnet on/off for a whole-overlay
   * (body) drag of a non-position tool, keyed by overlay id like
   * dragPressRawRef. When on, the rigid translate (live P0
   * overwrite and the release compensation) adds
   * bodyDragSnapShift: the grabbed point sticks to its nearest
   * OHLC within 24px, same target/gate as every other drag snap.
   * Position body drags read the session's magnetOn instead.
   * Deleted at move end and on removal.
   */
  const dragBodyMagnetRef: {
    current: Map<string, { on: boolean; sticky: StickyMagnet }>;
  } = {
    current: new Map(),
  };
  /**
   * Item 4 (leftovers): raw press point (pane coordinates) of a
   * drag, for the drag-end release-error compensation. The library
   * captures the press point with the OLD magnet mode (snapped)
   * before onPressedMoveStart runs, so a drag's release error
   * equals the press snap offset. At move end the intended final
   * points are the pre-drag points translated by the RAW press ->
   * release delta, which needs no knowledge of the snap rule.
   * Recorded for whole drags: non-position control-point drags use
   * the library's default points (eventPressedPointMove is absolute,
   * so they are exact and need no record), and position drags use
   * their own session (positionDragRef below) instead. Deleted at
   * move end and on removal.
   */
  const dragPressRawRef: {
    current: Map<string, { x: number; y: number }>;
  } = { current: new Map() };
  /**
   * Drag priority (2026-12-02), stage 2: the press point of the
   * current drag, for the deferred selection collapse in
   * onPressedMoving. A modifier press (Ctrl/Cmd clone-drag, Shift
   * axis-lock) cannot collapse at press time — the same press may
   * be a multi-select toggle click, which the click handler
   * resolves on release. Once the pointer has moved past the
   * library's click-cancel threshold the gesture is a drag, so the
   * collapse runs there instead. Only one drag runs at a time.
   * Set at press start (after modeOk), cleared at move end and
   * when the deferred collapse fires.
   */
  const dragPriorityPressRef: {
    current: { id: string; x: number; y: number } | null;
  } = { current: null };
  /**
   * Position v2 drag session (four root-cause rules): created on
   * mousedown, consumed on mouseup. startPoints is the mousedown
   * snapshot every mousemove recomputes from (never accumulated);
   * controlId fixes the drag's freedom (target/stop = price only,
   * entry ends = time only, body = both); pressCursor is the raw
   * cursor at press time (body delta anchor); snap is the
   * tickSize/intervalMs at press time; draftPoints is the single
   * draft the last mousemove produced (what mouseup commits);
   * cancelled marks an Esc/blur interruption (points restored,
   * mouseup skips history/followers). Only one drag runs at a
   * time, so a single session is enough.
   */
  interface PositionDragSession {
    id: string;
    controlId: PositionControlId;
    startPoints: PositionPoint[];
    pressCursor: PositionCursor;
    snap: PositionSnapConfig;
    draftPoints: PositionPoint[] | null;
    cancelled: boolean;
    /**
     * Single magnet (2026-12-10): whether the magnet was on at
     * press time (press-time capture — a mid-drag setting switch
     * does not affect the drag in progress). Control-point drags
     * snap the cursor value; body drags add the body snap shift
     * (2026-12-12).
     */
    magnetOn: boolean;
    /** Sticky magnet target for this drag (2026-12-12 follow-up). */
    sticky: StickyMagnet;
  }
  const positionDragRef: { current: PositionDragSession | null } = {
    current: null,
  };
  /**
   * Position v2 migration writeback: set by overlayCreate when a
   * stored position was migrated / structurally repaired; consumed
   * by restoreDrawings, which persists the converted list to
   * localStorage immediately after the rebuild.
   */
  const positionMigrationWritebackRef: { current: boolean } = {
    current: false,
  };
  /** Position v2: tick size + bar length for the current symbol/interval. */
  const getPositionSnapConfig = (): PositionSnapConfig => {
    const chart = deps.getChart();
    const precision = chart?.getSymbol?.()?.pricePrecision ?? 2;
    return {
      tickSize: resolveTickSize(deps.getSymbol(), precision),
      intervalMs: INTERVAL_MS[deps.getInterval()] ?? 0,
    };
  };
  /**
   * Continuous horizontal drag (2026-12-13, Ryan desktop video:
   * dragging a rectangle body left/right at high zoom, the box
   * jumped rigidly candle to candle — "硬性跟著k棒跑"). Root
   * cause is the library's step-mode time axis: for a 'step'
   * overlay, _coordinateToPoint snaps the cursor to the nearest
   * bar (integer dataIndex / bar timestamp), eventPressedOtherMove
   * translates by whole bars, and rendering maps a point's
   * timestamp back through timestampToDataIndex (integer), so
   * horizontal movement quantizes to barSpace steps no matter
   * what timestamps we store. The library already has the
   * sub-bar path for freehand ('continuous') overlays: float
   * dataIndex in coordinate conversion, pressed-move translate
   * and rendering (timestampToFloatIndex). A completed overlay
   * never draws again, so flipping its drawingMode to
   * 'continuous' after creation (draw end / restore / clone /
   * paste / recreate) changes only drag + render precision —
   * drawing placement stays step/bar-snapped because the flip
   * happens after the draw finishes. Direct write, same pattern
   * as the o.mode flips (overrideOverlay cannot set drawingMode;
   * OverlayCreate excludes it). Never flip the in-progress draw.
   */
  const markOverlayContinuous = (
    overlay: Overlay | null | undefined,
  ): void => {
    if (overlay && overlay.drawingMode !== 'continuous') {
      overlay.drawingMode = 'continuous';
    }
  };
  const markOverlayContinuousById = (chart: Chart, id: string): void => {
    markOverlayContinuous(chart.getOverlays({ id })[0]);
  };
  /**
   * Continuous (sub-bar) point at a pane pixel: float dataIndex +
   * interpolated timestamp + raw value. convertFromPixel only
   * yields the bar-snapped point, so interpolate between the
   * cursor bar's centre pixel and the next bar's. Used where the
   * app itself converts the cursor for a drag (position cursor,
   * rectangle release delta, press re-anchor) so those paths are
   * as continuous as the library's float-index drag. Null when
   * the pixel does not convert.
   */
  const continuousPointAt = (
    chart: Chart,
    x: number,
    y: number,
  ): { timestamp: number; dataIndex: number; value: number } | null => {
    const raw = chart.convertFromPixel([{ x, y }]);
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (
      typeof first?.timestamp !== 'number' ||
      typeof first?.value !== 'number' ||
      typeof first?.dataIndex !== 'number'
    ) {
      return null;
    }
    const barMs = INTERVAL_MS[deps.getInterval()] ?? 0;
    const list = chart.getDataList?.() ?? [];
    const nextTs =
      list[first.dataIndex + 1]?.timestamp ??
      (barMs > 0 ? first.timestamp + barMs : null);
    if (nextTs === null || nextTs === first.timestamp) {
      return {
        timestamp: first.timestamp,
        dataIndex: first.dataIndex,
        value: first.value,
      };
    }
    const pxRaw = chart.convertToPixel([
      { timestamp: first.timestamp, value: first.value },
      { timestamp: nextTs, value: first.value },
    ]);
    const pxArr = Array.isArray(pxRaw) ? pxRaw : [pxRaw];
    const centreX = pxArr[0]?.x;
    const nextX = pxArr[1]?.x;
    if (
      typeof centreX !== 'number' ||
      typeof nextX !== 'number' ||
      nextX === centreX
    ) {
      return {
        timestamp: first.timestamp,
        dataIndex: first.dataIndex,
        value: first.value,
      };
    }
    const frac = (x - centreX) / (nextX - centreX);
    // Library float-index semantics: coordinateToFloatIndex at a
    // bar centre is index + 0.5 (dataIndexToCoordinate(i) is the
    // centre, and the float index there is i + 0.5), and
    // floatIndexToTimestamp interpolates from there. Matching it
    // exactly matters for the press re-anchor: half a bar off
    // here shifts the whole control drag by half a barSpace
    // (live probe: 28.8px first step, release compensation
    // pulling back ~20px).
    return {
      timestamp: Math.round(
        first.timestamp + (0.5 + frac) * (nextTs - first.timestamp),
      ),
      dataIndex: first.dataIndex + 0.5 + frac,
      value: first.value,
    };
  };
  /** Position v2: raw cursor { timestamp, value } at pane pixel
   * (x, y). Timestamp is continuous (sub-bar, 2026-12-13) so a
   * position body / entry-edge drag follows the cursor instead
   * of stepping candle to candle. */
  const pixelToPositionCursor = (
    chart: Chart,
    x: number,
    y: number,
  ): PositionCursor | null => {
    const point = continuousPointAt(chart, x, y);
    if (point === null) return null;
    return { timestamp: point.timestamp, value: point.value };
  };
  /**
   * Position v2: visible price range (min low / max high of the
   * candles in view) for single-click creation. Null when no data
   * is loaded (creation falls back to 3% of the entry price).
   */
  const getVisiblePriceRange = (
    chart: Chart,
  ): { min: number; max: number } | null => {
    try {
      const range = chart.getVisibleRange();
      const list = chart.getDataList() ?? [];
      const from = Math.max(0, Math.floor(range.realFrom));
      const to = Math.min(list.length - 1, Math.ceil(range.realTo));
      let min = Infinity;
      let max = -Infinity;
      for (let i = from; i <= to; i++) {
        const k = list[i];
        if (!k) continue;
        if (k.low < min) min = k.low;
        if (k.high > max) max = k.high;
      }
      if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
      return { min, max };
    } catch {
      return null;
    }
  };
  /**
   * Position v2 (rule 4): cancel an in-progress position drag
   * (Esc / window blur) — restore the mousedown snapshot. The
   * session stays marked cancelled so the following mouseup skips
   * history/followers; onPressedMoveEnd clears it. Returns whether
   * a drag was cancelled.
   */
  const cancelPositionDrag = (): boolean => {
    stopMagnetGlide();
    const session = positionDragRef.current;
    if (!session) return false;
    const chart = deps.getChart();
    if (chart) {
      const live = chart.getOverlays({ id: session.id });
      if (live.length > 0) {
        chart.overrideOverlay({
          id: session.id,
          points: session.startPoints,
        });
      }
    }
    session.cancelled = true;
    session.draftPoints = null;
    // A cancelled drag draws no guides from here to the mouseup.
    markPositionDragEnd(session.id);
    return true;
  };
  /**
   * Stage A (parity pass): Ctrl/Cmd+drag clone state. At press start
   * the clone is created at the press position WITHOUT a history
   * push; the drag moves the original, and onPressedMoveEnd hands
   * the final points to the clone and restores the original to its
   * pre-drag points — one history step for the whole gesture (the
   * push is forced: the points comparison would otherwise see the
   * original unchanged and skip it). Cleared at move end and on
   * removal.
   */
  const cloneDragRef: {
    current: { cloneId: string; originalId: string } | null;
  } = { current: null };
  /**
   * Stage E (item 5): live Shift axis lock for a whole-overlay drag.
   * Decided once per drag — on the first move frame whose pointer
   * displacement exceeds AXIS_LOCK_MIN_PX — from the dominant axis
   * of the total press -> pointer displacement, and held for the
   * rest of the drag. Cleared when Shift is released mid-drag (the
   * lock is a live modifier: the overlay follows the raw pointer
   * again), at move end, and on removal. The move-end 45° constrain
   * and the horizontal-lock release compensation both read it.
   */
  const axisLockRef: {
    current: { id: string; axis: AxisLock } | null;
  } = { current: null };
  /**
   * Stage E (item 3): arrow-key nudge burst. The first press of a
   * burst snapshots the pre-burst list; further presses within
   * NUDGE_BURST_MS of the previous one extend the same burst, and
   * the snapshot is pushed as ONE history step when the burst goes
   * quiet. The timer only pushes to the history manager (no chart
   * access), so firing after unmount is harmless.
   */
  const nudgeBurstRef: {
    current: {
      snapshot: SavedOverlay[];
      timer: ReturnType<typeof setTimeout>;
    } | null;
  } = { current: null };
  /**
   * P5 (TV Parity Audit Phase C) hover highlight state. The library
   * fires the public onMouseEnter/onMouseLeave overlay callbacks
   * when the hovered overlay changes (klinecharts 10.1.1
   * index.d.ts); fixedZLevel only suppresses the zLevel raise, not
   * the callbacks. The highlight bumps the hovered overlay's line
   * width by 1px and restores the exact saved width on leave — the
   * user's colour is never touched. Keyed by overlay id; at most
   * one overlay is hovered at a time. Cleared in onRemoved so a
   * delete-while-hovered leaves no stale entry.
   */
  const hoveredOverlayLineSizeRef: { current: Map<string, number> } = {
    current: new Map(),
  };
  /**
   * Id of a just-drawn standalone text annotation whose dialog is
   * open. If the user closes it without typing any text, the empty
   * annotation is removed (it would otherwise be invisible and
   * unselectable forever).
   */
  const pendingTextIdRef: { current: string | null } = { current: null };
  /** Object-list projection mirror (see refreshObjectList). */
  const objectListItemsRef: { current: ObjectListItem[] } = { current: [] };
  /** Object-list checked ids (pruned by refreshObjectList). */
  const objectListCheckedRef: { current: string[] } = { current: [] };

  /**
   * Force one overlay-layer repaint (UpdateLevel.Overlay = 1,
   * klinecharts 10.1.1 bundle: ChartImp.updatePane). Not in the
   * public types, so guarded like resetChartClickOverlay — a future
   * klinecharts without it silently no-ops. Called from setSelected
   * (see there for why the library's record-change repaints are not
   * enough). Never throws: every failure path is swallowed.
   */
  const redrawOverlayPane = (): void => {
    const chart = deps.getChart();
    if (!chart) return;
    try {
      (
        chart as unknown as {
          updatePane?: (level: number, paneId?: string) => void;
        }
      ).updatePane?.(1);
    } catch {
      // Internal API unavailable — see setSelected.
    }
  };

  const setSelected = (s: SelectedOverlayState | null) => {
    selectedRef.current = s;
    // Mirror the selection for the custom point figures
    // (chart-theme showCustomPoints): the library's hover/click info
    // does not cover a drag-draw end, so without this the points
    // would stay hidden even though the overlay is selected.
    setSelectedOverlayForPoints(s?.id ?? null);
    // Re-paint the overlay layer so the point figures re-evaluate
    // showCustomPoints against the new mirror at once (2026-12-09,
    // Ryan: anchor dot stayed painted after a blank-tap deselect).
    // klinecharts only repaints on a click/hover RECORD change
    // (StoreImp.setClickOverlayInfo / setHoverOverlayInfo, 10.1.1
    // bundle): a drag-select never writes the click record, so a
    // later blank-tap deselect changes no record and triggers no
    // repaint — the bar closed but the stale dot stayed on screen.
    // A React-only select (150ms tap fallback) has the same gap in
    // the other direction (new dot not painted). Every selection
    // change goes through here, so one guarded repaint here closes
    // both; when the library already repaints (tap-select) this is
    // one extra repaint of the same layer with the same state.
    // Guarded like resetChartClickOverlay: if a future klinecharts
    // removes the internal, the repaint silently no-ops and
    // selection still works through the React mirror.
    redrawOverlayPane();
    deps.onSelectionChange(s);
    if (s === null) {
      // Deselected: the bar goes away (its open popover closes
      // with it — the toolbar clears openPanel on selected=null).
      // Mode follows the selection, but only out of Selected: a drag
      // or an overlay state owns the mode until it exits (their exit
      // restores it themselves), and a draw in progress is unaffected
      // by a selection change behind it.
      if (deps.mode.modeRef.current === 'Selected') {
        deps.mode.transitionMode('Idle', 'deselect');
      }
    }
  };

  // ---- magnet ----------------------------------------------------------

  // ---- magnet ----------------------------------------------------------

  /**
   * Overlay mode for drawing (single magnet, 2026-12-10): the
   * magnet is on or off only. On maps to the library's
   * 'strong_magnet' (hard snap to the cursor candle's OHLC while
   * placing a point); off maps to 'normal'. Ctrl/Cmd inverts it
   * while held (off + Ctrl temporarily snaps, on + Ctrl
   * temporarily does not). Drags do not use this helper — they
   * read the setting directly (magnet on/off) and snap with the
   * single 24px gate; drag paths do not handle Ctrl today.
   */
  const currentOverlayMode = (): OverlayMode => {
    const magnet = deps.getMagnetMode();
    const invert = deps.isModifierHeld();
    if (magnet === 'off') return invert ? 'strong_magnet' : 'normal';
    return invert ? 'normal' : 'strong_magnet';
  };

  /**
   * Write live drag points directly on the overlay object
   * (2026-12-12 drag-lag profile). chart.overrideOverlay() per
   * move deep-clones the whole overlay (styles, extendData,
   * callbacks), JSON-stringifies old/new points to decide
   * shouldUpdate, then updatePane()s two panes synchronously
   * (widget style write + clientWidth/Height layout reads) —
   * measured ~0.8-1.3ms per call at 6x CPU throttling, on
   * every body/control/position move. The library already
   * schedules the overlay redraw for a consumed pressed-move
   * (Event.pressedMouseMoveEvent -> updatePane(Overlay)), and
   * figure callbacks read overlay.points at draw time, so a
   * direct write renders identically this frame. The template
   * performEventPressedMove hook is invoked exactly as
   * OverlayImp.override() invokes it for a points write (last
   * point as performPoint), so derived-point rules (horizontal
   * ray value sync, built-in tools) behave the same. Only for
   * per-move live writes inside onPressedMoving; commits,
   * restores and dialog edits keep overrideOverlay.
   */
  const setLiveOverlayPoints = (
    overlay: Overlay,
    points: Overlay['points'],
  ): void => {
    overlay.points = points;
    const lastIndex = points.length - 1;
    const lastPoint = points[lastIndex];
    if (lastIndex > 0 && lastPoint !== undefined) {
      overlay.performEventPressedMove?.({
        currentStep: overlay.currentStep,
        mode: overlay.mode,
        points: overlay.points,
        performPointIndex: lastIndex,
        performPoint: lastPoint,
      });
    }
  };

  /**
   * Smooth-glide magnet (2026-12-13, Ryan picked gliding toward
   * the snap point over a smaller gate / snap-on-release): the
   * rendered drag value chases the exact sticky target with
   * easing (lib/drawing-drag-magnet glideMagnetValue) instead
   * of hard-locking then jumping ~24px when the target
   * switches. Move events step the glide themselves; this rAF
   * loop keeps stepping between moves (cursor held still after
   * a target switch still settles onto the level in ~100ms).
   * Each live drag path registers an `apply` closure that
   * re-writes its points from the stepped display value and
   * returns whether the glide is still unsettled; the loop
   * repaints the overlay layer after each apply (a direct
   * points write outside a pressed-move schedules no redraw)
   * and stops when settled. Stopped unconditionally at move
   * end, at the next press start, and on Esc/blur cancel, so
   * it can never write points after the drag commits/restores.
   * Only one drag runs at a time, so one loop is enough; a new
   * registration replaces the closure of the running loop.
   */
  const magnetGlideRef: {
    current: { raf: number; apply: () => boolean } | null;
  } = { current: null };
  const stopMagnetGlide = (): void => {
    if (magnetGlideRef.current !== null) {
      cancelAnimationFrame(magnetGlideRef.current.raf);
      magnetGlideRef.current = null;
    }
  };
  const startMagnetGlide = (apply: () => boolean): void => {
    if (magnetGlideRef.current !== null) {
      magnetGlideRef.current.apply = apply;
      return;
    }
    const tick = (): void => {
      const running = magnetGlideRef.current;
      if (running === null) return;
      let unsettled = false;
      try {
        unsettled = running.apply();
      } catch {
        unsettled = false;
      }
      redrawOverlayPane();
      if (unsettled && magnetGlideRef.current === running) {
        running.raf = requestAnimationFrame(tick);
      } else if (magnetGlideRef.current === running) {
        magnetGlideRef.current = null;
      }
    };
    magnetGlideRef.current = {
      raf: requestAnimationFrame(tick),
      apply,
    };
  };

  /**
   * Item 7 followers: move every other selected, unlocked
   * overlay by the same delta as the pressed overlay (from its
   * pre-drag snapshot points to the given live points). Shared
   * by onPressedMoving and the magnet-glide rAF tick, so
   * followers glide with the pressed overlay between moves
   * instead of jumping at the next move / release re-apply.
   */
  const applyDragFollowers = (
    chart: Chart,
    pressedId: string,
    snapshot: SavedOverlay[],
    beforePoints: SavedOverlay['points'],
    afterLive: Array<{ timestamp?: number; value?: number }>,
  ): void => {
    const selectedIds = new Set<string>();
    if (selectedRef.current) selectedIds.add(selectedRef.current.id);
    for (const id of deps.multiSelect?.getIds() ?? []) {
      selectedIds.add(id);
    }
    selectedIds.delete(pressedId);
    if (selectedIds.size === 0) {
      syncTextAnnotation(pressedId);
      return;
    }
    const delta = computeDragDelta(beforePoints, afterLive);
    if (!delta) {
      syncTextAnnotation(pressedId);
      return;
    }
    for (const id of selectedIds) {
      const followerBefore = snapshot.find((o) => o.id === id);
      if (!followerBefore) continue;
      if (followerBefore.lock === true) continue;
      if (followerBefore.name === MEASURE_NAME) continue;
      if (id.endsWith(':text')) continue;
      const followerLive = chart.getOverlays({ id })[0];
      if (!followerLive) continue;
      if (followerLive.lock === true) continue;
      // Continuous X (2026-12-13): the delta is sub-bar now, so
      // the follower must render sub-bar too.
      markOverlayContinuous(followerLive);
      const points = shiftPoints(
        followerBefore.points,
        delta.dtMs,
        delta.dv,
      );
      // Position followers need no special case any more: the
      // box's left edge is p0, so shifting the points shifts
      // the whole box (vertical follow preserved).
      setLiveOverlayPoints(followerLive, points);
      syncTextAnnotation(id);
    }
    syncTextAnnotation(pressedId);
  };

  /**
   * Draw-time magnet gate (rect-magnet-fix, 2026-12-10): the
   * library's strong_magnet snaps a placed point to the cursor
   * candle's OHLC at ANY distance — aiming mid-gap between OHLCs
   * lands the point up to half the gap away (probe, ZEC 15m:
   * +8.40 / -7.92; Ryan's video ~+16). The 24px drag gate does
   * not apply to draws, and snapDrawPoint mirrors the same
   * ungated strong rule. So the draw mode is gated live:
   * strong_magnet only when the cursor is within 24px of the
   * cursor candle's nearest OHLC (dragMagnetTarget scope — the
   * same bar, so both distance AND time are near); otherwise
   * 'normal' and the point lands raw. No candle under the cursor
   * (empty future area) -> 'normal', which matches the library
   * (it skips the magnet block without a candle). Returns null
   * when the event carries no cursor position; the caller then
   * keeps the ungated mode.
   */
  const drawMagnetMode = (
    chart: Chart,
    x: number | undefined,
    y: number | undefined,
  ): OverlayMode | null => {
    if (typeof x !== 'number' || typeof y !== 'number') return null;
    const target = dragMagnetTarget(chart, x, y);
    if (target === null) return 'normal';
    return dragMagnetEngaged(target) ? 'strong_magnet' : 'normal';
  };

  // One-entry gate memo (2026-12-12 drag-lag profile): a driven
  // preview move evaluates the draw gate in snapDrawPoint, then
  // onDrawing -> applyDrawMagnetMode evaluated the identical
  // gate again for the same pixel. snapDrawPoint records its
  // result here; applyDrawMagnetMode reuses it for the same
  // overlay + pixel within the same move.
  let pendingDrawMagnetGate: {
    id: string;
    x: number;
    y: number;
    mode: OverlayMode;
    at: number;
  } | null = null;

  /**
   * Apply the gated draw mode to one in-progress overlay (shared
   * by onDrawing and the pointerdown pre-click gate). A no-op
   * when the overlay is gone or the mode already matches.
   */
  const applyDrawMagnetMode = (
    chart: Chart,
    overlayId: string,
    x: number | undefined,
    y: number | undefined,
    liveOverlay?: Overlay,
  ): void => {
    const live = liveOverlay ?? chart.getOverlays({ id: overlayId })[0];
    if (!live) return;
    const baseMode = currentOverlayMode();
    let effectiveMode = baseMode;
    if (baseMode === 'strong_magnet') {
      const pending = pendingDrawMagnetGate;
      const gated =
        pending !== null &&
        pending.id === overlayId &&
        pending.x === x &&
        pending.y === y &&
        performance.now() - pending.at < 100
          ? pending.mode
          : drawMagnetMode(chart, x, y);
      if (gated !== null) effectiveMode = gated;
    }
    if (live.mode !== effectiveMode) {
      // Direct write (2026-12-12 drag-lag): the library reads
      // o.mode per coordinate conversion; overrideOverlay here
      // deep-cloned the overlay and updatePane()d synchronously
      // on every mode flip during aiming.
      live.mode = effectiveMode;
    }
  };

  /**
   * Pointerdown pre-click gate (rect-magnet-fix): the onDrawing
   * flip only governs the NEXT placement, so a first click with
   * no hover behind it (probe, or a click without moving the
   * mouse) would still use the ungated strong_magnet. Call this
   * from the container pointerdown, before the library's click,
   * while a draw is in progress; it sets the in-progress
   * overlay's mode from the press pixel (pane coords). Returns
   * false when no draw is in progress. The press-drag path also
   * reads the live mode (snapDrawPoint), so this covers its
   * first point too. Continuous drawing (Keep drawing) sets its
   * first point on mousedown, before this handler runs — its
   * first point may still snap ungated; later points are gated
   * by onDrawing.
   */
  const setDrawMagnetModeAt = (paneX: number, paneY: number): boolean => {
    const id = drawingIdRef.current;
    const chart = deps.getChart();
    if (!id || !chart) return false;
    applyDrawMagnetMode(chart, id, paneX, paneY);
    return true;
  };

  /**
   * P4 (2026-12-02): magnet snap for a raw press-drag preview point.
   * Replicates the library's `_coordinateToPoint` Y rules
   * (klinecharts 10.1.1) for a step drawing, so a press-drag preview
   * goes through the same snap as a click-click preview: mode
   * 'normal' -> the raw value; 'strong_magnet' -> the nearest OHLC
   * inside the candle's [low, high] range, high / low outside it.
   * Rect-magnet draw gate (2026-12-10): the strong rule snaps at
   * ANY distance, so this replica is gated by the same 24px rule
   * as the mode flip (drawMagnetMode) — strong only when the
   * cursor is within 24px of the cursor candle's nearest OHLC,
   * else the raw value. The gate has to live here, not only in
   * the mode flip: the press-drag's capture-phase pointerdown
   * derives its first point through this function BEFORE the
   * React pointerdown gate runs, so an ungated replica would
   * still snap its first point mid-gap. X (timestamp / dataIndex)
   * is already bar-snapped by convertFromPixel and passes through
   * untouched. The LIVE overlay mode is the authority — the library
   * reads o.mode per frame. Returns null when the cursor converts
   * to no point; the raw point unchanged when there is no candle to
   * snap against, the mode is normal, or the gate is not engaged.
   */
  const snapDrawPoint = (
    chart: Chart,
    overlay: Overlay,
    cursorX: number,
    cursorY: number,
  ): { timestamp: number; dataIndex?: number; value: number } | null => {
    const raw = chart.convertFromPixel([{ x: cursorX, y: cursorY }]);
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (
      typeof first?.timestamp !== 'number' ||
      typeof first?.value !== 'number'
    ) {
      return null;
    }
    const point = {
      timestamp: first.timestamp,
      dataIndex: first.dataIndex,
      value: first.value,
    };
    // The overlay argument is the live object (drivePreviewTo
    // fetched it via getOverlays), so its mode IS the live mode;
    // no second getOverlays scan per move (2026-12-12 drag-lag).
    const mode = overlay.mode;
    if (mode === 'normal' || !mode) return point;
    // Rect-magnet draw gate: same 24px rule as the mode flip.
    // Without this, a press-drag / touch preview derived here
    // snaps mid-gap even when the live mode predates the
    // pointerdown gate (see the docstring above). Record the
    // result so onDrawing's applyDrawMagnetMode reuses it for
    // this same pixel instead of re-evaluating the gate.
    const gatedMode = drawMagnetMode(chart, cursorX, cursorY);
    if (gatedMode !== null) {
      pendingDrawMagnetGate = {
        id: overlay.id,
        x: cursorX,
        y: cursorY,
        mode: gatedMode,
        at: performance.now(),
      };
    }
    if (gatedMode !== 'strong_magnet') {
      return point;
    }
    // Binary search, not a linear find over ~500 candles per
    // move (2026-12-12 drag-lag profile).
    const d = dragMagnetCandle(chart, first.timestamp);
    if (!d) return point;
    const candle = { open: d.open, high: d.high, low: d.low, close: d.close };
    const value = first.value;
    // Library strong Y rules, mirrored from _coordinateToPoint.
    let snapped = value;
    if (value > candle.high) {
      snapped = candle.high;
    } else if (value < candle.low) {
      snapped = candle.low;
    } else {
      const max = Math.max(candle.open, candle.close);
      const min = Math.min(candle.open, candle.close);
      if (value > max) {
        snapped = value - max < candle.high - value ? max : candle.high;
      } else if (value < min) {
        snapped = value - candle.low < min - value ? candle.low : min;
      } else if (max - value < value - min) {
        snapped = max;
      } else {
        snapped = min;
      }
    }
    return { ...point, value: snapped };
  };

  /** Raw price at a pane point (no magnet: convertFromPixel is a
   * plain coordinate conversion). Null when the conversion yields
   * no numeric value. */
  const pixelToValue = (
    chart: Chart,
    pt: { x: number; y: number },
  ): number | null => {
    const raw = chart.convertFromPixel([{ x: pt.x, y: pt.y }]);
    const first = Array.isArray(raw) ? raw[0] : raw;
    return typeof first?.value === 'number' ? first.value : null;
  };

  /**
   * Smooth glide (2026-12-13): seed a drag's rendered value at
   * the press cursor value, so the first engage glides in from
   * the grabbed point instead of jumping by the snap shift on
   * the first move. No-op when the press does not convert (the
   * first live step then renders exact, as before).
   */
  const seedMagnetGlide = (
    state: StickyMagnet,
    chart: Chart,
    x: number,
    y: number,
  ): void => {
    const value = pixelToValue(chart, { x, y });
    if (value === null) return;
    state.display = value;
    state.raw = value;
    state.lastStepAt = performance.now();
  };

  /** Continuous (sub-bar) timestamp at a pane point, the
   * time-side mirror of pixelToValue. Null when the conversion
   * yields no numeric timestamp. */
  const pixelToTimestamp = (
    chart: Chart,
    pt: { x: number; y: number },
  ): number | null => {
    const point = continuousPointAt(chart, pt.x, pt.y);
    return point === null ? null : point.timestamp;
  };

  /**
   * Release cursor timestamp for a rectangle point drag, from the
   * raw press -> release pixel delta — the time-side mirror of the
   * compensation's `beforePt.value + dValue`. The dragged control's
   * LIVE timestamp must NOT be used here: after a flip the stored
   * control has re-seated onto the opposite edge, so the live
   * timestamp is the opposite edge and the commit collapses to
   * zero width (rect-flip-clean, 2026-12-10 probe: every
   * horizontal / diagonal flip committed w=0, vertical flips were
   * unaffected because their value already came from the raw
   * delta). Null when any input is missing or unconvertible, in
   * which case the caller keeps today's behaviour (no correction).
   */
  const rectangleDragCursorTimestamp = (
    chart: Chart,
    beforeTimestamp: number | undefined,
    pressRaw: { x: number; y: number },
    releaseRaw: { x: number; y: number },
  ): number | null => {
    if (beforeTimestamp === undefined) return null;
    const pressTs = pixelToTimestamp(chart, pressRaw);
    const releaseTs = pixelToTimestamp(chart, releaseRaw);
    if (pressTs === null || releaseTs === null) return null;
    return beforeTimestamp + (releaseTs - pressTs);
  };

  /**
   * Item 4: whole-drag release-error compensation. The library
   * translated the points by (raw release value - SNAPPED press
   * value), so under a snapping magnet the line lands off by the
   * press snap offset. The intended final points are the pre-drag
   * points translated by the RAW press -> release delta — no
   * knowledge of the snap rule needed, and a no-op when nothing
   * snapped. Value only: timestamps are never snapped, so the x
   * translation is already exact and is left alone (recomputing it
   * from pixels could only add rounding noise). `snapShift`
   * (body-drag magnet, 2026-12-12) is the bodyDragSnapShift at
   * the release cursor, added to the delta so the committed
   * translate keeps the grabbed point on its OHLC instead of
   * the compensation undoing the live snap; 0 whenever the
   * magnet is off / outside the zone / a click. Returns true
   * when a correction was applied. Silently returns false
   * (today's behaviour) whenever any input is missing or
   * non-numeric.
   */
  const applyDragReleaseCompensation = (
    chart: Chart,
    overlay: Overlay,
    snapshot: SavedOverlay[] | null,
    pressRaw: { x: number; y: number },
    releaseRaw: { x: number; y: number },
    snapShift = 0,
  ): boolean => {
    if (snapshot === null) return false;
    const before = snapshot.find((o) => o.id === overlay.id);
    if (!before) return false;
    const live = chart.getOverlays({ id: overlay.id })[0];
    if (!live) return false;
    const beforePts = before.points;
    const livePts = live.points;
    if (beforePts.length !== livePts.length) return false;
    const pressVal = pixelToValue(chart, pressRaw);
    const releaseVal = pixelToValue(chart, releaseRaw);
    if (pressVal === null || releaseVal === null) return false;
    const dValue = releaseVal - pressVal + snapShift;
    let changed = false;
    const corrected = livePts.map((p, i) => {
      const b = beforePts[i];
      if (
        typeof p?.value !== 'number' ||
        typeof b?.value !== 'number' ||
        typeof p?.timestamp !== 'number' ||
        typeof b?.timestamp !== 'number'
      ) {
        return null;
      }
      const v = b.value + dValue;
      if (v !== p.value) changed = true;
      return { ...p, value: v };
    });
    if (corrected.some((p) => p === null)) return false;
    if (!changed) return false;
    chart.overrideOverlay({
      id: overlay.id,
      points: corrected as Array<{ timestamp: number; value: number }>,
    });
    return true;
  };


  /**
   * Rectangle release-error compensation for a control-point drag
   * (any of the eight points). Same press-snap error as the position
   * compensation above — the custom points route through
   * eventPressedOtherMove, whose anchor is the magnet-snapped press
   * point — but a rectangle point drag is not a rigid translate, so
   * the whole-points compensation would be wrong for it: it would
   * move the opposite edge on a corner drag, and it would undo a
   * midpoint drag (the normaliser re-derives the midpoints from the
   * corners, so a midpoint-only move gets forced back).
   * The intended final geometry, rebuilt from the pre-drag snapshot
   * + the RAW press -> release delta via computeRectanglePoints (the
   * same pure function the figure callback uses live, so preview and
   * commit can never disagree): the cursor is the dragged control's
   * live timestamp (the library's bar-snapped value) at the snapshot
   * value shifted by dValue (the press-snap error lives in the value
   * only — timestamps are never snapped, the Item 4 rule). A
   * midpoint's unused axis is ignored by computeRectanglePoints, so
   * one cursor shape serves all eight controls, including the
   * derived corners 6/7 (whose live position is computed from the
   * live stored corners). Returns true when a correction was
   * applied. Silently returns false (today's behaviour) whenever
   * any input is missing or non-numeric.
   */
  const applyRectanglePointDragCompensation = (
    chart: Chart,
    overlay: Overlay,
    snapshot: SavedOverlay[] | null,
    pressRaw: { x: number; y: number },
    releaseRaw: { x: number; y: number },
    pointIndex: number,
  ): boolean => {
    if (snapshot === null) return false;
    const before = snapshot.find((o) => o.id === overlay.id);
    if (!before) return false;
    const live = chart.getOverlays({ id: overlay.id })[0];
    if (!live) return false;
    const pressVal = pixelToValue(chart, pressRaw);
    const releaseVal = pixelToValue(chart, releaseRaw);
    if (pressVal === null || releaseVal === null) return false;
    const dValue = releaseVal - pressVal;
    // The snapshot predates the 6-point change for legacy saves —
    // normalise it first so the rebuild always works on corners +
    // derived midpoints.
    const beforePts = normalizeRectanglePoints(
      before.points as Array<{ timestamp: number; value: number }>,
    );
    if (beforePts.length < 2) return false;
    const beforePt = rectangleControlPoint(beforePts, pointIndex);
    if (
      beforePt === null ||
      beforePt.timestamp === undefined ||
      beforePt.value === undefined
    ) {
      return false;
    }
    // The release cursor timestamp comes from the raw press ->
    // release delta (rectangleDragCursorTimestamp), NOT from the
    // live dragged control: after a flip the stored control is the
    // opposite edge, so the live timestamp would collapse the box
    // to zero width. The value side already worked this way
    // (beforePt.value + dValue), which is why vertical flips
    // committed correctly while horizontal ones did not.
    const cursorTs = rectangleDragCursorTimestamp(
      chart,
      beforePt.timestamp,
      pressRaw,
      releaseRaw,
    );
    if (cursorTs === null) return false;
    const next = computeRectanglePoints(beforePts, pointIndex, {
      timestamp: cursorTs,
      value: beforePt.value + dValue,
    });
    const livePts = live.points;
    const differs =
      next.length !== livePts.length ||
      next.some(
        (p, i) =>
          p.timestamp !== livePts[i]?.timestamp ||
          p.value !== livePts[i]?.value,
      );
    if (!differs) return false;
    chart.overrideOverlay({
      id: overlay.id,
      points: next,
    });
    return true;
  };

  /**
   * P3 (2026-12-02): rectangle release snap. Same shape as the
   * compensation above (pre-drag snapshot + computeRectanglePoints,
   * so preview and commit agree) but the dragged control's value
   * is the release snap target (an OHLC) instead of the snapshot
   * value + the raw press -> release delta. The control's
   * timestamp comes from the raw press -> release delta
   * (rectangleDragCursorTimestamp), NOT the live dragged control:
   * after a flip the stored control is the opposite edge, so the
   * live timestamp would collapse the box to zero width — same
   * defect as the compensation (rect-flip-clean, 2026-12-10).
   * Only the value is snapped. A midpoint's unused axis is ignored
   * by computeRectanglePoints, same as the compensation.
   */
  const applyRectanglePointDragSnap = (
    chart: Chart,
    overlay: Overlay,
    snapshot: SavedOverlay[] | null,
    pointIndex: number,
    ohlc: number,
    pressRaw: { x: number; y: number },
    releaseRaw: { x: number; y: number },
  ): boolean => {
    if (snapshot === null) return false;
    const before = snapshot.find((o) => o.id === overlay.id);
    if (!before) return false;
    const live = chart.getOverlays({ id: overlay.id })[0];
    if (!live) return false;
    const beforePts = normalizeRectanglePoints(
      before.points as Array<{ timestamp: number; value: number }>,
    );
    if (beforePts.length < 2) return false;
    const beforePt = rectangleControlPoint(beforePts, pointIndex);
    if (beforePt === null || beforePt.timestamp === undefined) {
      return false;
    }
    const cursorTs = rectangleDragCursorTimestamp(
      chart,
      beforePt.timestamp,
      pressRaw,
      releaseRaw,
    );
    if (cursorTs === null) return false;
    const next = computeRectanglePoints(beforePts, pointIndex, {
      timestamp: cursorTs,
      value: ohlc,
    });
    const livePts = live.points;
    const differs =
      next.length !== livePts.length ||
      next.some(
        (p, i) =>
          p.timestamp !== livePts[i]?.timestamp ||
          p.value !== livePts[i]?.value,
      );
    // No-diff means the live drag already snapped the control to
    // the target OHLC (the figure callback re-derives the shape
    // from the live corners every frame) — the snap IS in effect,
    // so return true: the caller must skip the Item 4
    // compensation, which rebuilds from the raw press -> release
    // delta and would undo the live snap. (2026-12-03: returning
    // false here made the compensation undo a live snap whenever
    // the rebuild happened to match the live points bit-for-bit;
    // whether it matched was float luck in the derived midpoints,
    // which is why P3 S3 passed and the global-mode G1 failed.)
    if (!differs) return true;
    chart.overrideOverlay({
      id: overlay.id,
      points: next,
    });
    return true;
  };

  /**
   * rayLine release-error compensation for a p0-handle drag. Same
   * press-snap error as the rectangle compensation — the custom
   * handle routes through eventPressedOtherMove, whose anchor is
   * the magnet-snapped press point — but a rayLine handle drag is
   * not a rigid translate, so the whole-points compensation would
   * be wrong for it: it would move p1 along with p0. The intended
   * final geometry, rebuilt from the pre-drag snapshot + the RAW
   * press -> release delta (value only — timestamps are never
   * snapped, so the x translation is already exact, the Item 4
   * rule): the dragged point takes the live timestamp and the
   * snapshot value + dValue; the other point stays exactly at the
   * snapshot. Returns true when a correction was applied.
   * Silently returns false (today's behaviour) whenever any input
   * is missing or non-numeric. Only called when the P3 release
   * snap did not run (releaseSnapped is false) — when it did, the
   * p0 value is already the snapped OHLC and this rebuild would
   * undo it.
   */
  const applyRayLinePointDragCompensation = (
    chart: Chart,
    overlay: Overlay,
    snapshot: SavedOverlay[] | null,
    pressRaw: { x: number; y: number },
    releaseRaw: { x: number; y: number },
    pointIndex: number,
  ): boolean => {
    if (snapshot === null) return false;
    const before = snapshot.find((o) => o.id === overlay.id);
    if (!before) return false;
    const live = chart.getOverlays({ id: overlay.id })[0];
    if (!live) return false;
    const pressVal = pixelToValue(chart, pressRaw);
    const releaseVal = pixelToValue(chart, releaseRaw);
    if (pressVal === null || releaseVal === null) return false;
    const dValue = releaseVal - pressVal;
    const beforePts = before.points;
    if (beforePts.length < 2) return false;
    const livePt = live.points[pointIndex];
    if (typeof livePt?.timestamp !== 'number') return false;
    const liveTs = livePt.timestamp;
    const dragged = beforePts[pointIndex];
    if (
      dragged === undefined ||
      dragged.timestamp === undefined ||
      dragged.value === undefined
    ) {
      return false;
    }
    const corrected = beforePts.map((p) => ({ ...p }));
    const c = corrected[pointIndex];
    if (c === undefined) return false;
    c.timestamp = liveTs;
    if (typeof c.value === 'number') c.value = c.value + dValue;
    const livePts = live.points;
    const differs =
      corrected.length !== livePts.length ||
      corrected.some(
        (p, i) =>
          p.timestamp !== livePts[i]?.timestamp ||
          p.value !== livePts[i]?.value,
      );
    if (!differs) return false;
    chart.overrideOverlay({
      id: overlay.id,
      points: corrected as Array<{ timestamp: number; value: number }>,
    });
    return true;
  };

  /**
   * P3 (2026-12-02): absolute point-figure release snap (ray
   * anchor / direction and any other default 'point' figure drag:
   * the library sets the point straight to the cursor, so the
   * snap only moves the value to the OHLC — the timestamp is
   * already the cursor's bar). shiftAll moves every point by the
   * same value delta: the ray's anchor drag carries the direction
   * point with it (G2), so snapping the anchor must carry the
   * direction too or the ray's angle would change. Only the ray
   * anchor (point 0) shifts all; a direction drag snaps just
   * itself.
   */
  const applyPointDragSnap = (
    chart: Chart,
    overlay: Overlay,
    pointIndex: number,
    ohlc: number,
    shiftAll: boolean,
  ): boolean => {
    const live = chart.getOverlays({ id: overlay.id })[0];
    if (!live) return false;
    const pts = live.points as Array<{
      timestamp?: number;
      value?: number;
    }>;
    const p = pts[pointIndex];
    if (!p || typeof p.value !== 'number') return false;
    const dv = ohlc - p.value;
    // dv === 0 means the live drag already put the point on the
    // target OHLC — the snap IS in effect, so return true: the
    // caller must skip the Item 4 compensation, which would move
    // the point back to the raw release value. (Same 2026-12-03
    // fix as applyRectanglePointDragSnap above.)
    if (dv === 0) return true;
    const next = shiftAll
      ? pts.map((q) =>
          typeof q.value === 'number'
            ? { ...q, value: q.value + dv }
            : { ...q },
        )
      : pts.map((q, i) =>
          i === pointIndex && typeof q.value === 'number'
            ? { ...q, value: ohlc }
            : { ...q },
        );
    chart.overrideOverlay({
      id: overlay.id,
      points: next,
    });
    return true;
  };

  /**
   * P5 hover highlight: bump the hovered overlay's line width by
   * 1px (size 1 -> 2 for the default style). Only the width is
   * touched — never the colour — and the exact saved width is
   * restored on leave, so a hover can never leak a style change
   * into the persisted drawing. The enter/leave pair is
   * edge-triggered by the library (one call per hover-target
   * change), never per frame, so there is no per-frame override
   * cost. A no-op when the overlay has no numeric line size
   * (text-only drawings) or is already highlighted.
   */
  const applyHoverHighlight = (chart: Chart, overlay: Overlay): void => {
    if (hoveredOverlayLineSizeRef.current.has(overlay.id)) return;
    const size = overlay.styles?.line?.size;
    if (typeof size !== 'number') return;
    hoveredOverlayLineSizeRef.current.set(overlay.id, size);
    chart.overrideOverlay({
      id: overlay.id,
      styles: { line: { size: size + 1 } },
    });
  };

  /** P5: restore the line width saved by applyHoverHighlight. A
   * no-op when nothing was saved (never highlighted, or already
   * restored) — in particular when the overlay was deleted while
   * hovered, the live lookup simply finds nothing to restore. */
  const clearHoverHighlight = (chart: Chart, overlay: Overlay): void => {
    const saved = hoveredOverlayLineSizeRef.current.get(overlay.id);
    if (saved === undefined) return;
    hoveredOverlayLineSizeRef.current.delete(overlay.id);
    const live = chart.getOverlays({ id: overlay.id })[0];
    if (!live) return;
    chart.overrideOverlay({
      id: overlay.id,
      styles: { line: { size: saved } },
    });
  };


  /**
   * Rectangle draw preview: derive the four edge midpoints from the
   * two diagonal corners while the draw is in progress, so the
   * finished shape is already showing when the draw ends. Mutate
   * overlay.points in place; never overrideOverlay during a draw.
   * Runs AFTER the Shift preview hook (onDrawingPreview), so the midpoints derive
   * from the Shift-constrained corners, not the raw mouse point.
   */
  const applyRectanglePreviewNormalize = (overlay: Overlay): void => {
    if (overlay.name !== 'rectangle') return;
    const pts = overlay.points;
    if (pts.length < 2) return;
    if (
      pts[0].timestamp === undefined ||
      pts[0].value === undefined ||
      pts[1].timestamp === undefined ||
      pts[1].value === undefined
    ) {
      return;
    }
    const next = normalizeRectanglePoints(
      pts as Array<{ timestamp: number; value: number }>,
    );
    next.forEach((p, i) => {
      const live = pts[i];
      if (live) {
        live.timestamp = p.timestamp;
        live.value = p.value;
      } else {
        pts.push({ timestamp: p.timestamp, value: p.value });
      }
    });
  };

  // ---- drawing persistence -------------------------------------------
  // Thin wrappers over the DrawingPersistence instance: every
  // internal call site keeps calling these names. persist returns a
  // PersistResult; `warning: undefined` means the write was skipped,
  // so the saveWarning banner is left untouched (as the old inline
  // early returns did); null clears it.

  const readMergedList = (
    symbol: string,
    interval: string,
  ): SavedOverlay[] => deps.persistence.readMergedList(symbol, interval);

  const persistDrawings = (symbol: string, interval: string) => {
    const result = deps.persistence.persist(symbol, interval, {
      suppressSave: deps.suppressSaveRef.current,
      lastRestoredKey: deps.lastRestoredKeyRef.current,
    });
    if (result.warning !== undefined) deps.onSaveWarning(result.warning);
  };

  // ---- text annotation ---------------------------------------------

  /** Midpoint of a two-point drawing — the text annotation's anchor.
   *  Single-point tools (priceLine, simpleTag, the standalone text
   *  annotation) anchor on their only point. */
  const annotationMidpoint = (
    points: Array<{ timestamp: number; value: number }>,
  ): { timestamp: number; value: number } | null => {
    if (points.length < 1) return null;
    const [a, b] = points;
    if (
      a.timestamp === undefined ||
      a.value === undefined
    ) {
      return null;
    }
    if (points.length < 2 || b === undefined) return a;
    if (
      b.timestamp === undefined ||
      b.value === undefined
    ) {
      return null;
    }
    return {
      timestamp: Math.round((a.timestamp + b.timestamp) / 2),
      value: (a.value + b.value) / 2,
    };
  };

  /**
   * Keep a main line's accompanying text annotation in sync: create it
   * when the line gains text, move it to the line's midpoint when the
   * line moves, match its visibility/zLevel, and delete it when the
   * line loses its text. No-op when nothing changed. The annotation is
   * never persisted on its own (toSavedOverlay excludes it) — it is
   * always rebuilt from the main line.
   */
  const syncTextAnnotation = (mainId: string) => {
    const chart = deps.getChart();
    if (!chart) return;
    const main = chart.getOverlays({ id: mainId })[0];
    if (!main || main.name === TEXT_ANNOTATION_NAME) return;
    const annId = textAnnotationId(mainId);
    // Rectangles render their own in-box label (registerRectangleOverlay),
    // so they must never get a companion textAnnotation: the companion
    // is anchored at the midpoint timestamp/value, which converts to a
    // pixel ~5px off the in-box label's exact pixel-centre anchor
    // (bar-slot quantisation of the time axis), so the same string was
    // drawn twice 5px apart and the glyphs overlapped ('O9B' repro,
    // 2026-12-07). Remove a stale companion left by the old behaviour.
    if (main.name === 'rectangle') {
      const stale = chart.getOverlays({ id: annId })[0];
      if (stale) chart.removeOverlay({ id: annId });
      return;
    }
    const ext = (main.extendData ?? {}) as Record<string, unknown>;
    const text = parseOverlayText(ext.text);
    const existing = chart.getOverlays({ id: annId })[0];
    if (!text) {
      if (existing) chart.removeOverlay({ id: annId });
      return;
    }
    const mid = annotationMidpoint(
      main.points as Array<{ timestamp: number; value: number }>,
    );
    if (!mid) return;
    const weight =
      text.bold && text.italic
        ? 'italic bold'
        : text.bold
          ? 'bold'
          : text.italic
            ? 'italic'
            : 'normal';
    if (existing) {
      // Continuous X (2026-12-13): midpoint timestamp is sub-bar
      // once the main line has been body-dragged.
      markOverlayContinuous(existing);
      const ep = existing.points[0];
      const samePoint =
        ep !== undefined &&
        ep.timestamp === mid.timestamp &&
        ep.value === mid.value;
      const sameVisible = existing.visible === main.visible;
      const sameZ = (existing.zLevel ?? 0) === (main.zLevel ?? 0);
      const sameText =
        JSON.stringify(
          (existing.extendData as Record<string, unknown> | undefined)?.text,
        ) === JSON.stringify(text);
      if (samePoint && sameVisible && sameZ && sameText) return;
      chart.overrideOverlay({
        id: annId,
        points: [mid],
        visible: main.visible,
        zLevel: main.zLevel ?? 0,
        fixedZLevel: true,
        styles: { text: { color: text.color, size: text.size, weight } },
        extendData: { text },
      });
      return;
    }
    chart.createOverlay({
      id: annId,
      groupId: main.groupId || mainId,
      name: TEXT_ANNOTATION_NAME,
      points: [mid],
      styles: { text: { color: text.color, size: text.size, weight } },
      lock: true,
      visible: main.visible,
      zLevel: main.zLevel ?? 0,
      fixedZLevel: true,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      extendData: { text },
    });
    markOverlayContinuousById(chart, annId);
  };

  /** Rebuild every text annotation from its main line (after restore /
   *  undo / redo, which wipe and recreate the mains). */
  const syncAllTextAnnotations = () => {
    const chart = deps.getChart();
    if (!chart) return;
    for (const o of chart.getOverlays()) {
      if (o.name === TEXT_ANNOTATION_NAME || o.name === MEASURE_NAME) {
        continue;
      }
      syncTextAnnotation(o.id);
    }
  };

  // ---- undo / redo (thin wrappers over the history manager) ------

  const pushHistory = () => {
    deps.history.push(
      readMergedList(deps.getSymbol(), deps.getInterval()),
    );
  };

  // ---- Stage C: global hide/lock + multi-select helpers ----------

  /** Whether either global flag is on right now. */
  const globalFlagsOn = (): boolean => {
    const f = deps.getGlobalDrawingState?.();
    return f !== undefined && (f.hideAll || f.lockAll);
  };

  /**
   * (Re-)apply the global hide/lock flags to every live overlay
   * (shadow snapshot + effective override, then text-annotation
   * sync per affected id). No-op when the module is absent.
   * Call sites: restore end, draw end, copy/paste/preset create,
   * per-overlay visible/lock edits while a flag is on, and the
   * list batch actions.
   */
  const applyGlobalState = (): string[] => {
    const chart = deps.getChart();
    const gs = deps.globalState;
    const flags = deps.getGlobalDrawingState?.();
    if (!chart || !gs || !flags) return [];
    const ids = gs.apply(chart, flags);
    for (const id of ids) syncTextAnnotation(id);
    return ids;
  };

  /**
   * G-11: pop back the pre-draw history push for the arm in progress.
   * Called wherever an unfinished draw is discarded (Esc, disarm,
   * tool switch, clear-all); a no-op once the draw has ended.
   */
  const cancelPendingArmPush = () => {
    deps.history.cancelPendingArmPush();
  };

  /**
   * Reset klinecharts' internal "clicked overlay" record after overlays
   * are removed and recreated with the same ids (undo/redo, restore).
   * Without this, the chart still believes the (removed) overlay is
   * the clicked one, so the next click on the recreated overlay fires
   * neither onSelected nor onDeselected — setClickOverlayInfo
   * short-circuits when id + figure match — and the line looks
   * unclickable until the user clicks empty space first (verified
   * with a headless probe). getChartStore is not in the public types
   * (10.1.1), so this is guarded: if a future klinecharts removes it,
   * the reset silently no-ops and selection still recovers after one
   * empty-space click.
   * P5: the same reset also clears the store's "hovered overlay"
   * record. During a draw, the progress overlay's figure mouseMove
   * sets the hover to the draft (point figure); when the draw ends
   * the draft becomes the finished overlay with the same id, so the
   * store still records it as hovered — and setHoverOverlayInfo only
   * fires onMouseEnter when the overlay id CHANGES, so the first
   * real hover onto the freshly drawn line never fires enter and the
   * highlight stays dead until the mouse leaves and re-enters (a
   * headless probe confirmed the stale record and the missing enter).
   * The leave processor restores any highlight that is actually
   * active when the reset runs (a hovered line deselected by an
   * empty-space click), so the reset can never leak a widened line;
   * the enter processor is a no-op because the reset hovers nothing.
   * Called at draw end as well as deselect/restore: the stale hover
   * is created by the draw itself.
   */
  const resetChartClickOverlay = () => {
    const chart = deps.getChart();
    if (!chart) return;
    try {
      const store = (
        chart as unknown as {
          getChartStore?: () => {
            setClickOverlayInfo?: (
              info: {
                paneId: string;
                overlay: null;
                figureType: string;
                figureIndex: number;
                figure: null;
              },
              onSelected: () => boolean,
              onDeselected: () => boolean,
            ) => void;
            setHoverOverlayInfo?: (
              info: {
                paneId: string;
                overlay: null;
                figureType: string;
                figureIndex: number;
                figure: null;
              },
              onEnter: () => boolean,
              onLeave: (overlay: Overlay, figure: unknown) => boolean,
            ) => void;
          };
        }
      ).getChartStore?.();
      store?.setClickOverlayInfo?.(
        {
          paneId: 'candle_pane',
          overlay: null,
          figureType: 'none',
          figureIndex: -1,
          figure: null,
        },
        () => false,
        () => false,
      );
      store?.setHoverOverlayInfo?.(
        {
          paneId: 'candle_pane',
          overlay: null,
          figureType: 'none',
          figureIndex: -1,
          figure: null,
        },
        () => false,
        (overlay) => {
          clearHoverHighlight(chart, overlay);
          return false;
        },
      );
    } catch {
      // Internal API unavailable — see comment above.
    }
  };

  /**
   * Point klinecharts' internal "clicked overlay" record at the given
   * overlay (draw end only). A drag-draw never passes through the
   * library's click handling, so after onDrawEnd the store still
   * believes nothing is clicked: the custom point figures (which
   * read the click record via lineStatsVisible) would stay hidden
   * even though the fresh overlay is selected, and a later blank
   * tap would deselect only through the 150ms timer with no redraw
   * to follow, leaving the points on screen as a stale frame.
   * Pointing the record at the fresh overlay makes the draw-end
   * selection behave exactly like a tap-select: the points show at
   * once, and a blank tap clears the record synchronously
   * (onDeselected + updatePane) so the points hide with the
   * deselect. Guarded like resetChartClickOverlay: if a future
   * klinecharts removes these internals, the sync silently no-ops
   * and selection still works through the React mirror
   * (setSelectedOverlayForPoints); only the stale-frame timing
   * degrades. The callbacks are () => false so the library does
   * not re-fire the controller's onSelected / onDeselected — the
   * controller already set the selection. Skips when the record
   * already points at this overlay (a tap-draw set it). Never call
   * from the chart-initiated onDeselected path (same reason as
   * resetChartClickOverlay).
   */
  const syncChartClickOverlayTo = (id: string) => {
    const chart = deps.getChart();
    if (!chart) return;
    try {
      const overlay = chart.getOverlays({ id })[0];
      if (!overlay) return;
      const store = (
        chart as unknown as {
          getChartStore?: () => {
            getClickOverlayInfo?: () => { overlay?: { id?: string } | null };
            setClickOverlayInfo?: (
              info: {
                paneId: string;
                overlay: unknown;
                figureType: string;
                figureIndex: number;
                figure: null;
              },
              onSelected: () => boolean,
              onDeselected: () => boolean,
            ) => void;
          };
        }
      ).getChartStore?.();
      if (store?.getClickOverlayInfo?.()?.overlay?.id === id) return;
      store?.setClickOverlayInfo?.(
        {
          paneId: 'candle_pane',
          overlay,
          figureType: 'none',
          figureIndex: -1,
          figure: null,
        },
        () => false,
        () => false,
      );
    } catch {
      // Internal API unavailable — see comment above.
    }
  };

  /**
   * Finish an in-progress multi-point drawing (path/pen) the way the
   * library's own double-click handler does: forceComplete the
   * overlay, complete the chart store's progress record, then run its
   * onDrawEnd (persist + disarm). Returns false when the overlay is
   * not a finishable in-progress path/pen (fewer than 2 points, or
   * the internal API is unavailable) — the caller then cancels it
   * instead. Guarded like resetChartClickOverlay: if a future
   * klinecharts removes these internals, the finish silently no-ops.
   */
  const finishDrawing = (id: string): boolean => {
    const chart = deps.getChart();
    if (!chart) return false;
    try {
      const overlay = chart.getOverlays({ id })[0];
      if (!overlay) return false;
      if (overlay.name !== 'path' && overlay.name !== 'pen') return false;
      const complete = overlay.points.filter(
        (p) => p.timestamp !== undefined && p.value !== undefined,
      );
      if (complete.length < 2) return false;
      const imp = overlay as unknown as {
        forceComplete?: () => void;
        onDrawEnd?: (e: { chart: Chart; overlay: Overlay }) => void;
      };
      const store = (
        chart as unknown as {
          getChartStore?: () => {
            progressOverlayComplete?: () => void;
            getProgressOverlayInfo?: () => unknown;
          };
        }
      ).getChartStore?.();
      if (
        typeof imp.forceComplete !== 'function' ||
        typeof store?.progressOverlayComplete !== 'function' ||
        store?.getProgressOverlayInfo?.() == null
      ) {
        return false;
      }
      imp.forceComplete();
      store.progressOverlayComplete();
      imp.onDrawEnd?.({ chart, overlay });
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Finish a position draw stuck on the y-axis tap (see the
   * interface note): the library placed the 2nd point but never
   * advanced the step, so the draw sits at its last placement
   * step with both points committed. Completing it here runs the
   * normal onDrawEnd path (createPositionPointsFromDraw), so the
   * saved points are the tap's own entry/TP at 1:2R — never the
   * next tap's price. A draw at step 1 (only the entry placed) or
   * any non-position draw is left alone.
   */
  const finishStuckPositionDraw = (): boolean => {
    const chart = deps.getChart();
    if (!chart) return false;
    const id = drawingIdRef.current;
    if (!id) return false;
    try {
      const overlay = chart.getOverlays({ id })[0];
      if (!overlay) return false;
      if (!isPositionTool(overlay.name)) return false;
      // Stuck = waiting on the last placement step (totalStep 3:
      // currentStep 2) with both points already committed by the
      // tap. Anything else is a draw still in progress.
      if (overlay.currentStep !== overlay.totalStep - 1) return false;
      const complete = overlay.points.filter(
        (p) => p.timestamp !== undefined && p.value !== undefined,
      );
      if (complete.length < 2) return false;
      const imp = overlay as unknown as {
        forceComplete?: () => void;
        onDrawEnd?: (e: { chart: Chart; overlay: Overlay }) => void;
      };
      const store = (
        chart as unknown as {
          getChartStore?: () => {
            progressOverlayComplete?: () => void;
            getProgressOverlayInfo?: () => unknown;
          };
        }
      ).getChartStore?.();
      if (
        typeof imp.forceComplete !== 'function' ||
        typeof store?.progressOverlayComplete !== 'function' ||
        store?.getProgressOverlayInfo?.() == null
      ) {
        return false;
      }
      imp.forceComplete();
      store.progressOverlayComplete();
      imp.onDrawEnd?.({ chart, overlay });
      return true;
    } catch {
      return false;
    }
  };

  /**
   * Programmatic deselect: clear the React selection AND the chart's
   * stored click-overlay record, so the next click on the same drawing
   * still fires onSelected — the store short-circuits when id +
   * figureType + figureIndex are unchanged (the Phase 2 undo case;
   * a drag + Escape leaves the same stale record behind).
   * Never call from the chart-initiated onDeselected path: the store
   * is mid-flight there and resetting would clobber the record the
   * in-progress click just stored.
   */
  const deselect = () => {
    setSelected(null);
    // Stage C: deselecting clears the canvas multi-select too.
    deps.multiSelect?.clear();
    resetChartClickOverlay();
  };

  // ---- overlay creation --------------------------------------------


  /**
   * Position v2 points for overlayCreate. Old-format saves
   * (extendData.v !== 2) are migrated to the 3-point layout
   * (4-point: p3 dropped, p1/p2 swapped; 3-point old: p1/p2 swapped;
   * 2-point: target derived from the RR default; zero-risk: stop
   * nudged 1 tick off the entry; posBoxLeft, the pre-redesign left
   * edge, is applied onto points[0].timestamp). v2 saves are only
   * structurally validated (tEnd sync, min width, wrong-sided
   * target/stop) without re-snapping stored prices. extendData.v
   * is stamped 2 and posBoxLeft dropped. When anything changed,
   * the migration writeback flag is set so restoreDrawings
   * persists the converted list immediately.
   */
  const positionPointsForCreate = (
    saved: SavedOverlay,
    ext: Record<string, unknown>,
  ): Array<{ timestamp: number; value: number }> => {
    const isLong = saved.name === 'longPosition';
    const snap = getPositionSnapConfig();
    const points = saved.points.map((p) => ({
      timestamp: p.timestamp,
      value: p.value,
    }));
    if (ext.v === POSITION_V2 && points.length >= 3) {
      const clamped = clampPositionPoints(
        points,
        snap.tickSize,
        snap.intervalMs,
        isLong,
        false,
      );
      if (
        clamped.some(
          (p, i) =>
            p.timestamp !== points[i].timestamp ||
            p.value !== points[i].value,
        )
      ) {
        positionMigrationWritebackRef.current = true;
      }
      ext.v = POSITION_V2;
      delete ext.posBoxLeft;
      return clamped;
    }
    // v2 save with only 2 points: an interactive draw that was
    // persisted mid-draw (e.g. the y-axis tap never advanced the
    // step, and a later persist saved the in-progress overlay).
    // Its 2nd point is the TP candidate, NOT the legacy stop —
    // complete it exactly like onDrawEnd does (1:2R from entry/TP)
    // instead of the legacy branch, which would read it as the stop
    // and derive a degenerate target at the entry. Genuine legacy
    // 2-point saves have ext.v !== 2 and keep the old migration.
    if (ext.v === POSITION_V2 && points.length === 2) {
      const p0 = points[0];
      const p1 = points[1];
      if (
        p0.timestamp !== undefined &&
        p0.value !== undefined &&
        p1.timestamp !== undefined &&
        p1.value !== undefined
      ) {
        const chart = deps.getChart();
        const completed = createPositionPointsFromDraw(
          p0.timestamp,
          p0.value,
          p1.timestamp,
          p1.value,
          chart ? getVisiblePriceRange(chart) : null,
          snap.tickSize,
          snap.intervalMs,
        );
        if (
          completed.some(
            (p, i) =>
              p.timestamp !== points[i]?.timestamp ||
              p.value !== points[i]?.value,
          )
        ) {
          positionMigrationWritebackRef.current = true;
        }
        ext.v = POSITION_V2;
        delete ext.posBoxLeft;
        return completed;
      }
    }
    const posRR =
      typeof ext.posRR === 'number' && ext.posRR > 0 ? ext.posRR : 2;
    const posBoxLeft =
      typeof ext.posBoxLeft === 'number' ? ext.posBoxLeft : undefined;
    const migrated = migratePositionPoints(
      isLong,
      points,
      { posRR, posBoxLeft },
      snap.tickSize,
      snap.intervalMs,
    );
    if (migrated.changed) {
      positionMigrationWritebackRef.current = true;
    }
    ext.v = POSITION_V2;
    delete ext.posBoxLeft;
    return migrated.points;
  };

  const overlayCreate = (saved: SavedOverlay): OverlayCreate => {
    // A saved drawing without styles adopts THIS tool's remembered
    // style (not the global last style — a rectangle's fill must
    // not leak into the next line).
    const style = saved.styles ?? deps.getToolMemory(saved.name).style;
    const ext: Record<string, unknown> = { ...(saved.extendData ?? {}) };
    // Legacy v2 fields never go back into extendData.
    delete ext.scope;
    delete ext.interval;
    // Visibility + text are first-class SavedOverlay fields (v3).
    if (saved.visibleIntervals !== undefined) {
      ext.visibleIntervals = saved.visibleIntervals;
    } else {
      delete ext.visibleIntervals;
    }
    if (saved.text) {
      ext.text = saved.text;
    } else {
      delete ext.text;
    }
    const isRect = saved.name === 'rectangle';
    const isFib = isFibTool(saved.name);
    const isShape = saved.name === 'ellipse' || saved.name === 'triangle';
    if (isRect) {
      ext.fillOpacity =
        typeof ext.fillOpacity === 'number'
          ? ext.fillOpacity
          : deps.getToolMemory(saved.name).style.fillOpacity;
      ext.rectBorder = ext.rectBorder !== false;
      ext.rectMiddleLine = ext.rectMiddleLine === true;
      ext.rectFill = ext.rectFill === true;
    }
    if (isShape) {
      ext.fillOpacity =
        typeof ext.fillOpacity === 'number'
          ? ext.fillOpacity
          : deps.getToolMemory(saved.name).style.fillOpacity;
      ext.fill = ext.fill === true;
    }
    if (isFib) {
      // Levels: keep a valid saved list, else the tool's default
      // (spiral has no levels). Level colours likewise. Per-level
      // on/off: parallel to levels, missing entries mean enabled.
      if (saved.name !== 'fibSpiral') {
        ext.levels = fibLevelsOf({ extendData: ext }, saved.name);
        const levels = ext.levels as number[];
        const enabled = Array.isArray(ext.levelEnabled)
          ? (ext.levelEnabled as unknown[])
          : [];
        ext.levelEnabled = levels.map((_, i) => enabled[i] !== false);
      }
      ext.levelColors =
        Array.isArray(ext.levelColors) &&
        (ext.levelColors as unknown[]).every((v) => typeof v === 'string')
          ? ext.levelColors
          : FIB_LEVEL_COLORS;
      if (
        saved.name === 'fibonacciRetracement' ||
        saved.name === 'fibChannel' ||
        saved.name === 'fibFan'
      ) {
        ext.fibExtend = fibExtendOf({ extendData: ext }, saved.name);
      }
      if (saved.name === 'fibonacciRetracement') {
        ext.fibBackground = ext.fibBackground === true;
        ext.showTrendline = ext.showTrendline === true;
      }
      ext.fibLevelText = ext.fibLevelText !== false;
    }
    if (isPitchforkTool(saved.name)) {
      ext.pitchExtend = pitchExtendOf({ extendData: ext });
      const opts = pitchOptionsOf({ extendData: ext });
      ext.showMedian = opts.showMedian;
      ext.showOuter = opts.showOuter;
      ext.medianBold = opts.medianBold;
    }
    if (isGannTool(saved.name)) {
      ext.gannExtend = gannExtendOf({ extendData: ext });
      const opts = gannOptionsOf({ extendData: ext }, saved.name);
      ext.gannAnglesEnabled = opts.anglesEnabled;
      ext.gannMainBold = opts.mainBold;
      ext.gannAngleText = opts.angleText;
      ext.gannGrid = opts.grid;
      ext.gannShowDiagonal = opts.showDiagonal;
      ext.gannShowMidlines = opts.showMidlines;
      ext.gannShowLabels = opts.showLabels;
    }
    if (isPatternTool(saved.name)) {
      const opts = patternOptionsOf({ extendData: ext });
      ext.patternShowLabels = opts.showLabels;
      ext.patternShowNeckline = opts.showNeckline;
      ext.patternShowDashed = opts.showDashed;
      ext.patternShowRatios = opts.showRatios;
    }
    // Price label (needDefaultYAxisFigure). Horizontal tools, rectangles
    // and Fibonacci default to on; other line tools default to off;
    // simpleTag's own Y-axis tag already shows the price (see
    // defaultPriceLabel).
    const priceLabel =
      ext.priceLabel === false
        ? false
        : ext.priceLabel === true
          ? true
          : defaultPriceLabel(saved.name);
    ext.priceLabel = priceLabel;
    if (saved.name === MEASURE_NAME) {
      ext.intervalMs = INTERVAL_MS[deps.getInterval()] ?? 0;
    }
    // Position tools: migrate on restore (see
    // positionPointsForCreate) — a stored position is never
    // wrong-sided, and a legacy 2-/3-/4-point save gains the 3-point
    // v2 layout here. The migration writeback flag makes
    // restoreDrawings persist the converted list immediately.
    // Rectangle: normalise on restore — a stored rectangle is never
    // missing its midpoints, and a legacy 2-point save (drawn before
    // the 6-point change) gains its four edge midpoints here, so
    // they get draggable dots instead of only existing after the
    // next draw. Normalising twice is idempotent.
    const pointsForCreate =
      isPositionTool(saved.name) && saved.points.length >= 2
        ? positionPointsForCreate(saved, ext)
        : saved.name === 'rectangle' && saved.points.length >= 2
          ? normalizeRectanglePoints(
              saved.points as Array<{ timestamp: number; value: number }>,
            )
          : saved.points;
    return {
      ...(saved.id ? { id: saved.id } : {}),
      name: saved.name,
      ...(pointsForCreate.length > 0
        ? {
            points: pointsForCreate.map((p) => ({
              timestamp: p.timestamp,
              value: p.value,
            })),
          }
        : {}),
      mode: currentOverlayMode(),
      // Rectangle axis labels are custom figures (chart-theme.ts);
      // the library default would draw one label per stored point
      // (six, stacked). ext.priceLabel gates the custom figure.
      needDefaultYAxisFigure: saved.name === 'rectangle' ? false : priceLabel,
      // simpleTag's built-in template has no point figure (OverlayImp
      // default false) and the text annotation's template turns it off
      // for companions — both need one as standalone drawings, or they
      // can never be selected again after placement.
      ...(saved.name === 'simpleTag' ||
      saved.name === TEXT_ANNOTATION_NAME
        ? { needDefaultPointFigure: true }
        : {}),
      styles: stylesForOverlay(
        style,
        typeof ext.fillOpacity === 'number' ? ext.fillOpacity : undefined,
        typeof ext.fillColor === 'string' ? ext.fillColor : undefined,
      ),
      lock: saved.lock ?? false,
      visible: saved.visible ?? true,
      // Declared draw level; fixedZLevel keeps hover from temporarily
      // raising an overlay above the order the user chose.
      zLevel: saved.zLevel ?? 0,
      fixedZLevel: true,
      extendData: ext,
      onDrawStart: (e) => {
        if (deps.restoringRef.current) return;
        drawingIdRef.current = e.overlay.id;
      },
      onDrawing: (e) => {
        if (deps.restoringRef.current) return;
        // Single magnet (2026-12-10): the in-progress overlay
        // follows the effective mode live, so a mid-draw magnet
        // switch (or Ctrl press/release) applies to the rest of
        // the draw. Only when the live mode differs, so there is
        // no per-frame override cost.
        // Rect-magnet draw gate: a strong_magnet base is gated by
        // drawMagnetMode — strong only when the cursor is within
        // 24px of the cursor candle's nearest OHLC, else normal
        // so the point lands raw. The library reads o.mode per
        // frame, so this flip governs the next preview point and
        // the click that places it; the click uses the mode from
        // the last mousemove, which is the click pixel (the mouse
        // hovers there before clicking). The FIRST click with no
        // hover behind it is covered by the pointerdown gate
        // (setDrawMagnetModeAt), which runs before the click.
        applyDrawMagnetMode(e.chart, e.overlay.id, e.x, e.y, e.overlay);
        // Stage A: live-draw preview hook (Shift constrain). Mutates
        // preview points in place; never overrideOverlays.
        deps.onDrawingPreview?.(e.chart, e.overlay);
        // Rectangle: derive the edge midpoints from the corners, so
        // the finished shape is already showing when the draw ends.
        // Runs AFTER the Shift preview hook above: the midpoints
        // must derive from the Shift-constrained corners, not the
        // raw mouse point (a pre-constrain derivation would be one
        // frame stale, and the draw-end normaliser below re-derives
        // them anyway).
        applyRectanglePreviewNormalize(e.overlay);
      },
      onDrawEnd: (e) => {
        if (deps.restoringRef.current) return;
        // Continuous X (2026-12-13): the draw is finished, so
        // flip to the library's sub-bar drag/render path — body
        // and control drags then follow the cursor horizontally
        // instead of stepping candle to candle. Placement above
        // already happened bar-snapped (step mode), unchanged.
        markOverlayContinuous(e.overlay);
        // Stage B: mark the completing click so handleContainerClick
        // does not treat it as an eraser click on the line it just
        // created (or, for a failed draw, on a nearby line). Only
        // interactive draws reach onDrawEnd (programmatic creates
        // never fire it), and the next pointerdown clears the mark.
        deps.drawJustEndedRef.current = true;
        // P5: the draw leaves the store's hover record pointing at
        // the draft (same id as the finished overlay), which would
        // swallow the first real onMouseEnter onto it — clear the
        // stale click + hover records now (see resetChartClickOverlay).
        resetChartClickOverlay();
        // Rect-magnet draw gate: the draw leaves the overlay mode
        // at the last gated value ('normal' when the final click
        // was far from any OHLC). Restore the canonical mode so
        // the finished overlay's stored mode is the same as
        // before the gate existed (strong_magnet when the magnet
        // is on) — the drag press-start saves/restores this mode,
        // and a later draw on a fresh overlay re-derives it.
        const liveEnd = e.chart.getOverlays({ id: e.overlay.id })[0];
        const canonicalMode = currentOverlayMode();
        if (liveEnd && liveEnd.mode !== canonicalMode) {
          e.chart.overrideOverlay({ id: e.overlay.id, mode: canonicalMode });
        }
        // Position tools (v2, Phase B §4.2): a two-click draw
        // (totalStep: 3) — the first click sets the entry, the
        // second click (or press-drag release) sets the target;
        // the stop is derived at the 3% visible-range default
        // (see createPositionPointsFromDraw). Only the committed
        // points are trusted: the preview holds the live cursor
        // point, and the completing click can land before the
        // preview has processed a mousemove at the final point
        // (the 0.33 bug's root cause) — so the stop is re-derived
        // from the committed entry/target here, never copied from
        // preview state.
        if (isPositionTool(e.overlay.name)) {
          const pts = e.overlay.points;
          if (
            pts.length >= 2 &&
            pts[0].timestamp !== undefined &&
            pts[0].value !== undefined &&
            pts[1].timestamp !== undefined &&
            pts[1].value !== undefined
          ) {
            const snap = getPositionSnapConfig();
            const next = createPositionPointsFromDraw(
              pts[0].timestamp,
              pts[0].value,
              pts[1].timestamp,
              pts[1].value,
              getVisiblePriceRange(e.chart),
              snap.tickSize,
              snap.intervalMs,
            );
            e.chart.overrideOverlay({
              id: e.overlay.id,
              points: next,
            });
          }
        }
        // Rectangle: same stale-preview discipline as the position
        // above (the 0.33 fix). The draw is two clicks (the two
        // diagonal corners); the preview normaliser appends the four
        // midpoints from the LIVE mouse position, and the completing
        // click can land before the preview has processed a mousemove
        // at the final corner — a stale preview midpoint would
        // otherwise be committed as-is. Only the first two points
        // are passed in: the normaliser re-derives all four midpoints
        // from the committed corners, so a fast second click can
        // never freeze a midpoint mid-edge. A 2-click draw never has
        // user-set midpoints, so re-deriving them loses nothing.
        if (e.overlay.name === 'rectangle') {
          const pts = e.overlay.points;
          // Axis-tap completion repair: a click on the price-axis
          // widget creates a corner with a value but no timestamp
          // (the axis has no time coordinate), so the stored corner
          // is malformed and the normaliser below — which requires
          // both timestamps — is skipped. Repair the missing
          // timestamp(s) from the library-derived midpoints, which
          // do carry them: the two edge-midpoints hold the left and
          // right edge timestamps (min/max of pts[3]/pts[5]). A
          // missing corner takes the edge timestamp that is NOT the
          // other corner's, so the box is unchanged; the normaliser
          // is order-independent, so the both-missing fallback
          // (p0 right, p1 left) is safe too.
          if (pts.length >= 6) {
            const midA = pts[3]?.timestamp;
            const midB = pts[5]?.timestamp;
            if (midA !== undefined && midB !== undefined) {
              const leftTs = Math.min(midA, midB);
              const rightTs = Math.max(midA, midB);
              if (
                pts[0]?.timestamp === undefined &&
                pts[0]?.value !== undefined
              ) {
                pts[0].timestamp =
                  pts[1]?.timestamp === rightTs ? leftTs : rightTs;
              }
              if (
                pts[1]?.timestamp === undefined &&
                pts[1]?.value !== undefined
              ) {
                pts[1].timestamp =
                  pts[0]?.timestamp === rightTs ? leftTs : rightTs;
              }
            }
          }
          // 2-point fallback: no mousemove ran during the draw (a
          // direct click with no hover behind it), so the midpoints
          // were never created and a corner placed on the axis has
          // a value but no timestamp. Give it the next bar's
          // timestamp (one interval past the last bar) so the corner
          // is valid and the normaliser below can run; the common
          // case (pointer moved, 6 points) uses the exact
          // midpoint-derived timestamp above. The two corners get
          // distinct timestamps so the box keeps a non-zero width.
          if (pts.length === 2) {
            const list = e.chart.getDataList?.() ?? [];
            const last = list.length ? list[list.length - 1] : null;
            const barMs = INTERVAL_MS[deps.getInterval()] ?? 0;
            if (
              last &&
              typeof last.timestamp === 'number' &&
              barMs > 0
            ) {
              const nextTs = last.timestamp + barMs;
              if (
                pts[0]?.timestamp === undefined &&
                pts[0]?.value !== undefined
              ) {
                pts[0].timestamp = nextTs;
              }
              if (
                pts[1]?.timestamp === undefined &&
                pts[1]?.value !== undefined
              ) {
                pts[1].timestamp =
                  pts[0]?.timestamp === nextTs ? nextTs + barMs : nextTs;
              }
            }
          }
          if (
            pts.length >= 2 &&
            pts[0].value !== undefined &&
            pts[1].value !== undefined &&
            pts[0].timestamp !== undefined &&
            pts[1].timestamp !== undefined
          ) {
            const next = normalizeRectanglePoints(
              pts.slice(0, 2) as Array<{ timestamp: number; value: number }>,
            );
            e.chart.overrideOverlay({
              id: e.overlay.id,
              points: next,
            });
          }
        }
        // Horizontal ray: single-click placement (totalStep 2, the
        // custom template). The draw ends with one point — the
        // anchor at the clicked price — and the direction point is
        // appended here, one hundred bars to the right at the same
        // price, so the ray extends right from the click point (TV).
        // One hundred bars, not one or ten: the library's click
        // selection only covers the p0->p1 segment, so a short
        // direction point makes most of the visible ray
        // unclickable (verified 2026-12-01: clicks at anchor+120px
        // and beyond did not select, anchor+105 did). One hundred
        // bars puts the direction point off-screen at a normal zoom
        // — the visible ray is clickable along its length and only
        // the anchor dot shows (TV-like). Ten bars was tried first:
        // it also left the two default point dots ~10px apart, so
        // pressing the anchor grabbed the direction point instead.
        // The figure callback already draws the ray to the right
        // edge from the anchor alone, so the append only fixes the
        // saved shape (two points, like the old two-click draw) and
        // the dialog's coordinate rows.
        if (e.overlay.name === 'horizontalRayLine') {
          const pts = e.overlay.points;
          if (
            pts.length === 1 &&
            pts[0].value !== undefined &&
            pts[0].timestamp !== undefined
          ) {
            const barMs = INTERVAL_MS[deps.getInterval()] ?? 0;
            e.chart.overrideOverlay({
              id: e.overlay.id,
              points: [
                { timestamp: pts[0].timestamp, value: pts[0].value },
                {
                  timestamp: pts[0].timestamp + (barMs > 0 ? barMs * 100 : 100),
                  value: pts[0].value,
                },
              ],
            });
          }
        }
        // G-11: the draw succeeded, so the arm's pre-draw history
        // push stays (a later cancel must not pop it back).
        deps.history.confirmArmPush();
        persistDrawings(deps.getSymbol(), deps.getInterval());
        // Stage C: a drawing finished while a global flag is on
        // takes the effective value (hidden / locked); the shadow
        // keeps its per-overlay originals.
        applyGlobalState();
        refreshObjectList();
        drawingIdRef.current = null;
        // A freshly placed standalone text annotation has no text yet:
        // open the dialog on the 文字 tab so the user can type it.
        // (Companion annotations are never drawn interactively.)
        if (
          e.overlay.name === TEXT_ANNOTATION_NAME &&
          !e.overlay.id.endsWith(':text')
        ) {
          pendingTextIdRef.current = e.overlay.id;
          openDialogFor(e.overlay.id, 'text', { fromDrawEnd: true });
          deps.onToolDone();
          return;
        }
        const activeTool = deps.getActiveTool();
        if (deps.getContinuousDraw() && activeTool) {
          armOverlay(activeTool);
        } else {
          // Select the fresh drawing right away: on a phone a tap
          // almost never lands on a thin line (the chart's own hit
          // tolerance is ~±2px), so without this the user draws and
          // then cannot edit what they just drew. The floating edit
          // bar appears immediately, no second tap needed. The
          // measure overlay is transient (dismissed on the next
          // canvas click) and is never selectable, so it stays out.
          if (
            e.overlay.name !== MEASURE_NAME &&
            e.overlay.points.some(
              (p) => p.timestamp !== undefined && p.value !== undefined,
            )
          ) {
            // The only sanctioned Drawing -> Selected transition
            // (Phase 0 §7.1): draw end -> refreshSelected.
            refreshSelected(e.overlay.id, { fromDrawEnd: true });
            // Stage C: a fresh draw is a single selection.
            deps.multiSelect?.replace([e.overlay.id]);
            // The tap that ended this draw also fires a compatibility
            // click; the bar renders under the finger before it lands,
            // so swallow bar clicks briefly (see
            // barIgnoreClicksUntilRef / BAR_COMPAT_CLICK_SUPPRESS_MS).
            deps.barIgnoreClicksUntilRef.current =
              Date.now() + BAR_COMPAT_CLICK_SUPPRESS_MS;
          } else {
            // Transient measure (or a draw with no usable points): no
            // new selection; mode returns to whatever the selection
            // says — a selection predating the draw survives it.
            if (e.overlay.name === MEASURE_NAME) {
              // The click completing this draw is also a container
              // click: mark it so handleContainerClick (which runs
              // when that click event arrives, after pointerup)
              // does not dismiss the measure it just created. The
              // next pointerdown on the container clears the mark
              // (see onContainerPointerDown).
              deps.measureJustDrawnRef.current = true;
            }
            deps.mode.transitionMode(
              selectedRef.current ? 'Selected' : 'Idle',
              'draw-end:transient',
              { fromDrawEnd: true },
            );
          }
          deps.onToolDone();
        }
      },
      onRemoved: (e) => {
        // P5: a delete-while-hovered leaves no live overlay to
        // restore — drop the saved line width so it never applies
        // to a later overlay that reuses the id.
        hoveredOverlayLineSizeRef.current.delete(e.overlay.id);
        // P4: a drag interrupted by removal (e.g. Delete mid-drag)
        // must not leave a stale saved mode behind.
        dragMagnetSavedRef.current.delete(e.overlay.id);
        // Item 4: same for the raw press point of an interrupted drag.
        dragPressRawRef.current.delete(e.overlay.id);
        // Body-drag magnet: same for the press-time flag.
        dragBodyMagnetRef.current.delete(e.overlay.id);
        // Position v2: same for the drag session of an interrupted drag.
        if (positionDragRef.current?.id === e.overlay.id) {
          positionDragRef.current = null;
        }
        // Stage A: same for a Ctrl+drag clone of an interrupted drag.
        cloneDragRef.current = null;
        // Stage E: same for the axis lock of an interrupted drag.
        if (axisLockRef.current?.id === e.overlay.id) {
          axisLockRef.current = null;
        }
        if (deps.restoringRef.current || deps.suppressSaveRef.current) return;
        // A discarded in-progress draw (Esc / disarm / tool switch)
        // was never in the save — but klinecharts fires onRemoved
        // BEFORE it splices the overlay out of the store
        // (StoreImp.removeOverlay, 10.1.1 bundle), so a persist here
        // would still see the draft and write it back as a 1-point
        // phantom that restores on reload. Skip the persist for the
        // in-progress draw; every other removal still persists.
        if (drawingIdRef.current === e.overlay.id) return;
        persistDrawings(deps.getSymbol(), deps.getInterval());
      },
      onPressedMoveStart: (e) => {
        if (deps.restoringRef.current) return;
        // Continuous X safety net (2026-12-13): every completed
        // overlay is flipped at draw end / restore / clone, but
        // an overlay created by any missed path would still drag
        // bar-quantized. Flip here and re-anchor the library's
        // press point (captured bar-snapped before this callback)
        // to the continuous press point, so the first move does
        // not jump by the sub-bar press offset. Skipped for the
        // in-progress draw (its press places the next point).
        if (
          drawingIdRef.current !== e.overlay.id &&
          e.overlay.drawingMode !== 'continuous' &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          markOverlayContinuous(e.overlay);
          const contPoint = continuousPointAt(e.chart, e.x, e.y);
          if (contPoint !== null) {
            const imp = e.overlay as unknown as {
              startPressedMove?: (p: {
                timestamp?: number;
                dataIndex?: number;
                value?: number;
              }) => void;
            };
            imp.startPressedMove?.(contPoint);
          }
        }
        if (saved.name === MEASURE_NAME) return;
        // P1(a) (2026-12-10, mobile drag-jump fix): a press on an
        // existing overlay while a tool is armed (mode Drawing)
        // disarms the tool FIRST, then drags the overlay — the
        // desktop-like resolution Ryan chose. Without this the
        // Drawing -> Moving/Resizing transition is refused, the
        // controller returns early with no snapshot / gate / P4 /
        // P3, and the library still moves the overlay physically
        // (untracked rigid translate, whose delta is corrupted by
        // any axis shift mid-drag). Cancel any in-progress draw
        // (discards its unfinished overlay), disarm the tool, and
        // bridge Drawing -> Selected via fromDrawEnd; the normal
        // Selected -> Moving/Resizing transition below then runs.
        // Skipped when the pressed overlay IS the in-progress draw
        // (its press is a tap to place the next point, not a drag).
        if (
          deps.mode.modeRef.current === 'Drawing' &&
          drawingIdRef.current !== e.overlay.id
        ) {
          cancelDrawing();
          deps.onToolDone();
          deps.mode.transitionMode('Selected', 'press:disarm-then-drag', {
            fromDrawEnd: true,
          });
        }
        // Mode first (P10, audit S10): a press on an overlay starts
        // a drag. The library fires onSelected only on the click
        // AFTER the drag (its setClickOverlayInfo runs in the click
        // handler), so press-start is the mode-level select (Idle ->
        // Selected via transitionMode's implicit-select allowance),
        // then Selected -> Moving, or Resizing when the press
        // grabbed a control point: default point figures carry key
        // 'overlay_figure_point_*' (klinecharts 10.1.1 bundle,
        // OverlayView point-figure creation), and position
        // overlays' custom points carry the same key (their
        // transparent hit circles, chart-theme Step 2) — either
        // way the key is what marks a point press here.
        // The transitions run BEFORE the snapshot / magnet switch /
        // drag mark below, and a refused Moving/Resizing transition
        // returns early: the mode machine refuses the drag when
        // another mode owns the interaction (a draw in progress, a
        // dialog/menu), and nothing here may proceed as if the drag
        // were mode-tracked. The library still moves the overlay
        // physically; move end handles the untracked case (no
        // snapshot -> no history push, no saved mode -> no restore,
        // and its Selected transition is refused too, so the mode
        // stays with whoever owns it). The Idle -> Selected step
        // itself cannot be refused (no guard rejects it); the
        // refusal that matters is the second one.
        // Rectangle first-press classification: recompute the 8
        // control-point positions from the live points and treat
        // a press within the hit-circle radius as a point press,
        // so the first press already resizes. The hit circles
        // (chart-theme buildPointFigures, r=13) only exist in
        // the hit-test children after a draw with showPoints=true
        // (hover / selection on desktop), so a first press on a
        // control point with no prior hover/selection lands on
        // the body figure and the key alone would read it as a
        // body drag. Nearest point wins (a narrow box's circles
        // overlap; on an exact tie the later index wins, matching
        // the circles' reverse-order hit test).
        let rectPointIndexFromPixels: number | null = null;
        if (
          saved.name === 'rectangle' &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          let bestDist = RECT_CONTROL_POINT_HIT_RADIUS;
          for (let i = 0; i < 8; i += 1) {
            const p = rectangleControlPoint(
              e.overlay.points as Array<{ timestamp: number; value: number }>,
              i,
            );
            if (p?.timestamp === undefined || p?.value === undefined) {
              continue;
            }
            const c = continuousPointsToPixels(e.chart, [
              { timestamp: p.timestamp, value: p.value },
            ])[0];
            if (typeof c?.x !== 'number' || typeof c?.y !== 'number') {
              continue;
            }
            const dist = Math.hypot(c.x - e.x, c.y - e.y);
            if (dist <= bestDist) {
              bestDist = dist;
              rectPointIndexFromPixels = i;
            }
          }
        }
        // Position first-press classification (Phase B §4.3): the
        // same latent issue as the rectangle's — the r=13 hit
        // circles only exist after a draw with showPoints=true
        // (hover / selection on desktop), so a first press on a
        // control point with no prior hover/selection lands on
        // the body figure and the key alone would read it as a
        // body drag. Recompute the 4 control-point positions from
        // the live points (positionControlPoint) and treat a press
        // within the hit-circle radius as a point press; nearest
        // wins, ties go to the later index (matching the circles'
        // reverse-order hit test). If no control point is hit,
        // classify a press within 6px of the entry / TP / SL line
        // segment as a line press ('entry' / 'target' / 'stop');
        // control points win over lines. Anything else is a body
        // press.
        const POSITION_CONTROL_POINT_HIT_RADIUS = 13;
        const POSITION_LINE_HIT_RADIUS = 6;
        let positionPointIndexFromPixels: number | null = null;
        let positionLineControlFromPixels: PositionControlId | null =
          null;
        if (
          isPositionTool(saved.name) &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          const storedPts = e.overlay.points.slice(
            0,
            3,
          ) as PositionPoint[];
          if (
            storedPts.length >= 3 &&
            storedPts.every(
              (p) =>
                typeof p.timestamp === 'number' &&
                typeof p.value === 'number',
            )
          ) {
            let bestDist = POSITION_CONTROL_POINT_HIT_RADIUS;
            for (let i = 0; i < 4; i += 1) {
              const p = positionControlPoint(storedPts, i);
              if (!p) continue;
              const c = continuousPointsToPixels(e.chart, [
                { timestamp: p.timestamp, value: p.value },
              ])[0];
              if (typeof c?.x !== 'number' || typeof c?.y !== 'number') {
                continue;
              }
              const dist = Math.hypot(c.x - e.x, c.y - e.y);
              if (dist <= bestDist) {
                bestDist = dist;
                positionPointIndexFromPixels = i;
              }
            }
            if (positionPointIndexFromPixels === null) {
              // Line segments in pane pixels: entry (x0..x1,
              // entryY), target / stop (x0..x1, tpY / stopY).
              const pxArr = continuousPointsToPixels(
                e.chart,
                storedPts.map((p) => ({
                  timestamp: p.timestamp,
                  value: p.value,
                })),
              );
              if (
                pxArr.length >= 3 &&
                pxArr.every(
                  (c) =>
                    typeof c?.x === 'number' && typeof c?.y === 'number',
                )
              ) {
                const x0 = (pxArr[0] as { x: number }).x;
                const x1 = Math.max(
                  (pxArr[1] as { x: number }).x,
                  (pxArr[2] as { x: number }).x,
                );
                const segDist = (y: number): number => {
                  const cx = Math.min(
                    Math.max(e.x as number, x0),
                    x1,
                  );
                  return Math.hypot(
                    (e.x as number) - cx,
                    (e.y as number) - y,
                  );
                };
                const candidates: Array<{
                  id: PositionControlId;
                  d: number;
                }> = [
                  { id: 'entry', d: segDist((pxArr[0] as { y: number }).y) },
                  {
                    id: 'target',
                    d: segDist((pxArr[1] as { y: number }).y),
                  },
                  { id: 'stop', d: segDist((pxArr[2] as { y: number }).y) },
                ];
                let best: { id: PositionControlId; d: number } | null =
                  null;
                for (const cand of candidates) {
                  if (
                    cand.d <= POSITION_LINE_HIT_RADIUS &&
                    (best === null || cand.d < best.d)
                  ) {
                    best = cand;
                  }
                }
                positionLineControlFromPixels = best?.id ?? null;
              }
            }
          }
        }
        const isControlPoint =
          (typeof e.figure?.key === 'string' &&
            e.figure.key.startsWith('overlay_figure_point_')) ||
          rectPointIndexFromPixels !== null ||
          positionPointIndexFromPixels !== null ||
          positionLineControlFromPixels !== null;
        if (deps.mode.modeRef.current === 'Idle') {
          deps.mode.transitionMode('Selected', 'press:implicit-select');
        }
        const modeOk = deps.mode.transitionMode(
          isControlPoint ? 'Resizing' : 'Moving',
          isControlPoint ? 'press:resize-start' : 'press:move-start',
        );
        if (!modeOk) return;
        // Smooth glide (2026-12-13): a new drag supersedes any
        // glide loop a previous drag left running (it is also
        // stopped at move end / cancel; this is the belt to
        // those braces).
        stopMagnetGlide();
        // Drag priority (2026-12-02), stage 1: a press-drag on an
        // overlay that is NOT in the current selection must not
        // drag the previously selected overlays along with it. The
        // selection is only collapsed to the pressed overlay on
        // CLICK — and a drag never produces that click — so a stale
        // selection survived the whole drag and both follower sites
        // (the live block in onPressedMoving and the re-apply in
        // onPressedMoveEnd, which moves followers by the pressed
        // overlay's point-0 delta — non-zero for body drags and
        // for control-point / line drags that move point 0) moved
        // the old selection by the same delta: two close drawings
        // dragged together. Collapse here, before any move: the
        // pressed overlay becomes the single selection for the
        // drag. When it IS already selected (single or multi) the
        // selection stands, so the intended multi-drag is
        // preserved. Only after modeOk: a refused drag changes no
        // selection. refreshSelected does not move the mode out of
        // Moving / Resizing (it only transitions from Idle /
        // Selected), and the Ctrl+drag clone hand-off below still
        // replaces the selection with the clone.
        //
        // Stage 1 runs only for a plain press: a modifier press
        // (Ctrl/Cmd = clone-drag or toggle-click, Shift =
        // axis-lock or toggle-click) may still be a multi-select
        // toggle click, which the click handler resolves on
        // release — collapsing now would corrupt the toggle (the
        // pressed overlay would look already-selected and be
        // removed instead of added). A modifier press collapses
        // in stage 2 (onPressedMoving, once the pointer has moved
        // past the click threshold and the gesture is a drag).
        // The press point is recorded for stage 2 either way.
        if (
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          dragPriorityPressRef.current = {
            id: e.overlay.id,
            x: e.x,
            y: e.y,
          };
        }
        if (
          !deps.isModifierHeld() &&
          !(deps.isShiftHeld?.() ?? false) &&
          selectedRef.current?.id !== e.overlay.id &&
          !(deps.multiSelect?.has(e.overlay.id) ?? false)
        ) {
          refreshSelected(e.overlay.id);
          deps.multiSelect?.replace([e.overlay.id]);
        }
        // Magnet (single magnet, 2026-12-10): the drag gate reads
        // the CURRENT global setting (on/off), not the overlay's
        // creation-time mode (e.overlay.mode). Read before P4 below
        // switches the overlay to 'normal'; the global setting is
        // unaffected by that override. A mid-drag setting switch
        // does not affect the drag in progress (press-time capture).
        // Drags do not handle Ctrl (drawing inverts via
        // currentOverlayMode, drags ignore it).
        const magnetOn = deps.getMagnetMode() === 'on';
        // P4: drag with magnet off — save the overlay's live mode
        // and switch to 'normal' for the drag (see ref comment).
        // The library reads the mode per move event, so the switch
        // takes effect from the first move after this callback.
        // Locked overlays never reach here (the library returns
        // false on a locked press before calling this callback).
        // Position v2: skipped — the controller recomputes every
        // frame from the raw cursor (computePoints), so the
        // library's magnet-snapped move is discarded anyway.
        if (!isPositionTool(saved.name)) {
          const liveMode = e.overlay.mode;
          if (liveMode !== 'normal') {
            dragMagnetSavedRef.current.set(e.overlay.id, liveMode);
            e.chart.overrideOverlay({ id: e.overlay.id, mode: 'normal' });
          }
        }
        // P3 (2026-12-02): drag-time magnet, press side. The
        // library already snapped the drag anchor (startPressedMove)
        // with the live mode BEFORE this callback ran; for a
        // control-point drag that anchor offset would shift the
        // dragged point (the R4 18px drift) and the move-end
        // compensation would then undo any snap. Re-anchor to the
        // raw press point (guarded internal, same pattern as the
        // forceComplete access in this file) so the anchor is
        // exact, and start the drag gate — the mode is flipped per
        // move in onPressedMoving (single 24px gate, no hysteresis).
        // Body drags record their press-time magnet flag below
        // (dragBodyMagnetRef, 2026-12-12); position tools own
        // their snap via the drag session below.
        if (
          isControlPoint &&
          !isPositionTool(saved.name) &&
          magnetOn &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          // Continuous press point (2026-12-13): the anchor's
          // timestamp/dataIndex must be sub-bar like the moves
          // that follow, or the dragged point carries the press
          // quantization as a constant X offset.
          const rawPoint = continuousPointAt(e.chart, e.x, e.y);
          if (rawPoint !== null) {
            const imp = e.overlay as unknown as {
              startPressedMove?: (p: {
                timestamp?: number;
                dataIndex?: number;
                value?: number;
              }) => void;
            };
            imp.startPressedMove?.(rawPoint);
            dragMagnetGateRef.current = createDragMagnetGate(
              e.overlay.id,
              e.x,
              e.y,
            );
            seedMagnetGlide(
              dragMagnetGateRef.current.sticky,
              e.chart,
              e.x,
              e.y,
            );
          }
        }
        // Item 4: record the raw press point for a whole-overlay
        // drag and for a rectangle / rayLine control-point drag.
        // Anchor drags set the point straight to the raw move point
        // and are already exact; non-rectangle, non-rayLine
        // control-point drags use the library's default points
        // (eventPressedPointMove is absolute, so they are exact
        // too). Rectangle / rayLine control-point drags are NOT
        // exact: the custom points (Step 2 / the rayLine p0
        // handle) route through eventPressedOtherMove, which moves
        // every point by (current pointer - magnet-snapped press
        // anchor), so the dragged point lands off by the press snap
        // offset — the move-end compensation below removes it. A
        // rectangle's figure callback owns the translation, but the
        // snap offset is a library-level error the callback cannot
        // see (it has no pointer), so it is corrected here, not
        // there. e.x/e.y are pane coordinates, the same system
        // convertFromPixel expects. Only after modeOk above: a
        // refused drag gets no record, matching "no snapshot -> no
        // history push".
        // Position drags use their own session (positionDragRef)
        // instead and never record here.
        if (
          (!isControlPoint ||
            saved.name === 'rectangle' ||
            saved.name === 'rayLine') &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          dragPressRawRef.current.set(e.overlay.id, { x: e.x, y: e.y });
        }
        // Body-drag magnet (2026-12-12): record the press-time
        // magnet flag for a whole-overlay drag of a non-position
        // tool (position reads its session flag; measure never
        // enters Moving). The live P0 overwrite and the release
        // compensation add bodyDragSnapShift when this is on.
        if (
          !isControlPoint &&
          !isPositionTool(saved.name) &&
          saved.name !== MEASURE_NAME
        ) {
          const bodySticky = createStickyMagnet();
          if (typeof e.x === 'number' && typeof e.y === 'number') {
            seedMagnetGlide(bodySticky, e.chart, e.x, e.y);
          }
          dragBodyMagnetRef.current.set(e.overlay.id, {
            on: magnetOn,
            sticky: bodySticky,
          });
        }
        // Position v2: begin the drag session (rules 1-2) — snapshot
        // the points, resolve the control point from the pressed
        // figure's key ('overlay_figure_point_N'), record the raw
        // press cursor and the snap config. A first press on a
        // point / line (no hover/selection yet) has the body
        // figure's key, so fall back to the press-time pixel
        // classification above; the key stays authoritative when
        // present (it comes from the library's hit test of the
        // current draw). The session is consumed by onPressedMoving
        // (computePoints per frame) and onPressedMoveEnd (commit /
        // cancel). A malformed overlay (< 3 points, or a missing
        // coordinate) gets no session: the library's move stands
        // and move end clamps it back via positionPointsForCreate.
        // The drag mark (guide lines) is set with the session and
        // cleared at move end / cancel.
        if (isPositionTool(saved.name)) {
          const key = e.figure?.key;
          let controlId: PositionControlId = 'body';
          if (
            typeof key === 'string' &&
            key.startsWith('overlay_figure_point_')
          ) {
            const n = Number(key.slice('overlay_figure_point_'.length));
            if (Number.isInteger(n)) {
              controlId = positionControlIdFromPointIndex(n) ?? 'body';
            }
          }
          if (controlId === 'body') {
            if (positionPointIndexFromPixels !== null) {
              controlId =
                positionControlIdFromPointIndex(
                  positionPointIndexFromPixels,
                ) ?? 'body';
            } else if (positionLineControlFromPixels !== null) {
              controlId = positionLineControlFromPixels;
            }
          }
          const startPoints = e.overlay.points.slice(0, 3);
          const pressCursor =
            typeof e.x === 'number' && typeof e.y === 'number'
              ? pixelToPositionCursor(e.chart, e.x, e.y)
              : null;
          if (
            startPoints.length >= 3 &&
            startPoints.every(
              (p) =>
                typeof p.timestamp === 'number' &&
                typeof p.value === 'number',
            ) &&
            pressCursor
          ) {
            const positionSticky = createStickyMagnet();
            // Smooth glide seed (2026-12-13): rendered value
            // starts at the press cursor, glides into the snap.
            positionSticky.display = pressCursor.value;
            positionSticky.raw = pressCursor.value;
            positionSticky.lastStepAt = performance.now();
            positionDragRef.current = {
              id: e.overlay.id,
              controlId,
              startPoints: startPoints as PositionPoint[],
              pressCursor,
              snap: getPositionSnapConfig(),
              draftPoints: null,
              cancelled: false,
              magnetOn: deps.getMagnetMode() === 'on',
              sticky: positionSticky,
            };
            markPositionDragStart(e.overlay.id, controlId);
          }
        }
        // Rectangle: same mark, so the figure callback can tell a
        // point drag (midpoint translate / restore) apart from a
        // dialog edit / restore / preset write, which change the
        // same points but must never translate. The point index
        // comes from the pressed figure's key, same as position.
        // The live points are passed too: the mark snapshots them
        // for the figure callback's per-frame recompute
        // (computeRectanglePoints) and for Esc / blur restore.
        if (saved.name === 'rectangle') {
          const key = e.figure?.key;
          let pointIndex: number | null = null;
          if (
            typeof key === 'string' &&
            key.startsWith('overlay_figure_point_')
          ) {
            const n = Number(key.slice('overlay_figure_point_'.length));
            pointIndex = Number.isInteger(n) ? n : null;
          }
          // First press on a point (no hover/selection yet): the
          // key is the body figure's, so fall back to the
          // press-time pixel classification above. The key stays
          // authoritative when present — it comes from the
          // library's hit test of the current draw.
          if (pointIndex === null) {
            pointIndex = rectPointIndexFromPixels;
          }
          markRectangleDragStart(e.overlay.id, pointIndex, e.overlay.points);
        }
        // rayLine: same mark (its single p0 handle is a custom
        // point figure, so the figure callback needs it to tell a
        // handle drag apart from a body drag / dialog edit).
        if (saved.name === 'rayLine') {
          const key = e.figure?.key;
          let pointIndex: number | null = null;
          if (
            typeof key === 'string' &&
            key.startsWith('overlay_figure_point_')
          ) {
            const n = Number(key.slice('overlay_figure_point_'.length));
            pointIndex = Number.isInteger(n) ? n : null;
          }
          markRayLineDragStart(e.overlay.id, pointIndex);
        }
        // Horizontal ray: mark every press (point AND body), so
        // the Esc/blur cancel path can tell a body drag apart
        // from no drag at all. The point index is the parsed
        // figure key for a control-point press, null for a body
        // press. Marking a body press cannot affect the drag
        // hook: the ray has no default point figures, so its
        // performEventPressedMove never runs for a drag (both
        // anchor and body presses route through the library's
        // eventPressedOtherMove); the mark only ever enables the
        // Esc/blur cancel restore. A first press on the anchor
        // dot without prior hover lands on the line figure, so
        // it is a body drag too (the offset is preserved either
        // way, no flip possible).
        if (saved.name === 'horizontalRayLine') {
          const key = e.figure?.key;
          let pointIndex: number | null = null;
          if (
            isControlPoint &&
            typeof key === 'string' &&
            key.startsWith('overlay_figure_point_')
          ) {
            const n = Number(key.slice('overlay_figure_point_'.length));
            pointIndex = Number.isInteger(n) ? n : null;
          }
          markRayDragStart(e.overlay.id, pointIndex, e.overlay.points);
        }
        // Record the pre-move snapshot; history is pushed at move end
        // only if the overlay actually moved. A plain click on a
        // drawing starts a press but moves nothing — pushing there
        // would silently consume one undo step.
        deps.history.setMoveStartSnapshot(
          readMergedList(deps.getSymbol(), deps.getInterval()),
        );
        // Stage A: Ctrl/Cmd+drag clones the pressed overlay (TV).
        // Whole drags only (not control-point drags, not measure,
        // not ':text' companions): the clone is created at the press
        // position WITHOUT a history push — the drag moves the
        // original, and onPressedMoveEnd hands the final points to
        // the clone and restores the original (one history step,
        // forced there). The snapshot above is the pre-clone state,
        // so undo removes the clone and restores the original.
        if (
          deps.isModifierHeld() &&
          !isControlPoint &&
          saved.name !== MEASURE_NAME &&
          !e.overlay.id.endsWith(':text')
        ) {
          const live = e.chart.getOverlays({ id: e.overlay.id })[0];
          const liveSaved = live ? toSavedOverlay(live, lineParsers) : null;
          if (liveSaved) {
            const maxZ = e.chart
              .getOverlays()
              .reduce((m, ov) => Math.max(m, ov.zLevel ?? 0), 0);
            const clone: SavedOverlay = {
              ...liveSaved,
              id: newOverlayId(),
              lock: false,
              zLevel: maxZ + 1,
            };
            const cloneId = e.chart.createOverlay(overlayCreate(clone));
            if (typeof cloneId === 'string') {
              markOverlayContinuousById(e.chart, cloneId);
              syncTextAnnotation(cloneId);
              cloneDragRef.current = {
                cloneId,
                originalId: e.overlay.id,
              };
            }
          }
        }
      },
      onPressedMoving: (e) => {
        // Stage E (items 5 + 7): live whole-drag handling. The
        // library updates the pressed overlay's points BEFORE calling
        // this (pressedMouseMoveEvent in klinecharts 10.1.1), so
        // e.overlay.points are the fresh live points; an override
        // here renders this frame, and the next move event
        // recomputes from the press-start snapshot and is corrected
        // again — the same one-frame-lag pattern as the draw-preview
        // constrain. Anchor drags (mode Resizing) keep the existing
        // move-end 45° behaviour and never enter here; a refused
        // press-start (no snapshot) or a restore is a no-op.
        if (deps.restoringRef.current) return;
        // Drag priority (2026-12-02), stage 2: the deferred
        // collapse for a modifier press (stage 1 skipped it — the
        // press may still be a multi-select toggle click). Once the
        // pointer has moved past the library's click-cancel
        // threshold (5px Manhattan) the gesture is a drag, not a
        // click, so collapse the selection to the pressed overlay
        // now, BEFORE the position block and the follower block
        // below run — point drags return early from here but their
        // followers still move at move end via the re-apply, so
        // the collapse must precede this whole handler. A slow
        // modifier drag may move the stale followers by up to ~4px
        // live before this fires; a fast one moves them not at
        // all. The ref is cleared whether or not the pressed
        // overlay needed collapsing (a plain press already
        // collapsed in stage 1).
        const priorityPress = dragPriorityPressRef.current;
        if (
          priorityPress !== null &&
          priorityPress.id === e.overlay.id &&
          typeof e.x === 'number' &&
          typeof e.y === 'number' &&
          Math.abs(e.x - priorityPress.x) +
            Math.abs(e.y - priorityPress.y) >=
            5
        ) {
          dragPriorityPressRef.current = null;
          if (
            selectedRef.current?.id !== e.overlay.id &&
            !(deps.multiSelect?.has(e.overlay.id) ?? false)
          ) {
            refreshSelected(e.overlay.id);
            deps.multiSelect?.replace([e.overlay.id]);
          }
        }
        // P3 (2026-12-02): drag-time magnet gate (non-position
        // control-point drags). The library already moved the
        // points for this event with the mode the previous step
        // set, so stepDragMagnet first records whether THOSE
        // points were snapped, then evaluates the gate from the
        // current raw cursor and returns the mode for the NEXT
        // move (one frame of lag, same as the P2 draw gate).
        // Body drags (Moving) never enter here — they snap via
        // the body snap shift in the P0 overwrite below
        // (2026-12-12). Position tools are gated separately
        // below, via the drag session.
        const dragGate = dragMagnetGateRef.current;
        if (
          dragGate !== null &&
          dragGate.id === e.overlay.id &&
          deps.mode.modeRef.current === 'Resizing' &&
          !isPositionTool(saved.name) &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          const nextMode = stepDragMagnet(dragGate, e.chart, e.x, e.y);
          if (nextMode !== null) {
            // Direct write: library reads o.mode per move;
            // overrideOverlay deep-clones per flip (drag-lag).
            e.overlay.mode = nextMode;
          }
        }
        // Position v2: control-point drags (mode Resizing) and body
        // drags (mode Moving) share one path — the library's move is
        // discarded and computePoints rebuilds the points from the
        // mousedown snapshot + the raw cursor every frame (rules
        // 1-4). A cancelled drag (Esc/blur) pins the points back to
        // the snapshot and ignores further moves. Point drags return
        // after the override (no live followers — move end
        // re-applies them from the point-0 delta, which is zero for
        // a target/stop drag); body drags fall through to the shared
        // follower block with the draft as the live points. A
        // position without a session (malformed overlay) falls
        // through to the generic path below.
        let positionBodyDraft: PositionPoint[] | null = null;
        if (isPositionTool(saved.name)) {
          const session = positionDragRef.current;
          if (
            session &&
            session.id === e.overlay.id &&
            typeof e.x === 'number' &&
            typeof e.y === 'number'
          ) {
            if (session.cancelled) {
              setLiveOverlayPoints(e.overlay, session.startPoints);
              return;
            }
            const cursor = pixelToPositionCursor(e.chart, e.x, e.y);
            if (!cursor) return;
            // Smooth glide (2026-12-13): the session draft is
            // the EXACT geometry mouseup commits; the rendered
            // points glide toward it. Control drags glide the
            // cursor value through computePoints; body drags
            // glide the snap shift. Magnet off: rendered ==
            // exact == raw, unchanged.
            let exactDraft: PositionPoint[];
            let renderedDraft: PositionPoint[];
            if (session.controlId !== 'body' && session.magnetOn) {
              // Single magnet (2026-12-10): drag-time snap for
              // position control-point drags (entry / target /
              // stop lines). The library's move is discarded and
              // computePoints rebuilds from this cursor, so snap
              // the cursor value to the nearest OHLC across the
              // visible pool within 24px.
              const snapped = snapDragMagnetCursor(
                e.chart,
                cursor,
                e.y,
                session.sticky,
              );
              exactDraft = computePoints(
                session.startPoints,
                session.controlId,
                { ...cursor, value: snapped.exactValue },
                session.snap,
                session.pressCursor,
              );
              renderedDraft =
                snapped.value === snapped.exactValue
                  ? exactDraft
                  : computePoints(
                      session.startPoints,
                      session.controlId,
                      { ...cursor, value: snapped.value },
                      session.snap,
                      session.pressCursor,
                    );
              if (magnetGlideSettled(session.sticky)) {
                stopMagnetGlide();
              } else {
                const chart = e.chart;
                const overlayId = e.overlay.id;
                const tickCursor = { ...cursor };
                startMagnetGlide(() => {
                  if (
                    positionDragRef.current !== session ||
                    session.cancelled
                  ) {
                    return false;
                  }
                  const display = stepMagnetGlide(session.sticky);
                  const liveOverlay = chart.getOverlays({
                    id: overlayId,
                  })[0];
                  if (display === null || !liveOverlay) return false;
                  setLiveOverlayPoints(
                    liveOverlay,
                    computePoints(
                      session.startPoints,
                      session.controlId,
                      { ...tickCursor, value: display },
                      session.snap,
                      session.pressCursor,
                    ),
                  );
                  syncTextAnnotation(overlayId);
                  return !magnetGlideSettled(session.sticky);
                });
              }
            } else {
              const baseDraft = computePoints(
                session.startPoints,
                session.controlId,
                cursor,
                session.snap,
                session.pressCursor,
              );
              exactDraft = baseDraft;
              renderedDraft = baseDraft;
              // Body-drag magnet (2026-12-12): a whole-box drag
              // shifts rigidly by the body snap shift, so the
              // grabbed point sticks to its nearest OHLC within
              // 24px like every other drag. The exact shift goes
              // into the committed draft; the rendered shift
              // glides toward it (2026-12-13).
              if (session.controlId === 'body' && session.magnetOn) {
                const { shift, exactShift } = bodyDragSnapShift(
                  e.chart,
                  e.x,
                  e.y,
                  session.sticky,
                  cursor,
                );
                if (exactShift !== 0) {
                  exactDraft = baseDraft.map((p) => ({
                    ...p,
                    value: p.value + exactShift,
                  }));
                }
                renderedDraft =
                  shift === exactShift
                    ? exactDraft
                    : baseDraft.map((p) => ({
                        ...p,
                        value: p.value + shift,
                      }));
                if (magnetGlideSettled(session.sticky)) {
                  stopMagnetGlide();
                } else {
                  const chart = e.chart;
                  const overlayId = e.overlay.id;
                  const rawCursorValue = cursor.value;
                  startMagnetGlide(() => {
                    if (
                      positionDragRef.current !== session ||
                      session.cancelled
                    ) {
                      return false;
                    }
                    const display = stepMagnetGlide(session.sticky);
                    const liveOverlay = chart.getOverlays({
                      id: overlayId,
                    })[0];
                    if (display === null || !liveOverlay) return false;
                    const tickShift = display - rawCursorValue;
                    const tickPoints = baseDraft.map((p) => ({
                      ...p,
                      value: p.value + tickShift,
                    }));
                    setLiveOverlayPoints(liveOverlay, tickPoints);
                    const tickSnapshot =
                      deps.history.peekMoveStartSnapshot();
                    const tickBefore = tickSnapshot?.find(
                      (o) => o.id === overlayId,
                    );
                    if (tickSnapshot && tickBefore) {
                      applyDragFollowers(
                        chart,
                        overlayId,
                        tickSnapshot,
                        tickBefore.points,
                        tickPoints,
                      );
                    } else {
                      syncTextAnnotation(overlayId);
                    }
                    return !magnetGlideSettled(session.sticky);
                  });
                }
              }
            }
            session.draftPoints = exactDraft;
            setLiveOverlayPoints(e.overlay, renderedDraft);
            if (session.controlId !== 'body') {
              syncTextAnnotation(e.overlay.id);
              return;
            }
            positionBodyDraft = renderedDraft;
          }
        }
        // Ray anchor drags (mode Resizing) run the magnet snap
        // below and return after it — they never enter the
        // Shift lock / followers. (The live timestamp pin that
        // used to sit here was removed 2026-12-09 per Ryan:
        // the ray must move left/right in time, TV-like, so
        // the anchor's timestamp now follows the pointer and
        // only the value is magnet-snapped.)
        if (
          deps.mode.modeRef.current !== 'Moving' &&
          deps.mode.modeRef.current !== 'Resizing'
        )
          return;
        if (saved.name === MEASURE_NAME) return;
        const snapshot = deps.history.peekMoveStartSnapshot();
        if (!snapshot) return;
        const before = snapshot.find((o) => o.id === e.overlay.id);
        if (!before) return;
        let live = e.overlay.points as Array<{
          timestamp?: number;
          value?: number;
        }>;
        // Horizontal ray drags follow the pointer in time AND
        // value (TV-like). The library's eventPressedOtherMove
        // rigid-translates both points, and the ray has no
        // default point figures, so its performEventPressedMove
        // hook never runs for a drag. No timestamp pin any
        // more (removed 2026-12-09 per Ryan: the ray must move
        // left/right). The anchor drag's value is magnet-snapped
        // below; body drags snap via the P0 body shift further
        // down (2026-12-12). Runs before the
        // Shift axis lock below, so a horizontal Shift lock
        // (value pinned) moves the ray horizontally only and a
        // vertical one moves it vertically only; followers below
        // move by the same delta as the pressed overlay.
        if (saved.name === 'horizontalRayLine') {
          // Esc/blur cancelled this drag: hold the press snapshot
          // and skip the rest of the move (Shift lock, followers).
          // The library re-translates the points from its press
          // anchor on every mousemove, so the hold must re-assert
          // here each frame; the mouseup restores it explicitly
          // and skips the snap / compensation below.
          if (isRayDragCancelled(e.overlay.id)) {
            setLiveOverlayPoints(
              e.overlay,
              before.points.map((p) => ({ ...p })),
            );
            return;
          }
          // (No live timestamp pin any more — removed 2026-12-09
          // per Ryan: the ray must move left/right in time. The
          // library's rigid translate moves both points with the
          // pointer; the anchor magnet snap below only sets the
          // value.)
          // Anchor drag (Resizing) with magnet: snap the value to
          // the OHLC price nearest the raw cursor value, across
          // the visible pool. The value must be an OHLC price
          // near the raw cursor value — not the OHLC of one fixed
          // candle. The press candle alone saturates at its
          // high/low (drag up from the high and the value cannot
          // move, looking stuck); the cursor's candle alone can
          // sit far below/above the raw value when the cursor
          // moves many bars, so its nearest OHLC goes the wrong
          // way (drag up, value down). The nearest OHLC in price
          // is direction-correct by construction and always a
          // real OHLC. When the gate is not engaged, use the raw
          // cursor value. Body drags have no gate — they snap
          // via the P0 body shift below — so this only runs for
          // anchor drags. Both points share
          // the ray's single price.
          if (
            deps.mode.modeRef.current === 'Resizing' &&
            typeof e.x === 'number' &&
            typeof e.y === 'number'
          ) {
            const gate = dragMagnetGateRef.current;
            if (gate !== null && gate.id === e.overlay.id) {
              const raw = e.chart.convertFromPixel([{ x: e.x, y: e.y }]);
              const first = Array.isArray(raw) ? raw[0] : raw;
              if (
                typeof first?.value === 'number' &&
                typeof first?.timestamp === 'number'
              ) {
                // Smooth glide (2026-12-13): stickyMagnetValue
                // returns the rendered value chasing the exact
                // OHLC; the rAF tick finishes the settle between
                // moves, and move end writes the exact value
                // (the release snap this path used to skip
                // because the live value was already exact).
                const value =
                  stickyMagnetValue(e.chart, e.x, e.y, gate.sticky, first) ??
                  first.value;
                const snapped = live.map((p) => ({ ...p, value }));
                setLiveOverlayPoints(e.overlay, snapped);
                live = snapped;
                if (magnetGlideSettled(gate.sticky)) {
                  stopMagnetGlide();
                } else {
                  const chart = e.chart;
                  const overlayId = e.overlay.id;
                  const basePoints = snapped;
                  startMagnetGlide(() => {
                    if (isRayDragCancelled(overlayId)) return false;
                    const display = stepMagnetGlide(gate.sticky);
                    const liveOverlay = chart.getOverlays({
                      id: overlayId,
                    })[0];
                    if (display === null || !liveOverlay) return false;
                    setLiveOverlayPoints(
                      liveOverlay,
                      basePoints.map((p) => ({ ...p, value: display })),
                    );
                    syncTextAnnotation(overlayId);
                    return !magnetGlideSettled(gate.sticky);
                  });
                }
              }
            }
          }
        }
        // Generic control-point drags (segment, rectangle, fib, …):
        // snap the dragged point's value to the OHLC nearest the raw
        // cursor value, across the visible pool — the same target
        // as the ray anchor and position drags. Before this the live
        // value came from the library's own snap (cursor-candle
        // OHLC, strong clamping to high/low at any distance), so
        // strong stuck to the cursor candle's wick tip while weak
        // followed raw (2026-12-10 probe: segment dragged up stuck
        // at the candle's high 60301.43 for 4 steps, weak never
        // snapped). Only the dragged point's value is overridden
        // (identified by the pressed figure's key, same as the
        // release snap); its timestamp stays the library's. When
        // the gate is not engaged, use the raw cursor value
        // (corrects the library's one-frame-late mode flip, same
        // as the ray anchor). Rectangle derived corners 6/7 are
        // not stored points: resolve to the stored corner that
        // defines that edge (top = the higher of p0/p1, bottom =
        // the lower), so the override lands on a stored point.
        // Body drags (Moving) never enter here — they snap via
        // the P0 body shift below (2026-12-12).
        if (
          deps.mode.modeRef.current === 'Resizing' &&
          !isPositionTool(saved.name) &&
          saved.name !== 'horizontalRayLine' &&
          saved.name !== MEASURE_NAME &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          const gate = dragMagnetGateRef.current;
          const key = e.figure?.key;
          let pointIndex: number | null = null;
          if (
            typeof key === 'string' &&
            key.startsWith('overlay_figure_point_')
          ) {
            const n = Number(key.slice('overlay_figure_point_'.length));
            pointIndex = Number.isInteger(n) ? n : null;
          }
          if (
            gate !== null &&
            gate.id === e.overlay.id &&
            pointIndex !== null
          ) {
            let targetIndex = pointIndex;
            if (
              saved.name === 'rectangle' &&
              (pointIndex === 6 || pointIndex === 7) &&
              live.length >= 2
            ) {
              const v0 = live[0]?.value;
              const v1 = live[1]?.value;
              if (typeof v0 === 'number' && typeof v1 === 'number') {
                targetIndex =
                  pointIndex === 6
                    ? v0 >= v1
                      ? 0
                      : 1
                    : v0 <= v1
                      ? 0
                      : 1;
              } else {
                targetIndex = -1;
              }
            }
            if (targetIndex >= 0 && targetIndex < live.length) {
              const raw = e.chart.convertFromPixel([{ x: e.x, y: e.y }]);
              const first = Array.isArray(raw) ? raw[0] : raw;
              if (
                typeof first?.value === 'number' &&
                typeof first?.timestamp === 'number'
              ) {
                // Smooth glide (2026-12-13): rendered value
                // chases the exact OHLC; rAF tick settles
                // between moves; release commits exact.
                const value =
                  stickyMagnetValue(e.chart, e.x, e.y, gate.sticky, first) ??
                  first.value;
                const snapped = live.map((p, i) =>
                  i === targetIndex ? { ...p, value } : { ...p },
                );
                setLiveOverlayPoints(e.overlay, snapped);
                live = snapped;
                if (magnetGlideSettled(gate.sticky)) {
                  stopMagnetGlide();
                } else {
                  const chart = e.chart;
                  const overlayId = e.overlay.id;
                  const basePoints = snapped;
                  const tickIndex = targetIndex;
                  startMagnetGlide(() => {
                    const display = stepMagnetGlide(gate.sticky);
                    const liveOverlay = chart.getOverlays({
                      id: overlayId,
                    })[0];
                    if (display === null || !liveOverlay) return false;
                    setLiveOverlayPoints(
                      liveOverlay,
                      basePoints.map((p, i) =>
                        i === tickIndex ? { ...p, value: display } : { ...p },
                      ),
                    );
                    syncTextAnnotation(overlayId);
                    return !magnetGlideSettled(gate.sticky);
                  });
                }
              }
            }
          }
        }
        // P0 (2026-12-10, mobile drag-jump fix): whole-overlay
        // (Moving / body) drags — absolute-value overwrite, live.
        // The library's eventPressedOtherMove rigid-translates the
        // points from its press anchor (difValue = current point
        // − press anchor, both via _coordinateToPoint). If the
        // y-axis range shifts mid-drag, the current point is
        // evaluated under the NEW mapping while the anchor was
        // evaluated under the OLD one, so the shift is injected
        // into difValue and the line jumps by the shift (the
        // video: ~$1,000 axis shift → $400–$1,700 price jumps).
        // This mirrors applyDragReleaseCompensation (which already
        // runs at move end) but live, every frame: dValue is the
        // finger's pixel displacement evaluated ENTIRELY under the
        // current mapping (press pixel and current pixel both
        // converted now), so an axis shift cannot enter it. Values
        // come from the press snapshot + dValue; timestamps stay
        // the library's (time cannot scroll during a consumed
        // drag). Body-drag magnet (2026-12-12): when the magnet
        // was on at press time, dValue also carries the body
        // snap shift, so the grabbed point sticks to its nearest
        // OHLC within 24px — the same target/gate as drawing and
        // control-point drags (body drags were magnet-free by
        // the old spec, which is why a drawn object lost its
        // magnet as soon as Ryan dragged it). The Shift axis
        // lock below still wins for a horizontal lock (it pins
        // the value back to the snapshot after this overwrite).
        // Position tools are excluded — they rebuild from their
        // own session (computePoints) and fall through with a
        // draft. Silent no-op when the press pixel was not
        // recorded or a conversion fails (behaviour = today).
        if (
          deps.mode.modeRef.current === 'Moving' &&
          !isPositionTool(saved.name) &&
          saved.name !== MEASURE_NAME &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
        ) {
          const pressRaw = dragPressRawRef.current.get(e.overlay.id);
          if (pressRaw !== undefined) {
            const pressVal = pixelToValue(e.chart, pressRaw);
            // Convert the cursor once and hand it to the snap
            // shift (drag-lag: it used to convert the same pixel
            // again inside bodyDragSnapShift/stickyMagnetValue).
            const curRaw = e.chart.convertFromPixel([{ x: e.x, y: e.y }]);
            const curPoint = Array.isArray(curRaw) ? curRaw[0] : curRaw;
            const curVal =
              typeof curPoint?.value === 'number' ? curPoint.value : null;
            if (pressVal !== null && curVal !== null) {
              const bodyMagnet = dragBodyMagnetRef.current.get(
                e.overlay.id,
              );
              // Smooth glide (2026-12-13): the rendered shift
              // glides toward the exact snap shift; release
              // compensation recomputes the exact shift, so the
              // committed translate is unchanged.
              const snapShift =
                bodyMagnet?.on === true
                  ? bodyDragSnapShift(
                      e.chart,
                      e.x,
                      e.y,
                      bodyMagnet.sticky,
                      curPoint,
                    ).shift
                  : 0;
              const dValue = curVal - pressVal + snapShift;
              const corrected = live.map((p, i) => {
                const base = before.points[i];
                const baseValue =
                  typeof base?.value === 'number' ? base.value : undefined;
                if (baseValue === undefined) return p;
                return { ...p, value: baseValue + dValue };
              });
              setLiveOverlayPoints(e.overlay, corrected);
              live = corrected;
              if (bodyMagnet?.on === true) {
                if (magnetGlideSettled(bodyMagnet.sticky)) {
                  stopMagnetGlide();
                } else if (
                  !(
                    deps.isShiftHeld?.() === true &&
                    axisLockRef.current?.id === e.overlay.id
                  )
                ) {
                  // No glide tick under a Shift axis lock: the
                  // lock below re-pins the points after this
                  // overwrite on every move, and a tick writing
                  // unlocked points between moves would fight
                  // it. Per-move glide steps still apply.
                  const chart = e.chart;
                  const overlayId = e.overlay.id;
                  const basePoints = corrected;
                  const baseDValue = dValue;
                  const sticky = bodyMagnet.sticky;
                  startMagnetGlide(() => {
                    const display = stepMagnetGlide(sticky);
                    const liveOverlay = chart.getOverlays({
                      id: overlayId,
                    })[0];
                    if (display === null || !liveOverlay) return false;
                    const tickDValue =
                      baseDValue + (display - curVal - snapShift);
                    const tickPoints = basePoints.map((p, i) => {
                      const base = before.points[i];
                      const baseValue =
                        typeof base?.value === 'number'
                          ? base.value
                          : undefined;
                      if (baseValue === undefined) return p;
                      return { ...p, value: baseValue + tickDValue };
                    });
                    setLiveOverlayPoints(liveOverlay, tickPoints);
                    applyDragFollowers(
                      chart,
                      overlayId,
                      snapshot,
                      before.points,
                      tickPoints,
                    );
                    return !magnetGlideSettled(sticky);
                  });
                }
              }
            }
          }
        }
        // Control-point drags (Resizing) stop here: the ray live
        // pin and the generic control-point snap above are the only
        // shared logic they need. The Shift axis lock and followers
        // below are whole-drag (Moving) logic; control-point drags
        // keep the existing move-end 45° behaviour.
        if (deps.mode.modeRef.current === 'Resizing') return;
        // Item 5: Shift axis lock, whole drags of non-position tools
        // only. The lock is decided once per drag from the dominant
        // axis of the total press -> pointer displacement; releasing
        // Shift mid-drag clears it and the overlay follows the raw
        // pointer again. Position tools own their translation via
        // the figure callback and are excluded by the spec.
        const isShift = deps.isShiftHeld?.() ?? false;
        if (isShift && !isPositionTool(saved.name)) {
          const pressRaw = dragPressRawRef.current.get(e.overlay.id);
          if (
            pressRaw !== undefined &&
            typeof e.x === 'number' &&
            typeof e.y === 'number'
          ) {
            const dxPx = e.x - pressRaw.x;
            const dyPx = e.y - pressRaw.y;
            const locked = axisLockRef.current;
            if (locked?.id === e.overlay.id) {
              setLiveOverlayPoints(
                e.overlay,
                lockPointsToAxis(before.points, live, locked.axis),
              );
            } else if (
              Math.abs(dxPx) > AXIS_LOCK_MIN_PX ||
              Math.abs(dyPx) > AXIS_LOCK_MIN_PX
            ) {
              const axis = dominantAxis(dxPx, dyPx);
              axisLockRef.current = { id: e.overlay.id, axis };
              setLiveOverlayPoints(
                e.overlay,
                lockPointsToAxis(before.points, live, axis),
              );
            }
          }
        } else if (axisLockRef.current?.id === e.overlay.id) {
          // Shift released mid-drag: the lock is a live modifier.
          axisLockRef.current = null;
        }
        // Position v2: a body drag's live points are the draft
        // computed above (the library's move was discarded); the
        // old dv-strip is gone — the box moves in time AND price.
        const afterLive = positionBodyDraft ?? live;
        // Item 7: move every other selected, unlocked overlay by the
        // same delta as the pressed overlay (after the axis lock
        // above, so a locked drag moves its followers locked too).
        // One history snapshot at move end covers the whole gesture.
        applyDragFollowers(
          e.chart,
          e.overlay.id,
          snapshot,
          before.points,
          afterLive,
        );
      },
      onPressedMoveEnd: (e) => {
        // Smooth glide (2026-12-13): stop the rAF loop before
        // any release logic — from here the exact geometry is
        // committed, and a late tick must not rewrite points
        // with a gliding value.
        stopMagnetGlide();
        // Drag priority (2026-12-02): drop the stage-2 press
        // record — a click never reaches the move threshold, so
        // without this the record would linger until the next
        // press overwrites it.
        dragPriorityPressRef.current = null;
        // P3 (2026-12-02): take the drag gate out first — the
        // release snap below needs its live mode + engaged flag
        // (the release cursor is evaluated against the same rule),
        // and the gate must not linger into the next drag.
        // Position sessions carry their own gate flags and are
        // taken out just below.
        const dragGateAtRelease = dragMagnetGateRef.current;
        dragMagnetGateRef.current = null;
        // Body-drag magnet (2026-12-12): take the press-time flag
        // out first, same reason — the release compensation below
        // reads it, and it must not linger into the next drag.
        const bodyMagnetRecord = dragBodyMagnetRef.current.get(
          e.overlay.id,
        );
        const bodyMagnetAtRelease = bodyMagnetRecord?.on === true;
        dragBodyMagnetRef.current.delete(e.overlay.id);
        // Position v2: take the drag session out first (the early
        // returns below must not leave it behind). A cancelled
        // session (Esc/blur) restores the snapshot and skips the
        // commit below; the middle work then sees the restored
        // points, so followers / clone / history all no-op.
        const positionSession =
          isPositionTool(saved.name) &&
          positionDragRef.current?.id === e.overlay.id
            ? positionDragRef.current
            : null;
        positionDragRef.current = null;
        const positionCancelled = positionSession?.cancelled === true;
        // Position: clear the drag mark first (same reason: the
        // early returns below must not leave it behind, or a later
        // dialog edit would draw drag guides).
        if (isPositionTool(saved.name)) {
          markPositionDragEnd(e.overlay.id);
        }
        // Rectangle: same mark-clearing, for the release
        // compensation and the Shift shape constrain below.
        const rectDragPointIndex =
          saved.name === 'rectangle'
            ? markRectangleDragEnd(e.overlay.id)
            : null;
        // rayLine: same mark-clearing, for the release compensation
        // below.
        const rayDragPointIndex =
          saved.name === 'rayLine'
            ? markRayLineDragEnd(e.overlay.id)
            : null;
        // Horizontal ray: same mark-clearing, first, so a later
        // dialog edit on this overlay is never mistaken for a drag.
        // (The mark's return value — the dragged point index —
        // used to feed the commit-time timestamp restore, removed
        // 2026-12-09 per Ryan: the ray must move left/right. The
        // mark itself is still needed for the Esc/blur cancel
        // path, so the call stays.)
        if (saved.name === 'horizontalRayLine') {
          markRayDragEnd(e.overlay.id);
        }
        // Rectangle (rule 4): a drag cancelled by Esc/blur restores
        // the mousedown snapshot here, before the history comparison
        // below, so the compensation / Shift / followers / clone /
        // history all see the restored points and no-op. The figure
        // callback already pins the live points to the snapshot on
        // every render while cancelled; this explicit restore covers
        // a mouseup with no render after the last mousemove.
        const rectCancelledSnapshot =
          saved.name === 'rectangle'
            ? consumeRectangleDragCancelled(e.overlay.id)
            : null;
        if (rectCancelledSnapshot !== null) {
          e.chart.overrideOverlay({
            id: e.overlay.id,
            points: rectCancelledSnapshot.map((p) => ({ ...p })),
          });
        }
        // Horizontal ray (rule 4): same Esc/blur cancel restore as
        // the rectangle — the mouseup restores the mousedown
        // snapshot explicitly before the history comparison, so the
        // compensation / release snap below see the restored points
        // and no-op via the rayCancelledSnapshot gate.
        const rayCancelledSnapshot =
          saved.name === 'horizontalRayLine'
            ? consumeRayDragCancelled(e.overlay.id)
            : null;
        if (rayCancelledSnapshot !== null) {
          e.chart.overrideOverlay({
            id: e.overlay.id,
            points: rayCancelledSnapshot.map((p) => ({ ...p })),
          });
        }
        // Item 4: take the raw press point out first (same reason:
        // the early returns below must not leave it behind). The
        // compensation itself runs after the early return, below.
        const pressRaw = dragPressRawRef.current.get(e.overlay.id);
        dragPressRawRef.current.delete(e.overlay.id);
        // P4: restore the mode saved at drag start. Runs before the
        // early returns below: the overlay keeps its own mode after
        // the drag even when this move is not persisted. A no-op
        // when nothing was saved (mode was already 'normal', or the
        // drag never started a press).
        const savedMode = dragMagnetSavedRef.current.get(e.overlay.id);
        if (savedMode !== undefined) {
          dragMagnetSavedRef.current.delete(e.overlay.id);
          e.chart.overrideOverlay({ id: e.overlay.id, mode: savedMode });
        }
        if (deps.restoringRef.current || deps.suppressSaveRef.current) return;
        // Position v2 (rule 4): commit the last mousemove's draft
        // directly — no recomputation, no fresh cursor read. A
        // cancelled drag has no draft (restored at Esc/blur time).
        if (positionSession && !positionCancelled) {
          const draft = positionSession.draftPoints;
          if (draft) {
            e.chart.overrideOverlay({
              id: e.overlay.id,
              points: draft,
            });
          }
        }
        const snapshot = deps.history.takeMoveStartSnapshot();
        // (No commit-time timestamp restore any more — removed
        // 2026-12-09 per Ryan: the ray must move left/right in
        // time, TV-like. The live points keep the library's
        // rigid-translated timestamps; only the value is
        // magnet-snapped for anchor drags.)
        // Item 4: whole-drag release-error compensation, before the
        // history comparison below so `after` reflects the corrected
        // points when e.overlay is live (and the comparison stays
        // correct when it is not: a drag that moved points still
        // pushes, a plain click still does not).
        // Stage E: skip it for a horizontal Shift axis lock — the
        // compensation rewrites the value from the raw press ->
        // release delta, which would break the lock (value pinned
        // to the pre-drag snapshot). A vertical lock keeps it: it
        // only touches the value, which is exactly the locked
        // component.
        // P3 (2026-12-02): release snap. The library computes
        // each move's point before onPressedMoving runs, so the
        // gate's mode flip only lands on the NEXT move — a drag
        // that releases within one frame of entering the snap zone
        // would otherwise end raw. Evaluate the gate at the
        // release cursor and snap the final geometry when it is in
        // the zone (rectangle: rebuild from the snapshot +
        // snapped control; absolute point figures: move the value
        // to the OHLC, a ray anchor drag carries the direction
        // with it). When the release snap applies, the Item 4
        // compensation below is skipped — rebuilding from the raw
        // press -> release delta would undo the snap. When the
        // release is outside the zone the compensation runs as
        // before and the final geometry is raw. Skipped for a
        // horizontal Shift axis lock (value pinned), same as the
        // compensation.
        const axisLocked = axisLockRef.current;
        const axisXLocked =
          axisLocked?.id === e.overlay.id && axisLocked.axis === 'x';
        // Click guard (2026-12-03): the release snap only runs
        // for a real drag. A plain click on a control point
        // (press + release, no movement) reaches here with a gate,
        // and the release evaluation engages within 24px, so it
        // would snap the point to a nearby OHLC
        // and move the drawing without any drag. The 5px Manhattan
        // threshold is the library's click-cancel threshold (same
        // as the drag-priority stage-2 check); a sub-5px gesture
        // is a click, and its live points are raw anyway (the
        // Item 4 compensation below is a no-op for it).
        const releaseMovedPx =
          dragGateAtRelease !== null &&
          typeof e.x === 'number' &&
          typeof e.y === 'number'
            ? Math.abs(e.x - dragGateAtRelease.pressX) +
              Math.abs(e.y - dragGateAtRelease.pressY)
            : 0;
        let releaseSnapped = false;
        // Smooth glide (2026-12-13): live points now render a
        // value gliding toward the exact target, so release
        // must write the exact value on every control path —
        // including the horizontal ray anchor, which used to
        // skip the release snap because its live value was
        // already exact (and the generic release target then
        // was the release cursor's candle, which could move
        // the value the wrong way; dragMagnetReleaseTarget now
        // resolves the same sticky visible-pool target the
        // live drag used). Outside the gate the exact value is
        // the raw release value: rectangle / rayLine rebuild it
        // via the compensation below, other tools get it
        // written directly here.
        if (
          rectCancelledSnapshot === null &&
          rayCancelledSnapshot === null &&
          dragGateAtRelease !== null &&
          dragGateAtRelease.id === e.overlay.id &&
          !isPositionTool(saved.name) &&
          typeof e.x === 'number' &&
          typeof e.y === 'number' &&
          !axisXLocked &&
          releaseMovedPx >= 5
        ) {
          const target = dragMagnetReleaseTarget(
            e.chart,
            e.x,
            e.y,
            dragGateAtRelease.sticky,
          );
          if (saved.name === 'horizontalRayLine') {
            const exact =
              target?.ohlc ?? pixelToValue(e.chart, { x: e.x, y: e.y });
            if (exact !== null) {
              releaseSnapped = applyPointDragSnap(
                e.chart,
                e.overlay,
                0,
                exact,
                true,
              );
            }
          } else if (target !== null) {
            if (
              saved.name === 'rectangle' &&
              rectDragPointIndex !== null &&
              pressRaw !== undefined
            ) {
              releaseSnapped = applyRectanglePointDragSnap(
                e.chart,
                e.overlay,
                snapshot,
                rectDragPointIndex,
                target.ohlc,
                pressRaw,
                { x: e.x, y: e.y },
              );
            } else {
              const key = e.figure?.key;
              if (
                typeof key === 'string' &&
                key.startsWith('overlay_figure_point_')
              ) {
                const n = Number(key.slice('overlay_figure_point_'.length));
                if (Number.isInteger(n)) {
                  releaseSnapped = applyPointDragSnap(
                    e.chart,
                    e.overlay,
                    n,
                    target.ohlc,
                    false,
                  );
                }
              }
            }
          } else if (
            saved.name !== 'rectangle' &&
            saved.name !== 'rayLine'
          ) {
            // Outside the gate: exact is the raw release value.
            // No compensation covers these tools' control drags
            // (pressRaw is not recorded for them), so write it
            // directly — otherwise the gliding residual would
            // persist.
            const exact = pixelToValue(e.chart, { x: e.x, y: e.y });
            const key = e.figure?.key;
            if (
              exact !== null &&
              typeof key === 'string' &&
              key.startsWith('overlay_figure_point_')
            ) {
              const n = Number(key.slice('overlay_figure_point_'.length));
              if (Number.isInteger(n)) {
                releaseSnapped = applyPointDragSnap(
                  e.chart,
                  e.overlay,
                  n,
                  exact,
                  false,
                );
              }
            }
          }
        }
        if (
          rectCancelledSnapshot === null &&
          rayCancelledSnapshot === null &&
          pressRaw !== undefined &&
          typeof e.x === 'number' &&
          typeof e.y === 'number' &&
          !releaseSnapped &&
          !axisXLocked &&
          // Position drags with a session commit their draft
          // directly above (body snap shift included, 2026-12-12);
          // the compensation rebuilds from the raw delta and
          // would undo the snap — and for a cancelled session it
          // would translate the restored snapshot. Only a
          // malformed position (no session, library move stands)
          // still gets the compensation.
          (!isPositionTool(saved.name) || positionSession === null)
        ) {
          // A rectangle control-point drag is not a rigid translate:
          // the point compensation rebuilds it from the snapshot +
          // the raw delta (one corner moves, or one edge moves). A
          // body drag (no point index) IS a rigid translate, so it
          // keeps the whole-points compensation.
          if (saved.name === 'rectangle' && rectDragPointIndex !== null) {
            applyRectanglePointDragCompensation(
              e.chart,
              e.overlay,
              snapshot,
              pressRaw,
              { x: e.x, y: e.y },
              rectDragPointIndex,
            );
          } else if (
            saved.name === 'rayLine' &&
            rayDragPointIndex !== null
          ) {
            applyRayLinePointDragCompensation(
              e.chart,
              e.overlay,
              snapshot,
              pressRaw,
              { x: e.x, y: e.y },
              rayDragPointIndex,
            );
          } else {
            // Body-drag magnet (2026-12-12): the compensation
            // rebuilds the final translate from the raw press ->
            // release delta, which would undo the live body snap
            // — add the release-cursor snap shift so the grabbed
            // point stays on its OHLC. Click guard (same 5px
            // Manhattan threshold as the control release snap):
            // a plain click on the body must never move the
            // object, and its live points are raw anyway. The
            // cancelled / axis-lock cases never reach here (the
            // outer condition), so a cancelled drag restores the
            // snapshot and a horizontal lock keeps its pinned
            // value. Rectangle / rayLine BODY drags land in this
            // branch too (no point index); their control drags
            // take the point-compensation branches above and
            // never see the shift (no body flag was recorded).
            const bodyMovedPx =
              Math.abs(e.x - pressRaw.x) + Math.abs(e.y - pressRaw.y);
            const bodySnapShift =
              bodyMagnetAtRelease && bodyMovedPx >= 5
                ? bodyDragSnapShift(
                    e.chart,
                    e.x,
                    e.y,
                    bodyMagnetRecord?.sticky,
                  ).exactShift
                : 0;
            applyDragReleaseCompensation(
              e.chart,
              e.overlay,
              snapshot,
              pressRaw,
              { x: e.x, y: e.y },
              bodySnapShift,
            );
          }
        }
        // Stage A: Shift constrain on drag end. `afterLive` is the
        // live points (after compensation); constrain them against the pre-drag
        // snapshot and write the result back, so the history
        // comparison below sees the constrained points and one undo
        // step covers the constrained move. The points are copied
        // first: toSavedOverlay returns the live array by reference.
        // Stage E: skip when the live axis lock ran this drag — the
        // 45° snap would fight the lock (a 30° drag snaps to 45°,
        // the lock says 0°); the lock already constrained it.
        if (
          rectCancelledSnapshot === null &&
          deps.isShiftHeld?.() &&
          snapshot &&
          isConstrainableTool(saved.name) &&
          axisLockRef.current?.id !== e.overlay.id
        ) {
          const beforePts = snapshot.find(
            (o) => o.id === e.overlay.id,
          )?.points;
          const afterLive = toSavedOverlay(e.overlay, lineParsers);
          if (beforePts !== undefined && afterLive !== null) {
            const afterPoints = afterLive.points.map((p) => ({ ...p }));
            if (
              applyShiftConstrainOnMoveEnd(
                e.chart,
                saved.name,
                beforePts,
                afterPoints,
              )
            ) {
              e.chart.overrideOverlay({
                id: e.overlay.id,
                points: afterPoints,
              });
            }
          }
        }
        // Shape tools: Shift constrain on drag end (the B2 fix —
        // Shift + a corner drag previously did nothing, because the
        // shape constrain only existed at draw time). `afterLive` is
        // the live points (after the compensation above); constrain
        // them against the pre-drag snapshot and write the result
        // back, so the history comparison below sees the constrained
        // points and one undo step covers the constrained move. Same
        // position in the pipeline as the line constrain above
        // (after compensation, before the follower re-apply and the
        // history push), same axis-lock skip: a Shift whole drag was
        // already axis-locked live. The rectangle's dragged point
        // index tells a midpoint drag (midpoint rule) apart from a
        // corner drag (square rule); ellipse / range tools pass null
        // and the hook infers the anchor from which corner changed
        // (they have no midpoints).
        if (
          rectCancelledSnapshot === null &&
          deps.isShiftHeld?.() &&
          snapshot &&
          isShapeConstrainableTool(saved.name) &&
          axisLockRef.current?.id !== e.overlay.id
        ) {
          const beforePts = snapshot.find(
            (o) => o.id === e.overlay.id,
          )?.points;
          const afterLive = toSavedOverlay(e.overlay, lineParsers);
          if (beforePts !== undefined && afterLive !== null) {
            const afterPoints = afterLive.points.map((p) => ({ ...p }));
            if (
              applyShiftShapeConstrainOnMoveEnd(
                e.chart,
                saved.name,
                beforePts,
                afterPoints,
                saved.name === 'rectangle' ? rectDragPointIndex : null,
              )
            ) {
              e.chart.overrideOverlay({
                id: e.overlay.id,
                points: afterPoints,
              });
            }
          }
        }
        // Stage E item 7: the followers were moved live by the
        // pre-correction delta, but the compensation above rewrote
        // the pressed overlay's values to the raw press -> release
        // delta (removing the magnet press-snap offset) and the
        // 45° constrain above may have reshaped it — so the set
        // would no longer move as one rigid unit. Re-apply the
        // pressed overlay's FINAL rigid delta (its point-0 move:
        // the drag translates rigidly, and the compensation's value
        // shift is uniform, so point 0 carries the whole
        // translation) from the pre-drag snapshot to every other
        // selected overlay. A no-op when nothing was corrected.
        // Runs before the clone hand-off below, so a clone takes
        // the same final delta as its followers; one history step
        // still covers the gesture (snapshot push).
        if (snapshot) {
          const pressedBefore = snapshot.find((o) => o.id === e.overlay.id);
          const pressedLive = e.chart.getOverlays({ id: e.overlay.id })[0];
          const pb0 = pressedBefore?.points[0];
          const pl0 = pressedLive?.points[0];
          if (
            pressedBefore !== undefined &&
            pressedLive !== undefined &&
            typeof pb0?.timestamp === 'number' &&
            typeof pb0?.value === 'number' &&
            typeof pl0?.timestamp === 'number' &&
            typeof pl0?.value === 'number'
          ) {
            const dtMs = pl0.timestamp - pb0.timestamp;
            const dv = pl0.value - pb0.value;
            const followerIds = new Set<string>();
            if (selectedRef.current) followerIds.add(selectedRef.current.id);
            for (const id of deps.multiSelect?.getIds() ?? []) {
              followerIds.add(id);
            }
            followerIds.delete(e.overlay.id);
            for (const id of followerIds) {
              const fb = snapshot.find((o) => o.id === id);
              if (
                !fb ||
                fb.lock === true ||
                fb.name === MEASURE_NAME ||
                id.endsWith(':text')
              ) {
                continue;
              }
              const fl = e.chart.getOverlays({ id })[0];
              if (!fl || fl.lock === true || fl.points.length !== fb.points.length) {
                continue;
              }
              const pts = shiftPoints(fb.points, dtMs, dv);
              e.chart.overrideOverlay({ id, points: pts });
              syncTextAnnotation(id);
            }
          }
        }
        // Stage A: Ctrl+drag clone hand-off (see onPressedMoveStart).
        // The drag moved the original; the clone takes the final
        // points (+ extendData) and the original is restored to its
        // pre-drag points, so the original stays and the clone
        // carries the drag. A plain Ctrl+click (no movement) removes
        // the clone again — no duplicate, no history step. The
        // history push below is forced when the clone was kept: the
        // points comparison would otherwise see the original
        // unchanged and skip it, but the clone itself is a state
        // change that needs one undo step.
        let cloneDragged = false;
        const cloneDrag = cloneDragRef.current;
        cloneDragRef.current = null;
        if (cloneDrag !== null && snapshot) {
          const before = snapshot.find((o) => o.id === cloneDrag.originalId);
          const after = toSavedOverlay(e.overlay, lineParsers);
          if (before !== undefined && after !== null) {
            if (
              JSON.stringify(before.points) !== JSON.stringify(after.points)
            ) {
              e.chart.overrideOverlay({
                id: cloneDrag.cloneId,
                points: after.points,
                extendData: after.extendData,
              });
              e.chart.overrideOverlay({
                id: cloneDrag.originalId,
                points: before.points,
                extendData: before.extendData,
              });
              syncTextAnnotation(cloneDrag.cloneId);
              refreshSelected(cloneDrag.cloneId);
              // Stage C: the clone is a single selection.
              deps.multiSelect?.replace([cloneDrag.cloneId]);
              cloneDragged = true;
            } else {
              // Plain click: remove the clone (groupId also removes
              // its ':text' companion).
              e.chart.removeOverlay({ groupId: cloneDrag.cloneId });
            }
          }
        }
        if (snapshot) {
          const before = snapshot.find((o) => o.id === e.overlay.id);
          const after = toSavedOverlay(e.overlay, lineParsers);
          if (
            before !== undefined &&
            after !== null &&
            (cloneDragged ||
              JSON.stringify(before.points) !== JSON.stringify(after.points))
          ) {
            deps.history.push(snapshot);
          }
        }
        syncTextAnnotation(e.overlay.id);
        persistDrawings(deps.getSymbol(), deps.getInterval());
        refreshObjectList();
        // Mode: a drag always returns to Selected (its entry required
        // it). The measure overlay never enters Moving/Resizing (see
        // onPressedMoveStart), so it never returns from one either.
        if (saved.name !== MEASURE_NAME) {
          deps.mode.transitionMode('Selected', 'press:move-end');
        }
        // G-09: the React selection still holds the pre-drag points —
        // refresh it so the dialog's coordinates tab shows the dragged
        // position instead of writing the old one back on confirm.
        // Control-point drags (resize) end here too, so they are
        // covered by the same refresh.
        if (
          saved.name !== MEASURE_NAME &&
          selectedRef.current?.id === e.overlay.id
        ) {
          refreshSelected(e.overlay.id);
        }
        // Stage E: the axis lock belongs to this drag only.
        if (axisLockRef.current?.id === e.overlay.id) {
          axisLockRef.current = null;
        }
      },
      onRightClick: (e) => {
        // G-18: without this the library deletes the overlay on
        // right-click (store removeOverlay, no undo). Custom overlays
        // also carry this handler in their chart-theme template;
        // built-in overlays have no template, so this instance
        // handler is what protects them.
        e.preventDefault?.();
      },
      onDoubleClick: (e) => {
        if (deps.restoringRef.current) return;
        if (e.overlay.name === MEASURE_NAME) return;
        if (drawingIdRef.current === e.overlay.id) return;
        if (
          e.overlay.points.some(
            (p) => p.timestamp === undefined || p.value === undefined,
          )
        ) {
          return;
        }
        openDialogFor(e.overlay.id, 'style');
      },
      onSelected: (e) => {
        if (deps.restoringRef.current) return;
        if (e.overlay.name === MEASURE_NAME) return;
        // The library creates no figure events while a draw is in
        // progress (isDrawing), so this cannot fire with mode Drawing;
        // guard anyway so a stray select never yanks the mode out of
        // a draw (Drawing -> Selected is only legal via draw end).
        if (deps.mode.modeRef.current === 'Drawing') return;
        refreshSelected(e.overlay.id);
      },
      onDeselected: (e) => {
        if (deps.restoringRef.current) return;
        if (selectedRef.current?.id === e.overlay.id) setSelected(null);
      },
      // P5 hover highlight (public OverlayEventCollection
      // callbacks — the audit's "no hover callback" was this site
      // not defining them, not the library lacking them; the
      // library fires them on every hover-target change even with
      // fixedZLevel: true, which only suppresses the zLevel raise).
      // The in-progress draw's own point figure also routes
      // through the hover path, so a still-drawing overlay is
      // skipped: its line must never be widened mid-draw.
      onMouseEnter: (e) => {
        if (deps.restoringRef.current) return;
        if (e.overlay.name === MEASURE_NAME) return;
        if (e.overlay.currentStep !== -1) return;
        applyHoverHighlight(e.chart, e.overlay);
      },
      onMouseLeave: (e) => {
        if (deps.restoringRef.current) return;
        if (e.overlay.name === MEASURE_NAME) return;
        clearHoverHighlight(e.chart, e.overlay);
      },
    };
  };

  /**
   * Arm one drawing: remove any unfinished overlay, then create a new one.
   * With `presetPoints` the creation is programmatic instead (context
   * menu "add line at this price"): it never enters the Drawing mode,
   * never touches an in-progress draw, and the library never fires
   * onDrawStart/onDrawEnd for it — a programmatic createOverlay with
   * complete points sets currentStep FINISHED (verified against the
   * klinecharts 10.1.1 bundle: addOverlays -> override sets
   * currentStep FINISHED when points are present, and onDrawEnd is
   * only invoked from the draw-flow mouse handlers). So the preset
   * path selects + persists explicitly, following copySelected, and
   * an Esc afterwards must not delete the line as "unfinished".
   */
  const armOverlay = (
    tool: DrawingTool,
    presetPoints?: Array<{ timestamp: number; value: number }>,
  ) => {
    const chart = deps.getChart();
    if (!chart) return;
    if (!presetPoints) {
      // Mode first: arming starts a draw (Idle or Selected — a selection
      // predating the draw is preserved and the draw-end path returns to
      // it via selectedRef). If the transition is refused (a drag or an
      // overlay state owns the mode), do not arm: a draw with the wrong
      // mode would leave the machine inconsistent.
      if (!deps.mode.transitionMode('Drawing', `arm:${tool}`, { viaArm: true })) return;
      if (drawingIdRef.current) {
        // Tool switch mid-draw: discard the unfinished line AND the
        // history push its arm made (G-11).
        chart.removeOverlay({ id: drawingIdRef.current });
        drawingIdRef.current = null;
        cancelPendingArmPush();
      }
    }
    pushHistory();
    if (!presetPoints) {
      // G-11: this push belongs to the draw in progress; a cancel
      // pops it back. The preset path is a completed programmatic
      // create, so its push is never pending.
      deps.history.markArmPushPending();
    }
    // A default template for this tool type wins over the last-used
    // style: TV applies the default template to new drawings. A
    // default whose template was deleted falls back silently.
    // Otherwise this tool's OWN remembered style applies (2026-12-05
    // drawing-tool-memory): a style edited on another tool never
    // leaks in — the fallback inside getToolMemory is the tool's
    // own entry, then the built-in default. No legacy-global
    // fallback (that value is another tool's last style).
    const defaultName = deps.persistence.loadTemplateDefaults()[tool];
    const defaultStyle = defaultName
      ? deps.persistence
          .loadTemplates()
          [tool]?.find((t) => t.name === defaultName)?.style
      : undefined;
    const style = defaultStyle ?? deps.getToolMemory(tool).style;
    const draft: SavedOverlay = {
      id: '',
      name: tool,
      // Position preset points pass through unchanged: overlayCreate
      // migrates them to the 3-point v2 layout (positionPointsForCreate).
      points: presetPoints ? presetPoints : [],
      styles: {
        color: style.color,
        size: style.size,
        style: style.style,
        opacity: style.opacity,
      },
      extendData:
        hasFillColor(tool)
          ? {
              fillOpacity: style.fillOpacity,
              ...(style.fillColor ? { fillColor: style.fillColor } : {}),
            }
          : isPositionTool(tool)
            ? {
                v: POSITION_V2,
                posRR: POSITION_DEFAULTS.rr,
                ...deps.getLastPositionInputs(),
              }
            : undefined,
    };
    const id = chart.createOverlay(overlayCreate(draft));
    if (typeof id !== 'string') {
      cancelPendingArmPush();
      return;
    }
    if (presetPoints) {
      markOverlayContinuousById(chart, id);
      // Complete on creation: select it (like draw-end auto-select)
      // and persist — copySelected's pattern, not the draw flow.
      // Stage C: the global flags apply to the new overlay, and it
      // is a single selection.
      applyGlobalState();
      refreshSelected(id);
      deps.multiSelect?.replace([id]);
      persistDrawings(deps.getSymbol(), deps.getInterval());
      refreshObjectList();
    } else {
      drawingIdRef.current = id;
    }
  };

  const restoreDrawings = () => {
    const chart = deps.getChart();
    if (!chart) return;
    const symbol = deps.getSymbol();
    const interval = deps.getInterval();
    // G-05: validate every stored entry (bad ones are skipped and
    // counted, never allowed to break the restore or the K-line
    // load). This function never throws: it is called from getBars'
    // try, and a restore failure must never trigger that catch's
    // callback([], ...) which clears the candles.
    let list: SavedOverlay[] = [];
    let skipped = 0;
    try {
      const stored = loadDrawingsStore()[storeKeyFor(symbol)] ?? [];
      const seenIds = new Set<string>();
      for (const o of stored) {
        const valid = validateSavedOverlay(o, seenIds);
        if (valid === null) {
          skipped += 1;
          continue;
        }
        if (isInView(valid, interval)) list.push(valid);
      }
      // G-16: renumber zLevels to consecutive integers, order-preserving.
      list = normalizeZLevels(list);
    } catch (err) {
      console.warn(
        '[ptt] restoreDrawings: stored drawings unreadable, showing none',
        err,
      );
      list = [];
    }
    if (skipped > 0) {
      console.warn(
        `[ptt] restoreDrawings: skipped ${skipped} invalid stored overlay(s) for ${symbol}`,
      );
    }
    // Idempotent: getBars("init") can fire more than once per symbol/
    // timeframe change (setSymbol + setPeriod each trigger a load), so
    // always wipe first — otherwise every load duplicates the drawings.
    deps.restoringRef.current = true;
    deps.suppressSaveRef.current = true;
    // Position v2: a stale migration flag from an earlier restore
    // must not trigger a writeback for this one.
    positionMigrationWritebackRef.current = false;
    try {
      chart.removeOverlay();
      for (const o of list) {
        try {
          chart.createOverlay(overlayCreate(o));
          if (o.id) markOverlayContinuousById(chart, o.id);
        } catch (err) {
          // One bad entry must not abort the rest of the restore.
          console.warn(
            '[ptt] restoreDrawings: createOverlay failed, skipped',
            o.id,
            o.name,
            err,
          );
        }
      }
      syncAllTextAnnotations();
      // Stage C: re-impose the global hide/lock flags on the
      // freshly restored overlays (the flags survive symbol /
      // interval switches; the shadow snapshots the per-overlay
      // originals here).
      applyGlobalState();
      resetChartClickOverlay();
    } catch (err) {
      console.warn('[ptt] restoreDrawings: rebuild failed', err);
    } finally {
      deps.suppressSaveRef.current = false;
      deps.restoringRef.current = false;
    }
    // G-19: this view has restored; persists for it are allowed now.
    deps.lastRestoredKeyRef.current = `${symbol}:${interval}`;
    // Position v2: a restore that migrated old-format saves writes
    // the converted list back immediately, so the migration is
    // durable (not re-done on every load). The flag is reset here
    // (before the persist) so a persist failure does not retry on
    // the next restore — the next load re-migrates from storage.
    if (positionMigrationWritebackRef.current) {
      positionMigrationWritebackRef.current = false;
      persistDrawings(symbol, interval);
    }
    refreshObjectList();
  };

  // ---- selection + edit bar ----------------------------------------

  /**
   * Re-read the live overlay into the React selection state, and move
   * the mode to Selected — except while a drag or an overlay state
   * owns the mode (their exit restores it themselves), and except
   * while a draw is in progress: Drawing -> Selected is only legal as
   * part of a draw end, so callers in that path pass fromDrawEnd.
   */
  const refreshSelected = (
    id: string | null,
    opts?: { fromDrawEnd?: boolean },
  ) => {
    if (!id) {
      setSelected(null);
      return;
    }
    const chart = deps.getChart();
    const o = chart?.getOverlays({ id })[0];
    if (!o) {
      setSelected(null);
      return;
    }
    const line = o.styles?.line;
    const ext = (o.extendData ?? {}) as Record<string, unknown>;
    const { color, opacity } = parseLineColor(line?.color);
    const points = (
      o.points as Array<{ timestamp?: number; value?: number }>
    ).filter(
      (p): p is { timestamp: number; value: number } =>
        p.timestamp !== undefined && p.value !== undefined,
    );
    const fibLevelColors = Array.isArray(ext.levelColors)
      ? (ext.levelColors as unknown[]).map((c, i) =>
          typeof c === 'string'
            ? c
            : FIB_LEVEL_COLORS[i % FIB_LEVEL_COLORS.length],
        )
      : [...FIB_LEVEL_COLORS];
    const fibLevels = fibLevelsOf({ extendData: ext }, o.name);
    const fibLevelEnabled = fibLevels.map((_, i) => {
      const list = Array.isArray(ext.levelEnabled)
        ? (ext.levelEnabled as unknown[])
        : [];
      return list[i] !== false;
    });
    const pitchOpts = isPitchforkTool(o.name)
      ? pitchOptionsOf({ extendData: ext })
      : { showMedian: true, showOuter: true, medianBold: false };
    const gannOpts = isGannTool(o.name)
      ? gannOptionsOf({ extendData: ext }, o.name)
      : {
          anglesEnabled: GANN_FAN_ANGLES.map(() => true),
          mainBold: false,
          angleText: true,
          grid: 4,
          showDiagonal: true,
          showMidlines: false,
          showLabels: true,
        };
    const patternOpts = isPatternTool(o.name)
      ? patternOptionsOf({ extendData: ext })
      : {
          showLabels: true,
          showNeckline: true,
          showDashed: true,
          showRatios: true,
        };
    setSelected({
      id: o.id,
      name: o.name,
      color,
      opacity,
      size: line?.size ?? 1,
      style: logicalLineStyle(line),
      lock: o.lock,
      visible: o.visible,
      visibleIntervals: parseVisibleIntervals(ext.visibleIntervals),
      fillOpacity:
        typeof ext.fillOpacity === 'number'
          ? ext.fillOpacity
          : DEFAULT_OVERLAY_STYLE.fillOpacity,
      isRect: o.name === 'rectangle',
      zLevel: o.zLevel ?? 0,
      points,
      text: parseOverlayText(ext.text),
      tagText: typeof ext.tagText === 'string' ? ext.tagText : '',
      extend: extendForOverlay(o.name, points),
      priceLabel:
        ext.priceLabel === false
          ? false
          : ext.priceLabel === true
            ? true
            : defaultPriceLabel(o.name),
      rectBorder: ext.rectBorder !== false,
      rectMiddleLine: ext.rectMiddleLine === true,
      rectFill: ext.rectFill === true,
      fill: ext.fill === true,
      // Stage F: an explicit fill colour, or null (fill follows the
      // line colour). End markers default to none — except an
      // arrow's right end, which IS its head (see lineMarkerOf in
      // lib/chart-theme.ts).
      fillColor:
        typeof ext.fillColor === 'string' ? ext.fillColor : null,
      markerStart: ext.markerStart === 'arrow' ? 'arrow' : 'none',
      markerEnd:
        ext.markerEnd === 'arrow'
          ? 'arrow'
          : ext.markerEnd === 'none'
            ? 'none'
            : o.name === 'arrow'
              ? 'arrow'
              : 'none',
      midDot: ext.midDot === true,
      statsLabel:
        ext.statsLabel === 'always' || ext.statsLabel === 'hover'
          ? ext.statsLabel
          : 'never',
      fibTrendline: ext.showTrendline === true,
      fibLevelColors,
      fibExtend: fibExtendOf({ extendData: ext }, o.name),
      fibBackground: ext.fibBackground === true,
      fibLevelText: ext.fibLevelText !== false,
      fibLevels,
      fibLevelEnabled,
      pitchExtend: pitchExtendOf({ extendData: ext }),
      showMedian: pitchOpts.showMedian,
      showOuter: pitchOpts.showOuter,
      medianBold: pitchOpts.medianBold,
      gannExtend: gannExtendOf({ extendData: ext }),
      gannAnglesEnabled: gannOpts.anglesEnabled,
      gannMainBold: gannOpts.mainBold,
      gannAngleText: gannOpts.angleText,
      gannGrid: gannOpts.grid,
      gannShowDiagonal: gannOpts.showDiagonal,
      gannShowMidlines: gannOpts.showMidlines,
      gannShowLabels: gannOpts.showLabels,
      patternShowLabels: patternOpts.showLabels,
      patternShowNeckline: patternOpts.showNeckline,
      patternShowDashed: patternOpts.showDashed,
      patternShowRatios: patternOpts.showRatios,
      posRR:
        typeof ext.posRR === 'number' && ext.posRR > 0 ? ext.posRR : 2,
      ...readPositionSettings(ext),
    });
    // Draw end: point the library's click record at the fresh
    // overlay (see syncChartClickOverlayTo) so the selection
    // behaves like a tap-select — points show at once, and a
    // blank-tap deselect hides them synchronously instead of
    // leaving a stale frame.
    if (opts?.fromDrawEnd) syncChartClickOverlayTo(o.id);
    const m = deps.mode.modeRef.current;
    if (m === 'Idle' || m === 'Selected') {
      deps.mode.transitionMode('Selected', 'select:refresh');
    } else if (m === 'Drawing' && opts?.fromDrawEnd) {
      deps.mode.transitionMode('Selected', 'draw-end:auto-select', {
        fromDrawEnd: true,
      });
    }
    // Moving / Resizing / Editing / ContextMenu: the mode stays with
    // whoever owns it; the selection state above is still refreshed.
  };

  const applyEdit = (
    patch: Partial<Omit<SelectedOverlayState, 'id' | 'name' | 'isRect'>>,
    pushHist = true,
  ) => {
    const cur = selectedRef.current;
    if (!cur) return;
    const chart = deps.getChart();
    if (!chart) return;
    const o = chart.getOverlays({ id: cur.id })[0];
    if (!o) {
      deselect();
      return;
    }
    if (pushHist) pushHistory();
    const next = { ...cur, ...patch };
    const ext: Record<string, unknown> = {
      ...((o.extendData ?? {}) as Record<string, unknown>),
    };
    delete ext.scope;
    delete ext.interval;
    // overrideOverlay deep-merges extendData (klinecharts merge()),
    // so a deleted key would survive on the live overlay: clear a
    // field by assigning undefined, which the merge does copy over.
    if (next.visibleIntervals !== undefined) {
      ext.visibleIntervals = next.visibleIntervals;
    } else {
      ext.visibleIntervals = undefined;
    }
    if (next.text) ext.text = next.text;
    else ext.text = undefined;
    ext.priceLabel = next.priceLabel;
    if (next.isRect) {
      ext.rectBorder = next.rectBorder;
      ext.rectMiddleLine = next.rectMiddleLine;
      ext.rectFill = next.rectFill;
      ext.fillOpacity = next.fillOpacity;
      ext.fillColor = next.fillColor ?? undefined;
    }
    if (next.name === 'ellipse' || next.name === 'triangle') {
      ext.fill = next.fill;
      ext.fillOpacity = next.fillOpacity;
      ext.fillColor = next.fillColor ?? undefined;
    }
    if (isFibTool(next.name)) {
      if (next.name !== 'fibSpiral') {
        ext.levels = next.fibLevels;
        ext.levelEnabled = next.fibLevelEnabled;
      }
      // The floating-bar colour is the overlay's main colour, but the
      // level lines are drawn in per-level colours, so a colour pick
      // would otherwise change nothing visible on a fib tool. For the
      // new fib tools, sync the primary (first) level's colour with
      // the pick so the change shows on the chart. The spiral draws
      // its line in the main colour already, and the retracement keeps
      // its existing behaviour (its trend line is in the main colour).
      let levelColors = next.fibLevelColors;
      if (
        patch.color !== undefined &&
        next.name !== 'fibSpiral' &&
        next.name !== 'fibonacciRetracement' &&
        levelColors
      ) {
        levelColors = [...levelColors];
        levelColors[0] = next.color;
      }
      ext.levelColors = levelColors;
      if (
        next.name === 'fibonacciRetracement' ||
        next.name === 'fibChannel' ||
        next.name === 'fibFan'
      ) {
        ext.fibExtend = next.fibExtend;
      }
      if (next.name === 'fibonacciRetracement') {
        ext.fibBackground = next.fibBackground;
        ext.showTrendline = next.fibTrendline;
        ext.fillColor = next.fillColor ?? undefined;
      }
      ext.fibLevelText = next.fibLevelText;
    }
    if (isLineTool(next.name)) {
      ext.markerStart = next.markerStart;
      ext.markerEnd = next.markerEnd;
      ext.midDot = next.midDot;
      ext.statsLabel = next.statsLabel;
    }
    if (isPitchforkTool(next.name)) {
      ext.pitchExtend = next.pitchExtend;
      ext.showMedian = next.showMedian;
      ext.showOuter = next.showOuter;
      ext.medianBold = next.medianBold;
    }
    if (isGannTool(next.name)) {
      ext.gannExtend = next.gannExtend;
      ext.gannAnglesEnabled = next.gannAnglesEnabled;
      ext.gannMainBold = next.gannMainBold;
      ext.gannAngleText = next.gannAngleText;
      ext.gannGrid = next.gannGrid;
      ext.gannShowDiagonal = next.gannShowDiagonal;
      ext.gannShowMidlines = next.gannShowMidlines;
      ext.gannShowLabels = next.gannShowLabels;
    }
    if (isPatternTool(next.name)) {
      ext.patternShowLabels = next.patternShowLabels;
      ext.patternShowNeckline = next.patternShowNeckline;
      ext.patternShowDashed = next.patternShowDashed;
      ext.patternShowRatios = next.patternShowRatios;
    }
    chart.overrideOverlay({
      id: cur.id,
      styles: stylesForOverlay(
        {
          color: next.color,
          size: next.size,
          style: next.style,
          opacity: next.opacity,
        },
        next.fillOpacity,
        next.fillColor,
      ),
      lock: next.lock,
      visible: next.visible,
      needDefaultYAxisFigure: next.name === 'rectangle' ? false : next.priceLabel,
      extendData: ext,
      zLevel: next.zLevel,
      fixedZLevel: true,
    });
    if (
      patch.color !== undefined ||
      patch.size !== undefined ||
      patch.style !== undefined ||
      patch.fillOpacity !== undefined ||
      patch.opacity !== undefined ||
      patch.fillColor !== undefined
    ) {
      // Remember the style under THIS tool (2026-12-05
      // drawing-tool-memory): the next drawing of the same tool
      // reuses it, other tools keep their own.
      saveLastOverlayStyleForTool(cur.name, {
        color: next.color,
        size: next.size,
        style: next.style,
        opacity: next.opacity,
        fillOpacity: next.fillOpacity,
        // A patch that never touches the fill colour must not drop
        // the stored one (a line-tool edit would otherwise clear
        // the last-used fill colour for the next shape).
        fillColor:
          patch.fillColor !== undefined
            ? (next.fillColor ?? undefined)
            : deps.getToolMemory(cur.name).style.fillColor,
      });
    }
    syncTextAnnotation(cur.id);
    // Stage C: a per-overlay visible/lock edit while a global flag
    // is on changes the SHADOW (the per-overlay value), not the
    // live effective value — re-impose the flags before the persist
    // below, so the shadow correction (not the effective live
    // value) is what gets stored.
    if (globalFlagsOn()) {
      deps.globalState?.setShadow(cur.id, {
        visible: next.visible,
        lock: next.lock,
      });
      applyGlobalState();
    }
    // Persist BEFORE removing a now-hidden overlay: readMergedList can
    // only see the new visibleIntervals while it is still live; once
    // removed, the old stored copy (still in view) would drop it.
    persistDrawings(deps.getSymbol(), deps.getInterval());
    if (
      next.visibleIntervals !== undefined &&
      !next.visibleIntervals.includes(deps.getInterval())
    ) {
      chart.removeOverlay({ groupId: cur.id });
      deselect();
      refreshObjectList();
      return;
    }
    refreshSelected(cur.id);
    refreshObjectList();
  };

  const deleteSelected = () => {
    const cur = selectedRef.current;
    if (!cur) return;
    const chart = deps.getChart();
    if (!chart) return;
    pushHistory();
    // groupId removes the main line and its text annotation together.
    chart.removeOverlay({ groupId: cur.id });
    // Deletion propagation (tombstone): record the id so the sync
    // merge filters it out on every device instead of re-adding it
    // from the server copy on the next sync. (Sync disabled
    // 2026-12-09: tombstone is local-only for now; kept so
    // propagation works if sync is re-enabled.)
    recordDeletedDrawingIds(storeKeyFor(deps.getSymbol()), [cur.id]);
    // Stage C: the primary is gone — the multi-selection falls back
    // to its last remaining member, or clears entirely.
    deps.multiSelect?.remove(cur.id);
    const rest = deps.multiSelect?.getIds() ?? [];
    if (rest.length > 0) refreshSelected(rest[rest.length - 1]);
    else deselect();
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  /**
   * Stage C: clone one saved overlay in place (same points, on top
   * of the original at max zLevel + 1, lock cleared). Returns the
   * new id, or null. Shared by copySelected and batchCloneMulti.
   */
  const cloneSaved = (saved: SavedOverlay): string | null => {
    const chart = deps.getChart();
    if (!chart) return null;
    const maxZ = chart
      .getOverlays()
      .reduce((m, ov) => Math.max(m, ov.zLevel ?? 0), 0);
    const copy: SavedOverlay = {
      ...saved,
      id: newOverlayId(),
      lock: false,
      zLevel: maxZ + 1,
    };
    const id = chart.createOverlay(overlayCreate(copy));
    if (typeof id !== 'string') return null;
    markOverlayContinuousById(chart, id);
    syncTextAnnotation(id);
    return id;
  };

  const copySelected = () => {
    const cur = selectedRef.current;
    if (!cur) return;
    const chart = deps.getChart();
    if (!chart) return;
    const o = chart.getOverlays({ id: cur.id })[0];
    if (!o) return;
    const saved = toSavedOverlay(o, lineParsers);
    if (!saved) return;
    pushHistory();
    // In-place copy: same points, on top of the original (max zLevel + 1)
    // so it can be grabbed and dragged away. It stays selected.
    const id = cloneSaved(saved);
    if (id) {
      // Stage C: the copy takes the effective global values, and
      // the selection collapses to it alone.
      applyGlobalState();
      refreshSelected(id);
      deps.multiSelect?.replace([id]);
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  /**
   * Area 1: copy the live measure stats text to the clipboard.
   * Best-effort and silent on failure (same pattern as copyPriceAt
   * in lib/chart-context-menu.ts): clipboard permission depends on
   * the browser. Multiple measures are joined by a blank line.
   * Returns whether anything was copied.
   */
  const copyMeasure = (): boolean => {
    const chart = deps.getChart();
    if (!chart) return false;
    const texts: string[] = [];
    for (const o of chart.getOverlays({ name: MEASURE_NAME })) {
      const pts = o.points.filter(
        (p): p is { timestamp: number; value: number } =>
          p.timestamp !== undefined && p.value !== undefined,
      );
      if (pts.length < 2) continue;
      const coords = continuousPointsToPixels(
        chart,
        pts.map((p) => ({ timestamp: p.timestamp, value: p.value })),
      );
      if (coords.length < 2 || coords[0].x === undefined || coords[1].x === undefined) continue;
      const lines = measureStatsLines(
        chart,
        o,
        { x: coords[0].x, y: coords[0].y ?? 0 },
        { x: coords[1].x, y: coords[1].y ?? 0 },
      );
      if (lines) texts.push(lines.join('\n'));
    }
    if (texts.length === 0) return false;
    const text = texts.join('\n\n');
    if (process.env.NODE_ENV !== 'production') {
      (
        window as unknown as { __pttCopiedMeasure?: string }
      ).__pttCopiedMeasure = text;
    }
    try {
      const done = navigator.clipboard?.writeText(text);
      if (done && typeof done.catch === 'function') done.catch(() => {});
    } catch {
      // Silent: a failed copy must never surface an error.
    }
    try {
      if (!navigator.clipboard) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
    } catch {
      // Silent (see above).
    }
    return true;
  };

  /**
   * Stage E (item 8): every selected drawing as SavedOverlays (for
   * Ctrl+C). Primary first, then the canvas multi-select set,
   * de-duplicated. Measure and ':text' companions never survive
   * toSavedOverlay (null) and are skipped.
   */
  const getSelectedSavedList = (): SavedOverlay[] => {
    const ids: string[] = [];
    if (selectedRef.current) ids.push(selectedRef.current.id);
    for (const id of deps.multiSelect?.getIds() ?? []) {
      if (!ids.includes(id)) ids.push(id);
    }
    const chart = deps.getChart();
    if (!chart || ids.length === 0) return [];
    const out: SavedOverlay[] = [];
    for (const id of ids) {
      const o = chart.getOverlays({ id })[0];
      if (!o) continue;
      const saved = toSavedOverlay(o, lineParsers);
      if (saved) out.push(saved);
    }
    return out;
  };

  /**
   * Shift a saved overlay's points by a pixel offset (Ctrl+V):
   * the time shift is continuous (offset px * ms-per-pixel, so a
   * sub-bar point stays sub-bar instead of snapping to the
   * nearest candle through a convertToPixel/convertFromPixel
   * round-trip, 2026-12-13); the value shift round-trips through
   * pixel Y. Returns null when the points cannot be shifted
   * (empty, or unusable coordinates).
   */
  const shiftSavedPoints = (
    chart: Chart,
    saved: SavedOverlay,
    offsetPx: { x: number; y: number },
  ): Array<{ timestamp: number; value: number }> | null => {
    const src = saved.points;
    if (
      src.length === 0 ||
      src.some((p) => p.timestamp === undefined || p.value === undefined)
    ) {
      return null;
    }
    const coords = continuousPointsToPixels(
      chart,
      src.map((p) => ({
        timestamp: p.timestamp as number,
        value: p.value as number,
      })),
    );
    if (coords.length !== src.length) return null;
    const msPerPx = msPerPixelX(chart);
    if (msPerPx === null) return null;
    const dtMs = Math.round(offsetPx.x * msPerPx);
    const shifted = coords.map((c) => ({
      x: (c.x ?? 0) + offsetPx.x,
      y: (c.y ?? 0) + offsetPx.y,
    }));
    const back = chart.convertFromPixel(shifted);
    const backArr = (Array.isArray(back) ? back : [back]) as Array<{
      timestamp?: number;
      value?: number;
    }>;
    if (backArr.length !== src.length) return null;
    return backArr.map((p, i) => ({
      timestamp: (src[i].timestamp as number) + dtMs,
      value: p.value ?? (src[i].value as number),
    }));
  };

  /**
   * Stage E (item 8): paste SavedOverlay copies shifted by
   * offsetPx (Ctrl+V). Same shape as copySelected, plus a pixel
   * offset (see shiftSavedPoints). Measure is never persisted, so
   * it is never pasted. Every copy gets a new id, lock cleared,
   * zLevel above the current max (in list order, so the pasted set
   * keeps its internal order); the whole paste is ONE history step,
   * and the pasted set stays selected (primary = first paste,
   * multi-select = the whole set).
   */
  const pasteSavedList = (
    savedList: SavedOverlay[],
    offsetPx: { x: number; y: number },
  ) => {
    const list = savedList.filter((s) => s.name !== MEASURE_NAME);
    if (list.length === 0) return;
    const chart = deps.getChart();
    if (!chart) return;
    // Position v2: pasting a position anchors its tStart to the
    // cursor's candle (the cursor's timestamp is already
    // candle-snapped by convertFromPixel); the whole pasted set
    // shifts by the same delta so relative offsets are kept. The
    // cursor's price is NOT used (the paste keeps its prices).
    // Without a cursor (mouse off-chart) or without a leading
    // position, the pixel offset below applies as before.
    const cursorPoint = deps.getCursorPoint?.() ?? null;
    const anchorItem = list[0];
    let anchorDeltaMs: number | null = null;
    if (
      cursorPoint &&
      anchorItem &&
      isPositionTool(anchorItem.name) &&
      anchorItem.points.length > 0
    ) {
      anchorDeltaMs =
        cursorPoint.timestamp - anchorItem.points[0].timestamp;
    }
    const shifted = list
      .map((saved) => {
        if (anchorDeltaMs !== null) {
          return {
            saved,
            points: saved.points.map((p) => ({
              timestamp: p.timestamp + anchorDeltaMs,
              value: p.value,
            })),
          };
        }
        return {
          saved,
          points: shiftSavedPoints(chart, saved, offsetPx),
        };
      })
      .filter(
        (
          e,
        ): e is {
          saved: SavedOverlay;
          points: Array<{ timestamp: number; value: number }>;
        } => e.points !== null,
      );
    if (shifted.length === 0) return;
    pushHistory();
    let maxZ = chart
      .getOverlays()
      .reduce((m, ov) => Math.max(m, ov.zLevel ?? 0), 0);
    const newIds: string[] = [];
    for (const { saved, points: newPoints } of shifted) {
      const extendData = saved.extendData;
      maxZ += 1;
      const copy: SavedOverlay = {
        ...saved,
        id: newOverlayId(),
        lock: false,
        zLevel: maxZ,
        points: newPoints,
        extendData,
      };
      const id = chart.createOverlay(overlayCreate(copy));
      if (typeof id === 'string') {
        markOverlayContinuousById(chart, id);
        syncTextAnnotation(id);
        newIds.push(id);
      }
    }
    if (newIds.length === 0) return;
    // Stage C: the pasted copies take the effective global values,
    // and the selection becomes the pasted set.
    applyGlobalState();
    refreshSelected(newIds[0]);
    deps.multiSelect?.replace(newIds);
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  /**
   * Stage E (item 3): move every selected drawing one arrow-key step
   * (left/right = one bar, up/down = one pixel in price — see
   * lib/drawing-nudge.ts). Locked, hidden and measure / companion
   * targets are skipped. Returns true when anything moved (the
   * hotkeys caller preventDefaults only then). The live move applies
   * immediately; history is one step per key burst (debounce
   * NUDGE_BURST_MS — see nudgeBurstRef).
   */
  const nudgeSelected = (dir: NudgeDirection): boolean => {
    const mode = deps.mode.modeRef.current;
    if (mode !== 'Idle' && mode !== 'Selected') return false;
    const chart = deps.getChart();
    if (!chart) return false;
    const ids: string[] = [];
    if (selectedRef.current) ids.push(selectedRef.current.id);
    for (const id of deps.multiSelect?.getIds() ?? []) {
      if (!ids.includes(id)) ids.push(id);
    }
    const targets: Array<{
      id: string;
      points: Array<{ timestamp: number; value: number }>;
    }> = [];
    for (const id of ids) {
      if (id.endsWith(':text')) continue;
      const live = chart.getOverlays({ id })[0];
      if (!live || live.lock === true || live.visible === false) continue;
      if (live.name === MEASURE_NAME) continue;
      const saved = toSavedOverlay(live, lineParsers);
      if (!saved || saved.points.length === 0) continue;
      targets.push({ id, points: saved.points });
    }
    if (targets.length === 0) return false;
    const step = nudgeStepFor(
      chart,
      deps.getInterval(),
      targets[0].points[0],
      dir,
    );
    if (step.dtMs === 0 && step.dv === 0) return false;
    let burst = nudgeBurstRef.current;
    if (!burst) {
      burst = {
        snapshot: readMergedList(deps.getSymbol(), deps.getInterval()),
        // Replaced below before any tick can fire it.
        timer: setTimeout(() => {}, 0),
      };
      nudgeBurstRef.current = burst;
    }
    clearTimeout(burst.timer);
    burst.timer = setTimeout(() => {
      deps.history.push(burst.snapshot);
      if (nudgeBurstRef.current === burst) nudgeBurstRef.current = null;
    }, NUDGE_BURST_MS);
    for (const t of targets) {
      const points = shiftPoints(t.points, step.dtMs, step.dv);
      const live = chart.getOverlays({ id: t.id })[0];
      if (!live) continue;
      // Position tools nudge whole (vertical included — Q4: kept).
      // The box's left edge is p0, so shifting the points shifts
      // the whole box; no separate edge shift is needed.
      chart.overrideOverlay({ id: t.id, points });
      syncTextAnnotation(t.id);
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    // G-09: the React selection holds the pre-nudge points — refresh
    // it so the dialog's coordinates tab shows the nudged position.
    if (
      selectedRef.current &&
      targets.some((t) => t.id === selectedRef.current?.id)
    ) {
      refreshSelected(selectedRef.current.id);
    }
    return true;
  };

  /** Move the selected overlay above every other overlay. */
  const bringToFront = () => {
    const chart = deps.getChart();
    if (!chart || !selectedRef.current) return;
    const max = chart
      .getOverlays()
      .reduce((m, o) => Math.max(m, o.zLevel ?? 0), 0);
    applyEdit({ zLevel: max + 1 });
  };

  /** Move the selected overlay below every other overlay. */
  const sendToBack = () => {
    const chart = deps.getChart();
    if (!chart || !selectedRef.current) return;
    const min = chart
      .getOverlays()
      .reduce((m, o) => Math.min(m, o.zLevel ?? 0), 0);
    applyEdit({ zLevel: min - 1 });
  };

  // ---- object list (Phase 2 Step 5, G-07/G-08) --------------------

  /** Re-read the list projection. Prunes checked ids that no longer exist. */
  const refreshObjectList = () => {
    const list = readMergedList(deps.getSymbol(), deps.getInterval());
    const sorted = [...list].sort(
      (a, b) => (b.zLevel ?? 0) - (a.zLevel ?? 0),
    );
    const items: ObjectListItem[] = sorted.map((o, i) => ({
      id: o.id,
      name: o.name,
      label:
        DRAWING_TOOLS.find((t) => t.id === o.name)?.label ?? o.name,
      visible: o.visible !== false,
      lock: o.lock === true,
      order: i + 1,
      total: sorted.length,
      inView: isInView(o, deps.getInterval()),
      intervalsLabel:
        o.visibleIntervals === undefined
          ? undefined
          : o.visibleIntervals
              .map(
                (iv) =>
                  INTERVAL_LABELS[iv as Interval] ?? iv,
              )
              .join('、'),
    }));
    objectListItemsRef.current = items;
    const ids = new Set(items.map((it) => it.id));
    objectListCheckedRef.current = objectListCheckedRef.current.filter(
      (id) => ids.has(id),
    );
    deps.onObjectListChange(items, objectListCheckedRef.current);
  };

  /** Toggle one id in the multi-select set. */
  const toggleListCheck = (id: string) => {
    objectListCheckedRef.current = objectListCheckedRef.current.includes(id)
      ? objectListCheckedRef.current.filter((x) => x !== id)
      : [...objectListCheckedRef.current, id];
    deps.onObjectListChange(
      objectListItemsRef.current,
      objectListCheckedRef.current,
    );
  };

  /** Row click: in-view rows canvas-select (floating bar appears);
   *  out-of-view rows cannot be selected — their overlay is not in
   *  the chart — so the click toggles their multi-select checkbox. */
  const handleListRowClick = (id: string) => {
    const item = objectListItemsRef.current.find((it) => it.id === id);
    if (!item) return;
    if (item.inView) {
      // Same programmatic path as copy/preset-point selection (no
      // _clickOverlayInfo sync — V-04, deliberately not fixed here).
      // Stage C: a row click is a plain single selection.
      refreshSelected(id);
      deps.multiSelect?.replace([id]);
    } else {
      toggleListCheck(id);
    }
  };

  /**
   * Patch one stored (out-of-view) overlay in place. patch returns
   * the replacement, or null to remove the entry. Returns false when
   * the id is not in the stored list for this symbol.
   */
  const patchStoredOverlay = (
    id: string,
    patch: (o: SavedOverlay) => SavedOverlay | null,
  ): boolean => {
    const store = loadDrawingsStore();
    const list = store[storeKeyFor(deps.getSymbol())] ?? [];
    const idx = list.findIndex((o) => o.id === id);
    if (idx < 0) return false;
    const next = patch(list[idx]);
    const out = [...list];
    if (next === null) out.splice(idx, 1);
    else out[idx] = next;
    store[storeKeyFor(deps.getSymbol())] = out;
    saveDrawingsStore(store);
    return true;
  };

  /**
   * Set one overlay's visible flag (live or stored). Selected
   * overlays go through applyEdit so the floating bar stays in sync;
   * other live overlays are overridden directly; out-of-view
   * overlays are patched in the store. Stage C: while a global flag
   * is on, the edit writes the per-overlay value into the shadow
   * and the effective value is re-imposed (the live value never
   * carries the per-overlay intent then). pushHist / persist are
   * suppressible for the batch paths (one push + one persist for
   * the whole batch).
   */
  const setListVisible = (
    id: string,
    visible: boolean,
    opts?: { pushHist?: boolean; persist?: boolean },
  ) => {
    const pushHist = opts?.pushHist ?? true;
    const persistIt = opts?.persist ?? true;
    const chart = deps.getChart();
    if (!chart) return;
    const live = chart.getOverlays({ id })[0];
    if (live) {
      if (selectedRef.current?.id === id) {
        applyEdit({ visible }, pushHist);
      } else {
        if (pushHist) pushHistory();
        chart.overrideOverlay({ id, visible });
        syncTextAnnotation(id);
        if (globalFlagsOn()) {
          deps.globalState?.setShadow(id, { visible });
          applyGlobalState();
        }
        if (persistIt) persistDrawings(deps.getSymbol(), deps.getInterval());
      }
    } else {
      if (pushHist) pushHistory();
      patchStoredOverlay(id, (o) => ({
        ...o,
        visible: visible ? undefined : false,
      }));
    }
    refreshObjectList();
  };

  /** List row: toggle visible. */
  const toggleListVisible = (id: string) => {
    const chart = deps.getChart();
    if (!chart) return;
    const live = chart.getOverlays({ id })[0];
    if (live) {
      setListVisible(id, !live.visible);
    } else {
      pushHistory();
      patchStoredOverlay(id, (o) => ({
        ...o,
        visible: o.visible === false ? undefined : false,
      }));
      refreshObjectList();
    }
  };

  /**
   * Set one overlay's lock flag (same live/stored split and Stage C
   * shadow treatment as setListVisible).
   */
  const setListLock = (
    id: string,
    lock: boolean,
    opts?: { pushHist?: boolean; persist?: boolean },
  ) => {
    const pushHist = opts?.pushHist ?? true;
    const persistIt = opts?.persist ?? true;
    const chart = deps.getChart();
    if (!chart) return;
    const live = chart.getOverlays({ id })[0];
    if (live) {
      if (selectedRef.current?.id === id) {
        applyEdit({ lock }, pushHist);
      } else {
        if (pushHist) pushHistory();
        chart.overrideOverlay({ id, lock });
        if (globalFlagsOn()) {
          deps.globalState?.setShadow(id, { lock });
          applyGlobalState();
        }
        if (persistIt) persistDrawings(deps.getSymbol(), deps.getInterval());
      }
    } else {
      if (pushHist) pushHistory();
      patchStoredOverlay(id, (o) => ({
        ...o,
        lock: lock ? true : undefined,
      }));
    }
    refreshObjectList();
  };

  /** List row: toggle lock (same live/stored split as visible). */
  const toggleListLock = (id: string) => {
    const chart = deps.getChart();
    if (!chart) return;
    const live = chart.getOverlays({ id })[0];
    if (live) {
      setListLock(id, !live.lock);
    } else {
      pushHistory();
      patchStoredOverlay(id, (o) => ({
        ...o,
        lock: o.lock === true ? undefined : true,
      }));
      refreshObjectList();
    }
  };

  /** List row: delete one overlay (live or stored). One history step. */
  const deleteListOverlay = (id: string) => {
    const chart = deps.getChart();
    if (!chart) return;
    const live = chart.getOverlays({ id })[0];
    pushHistory();
    if (live) {
      // groupId removes the main line and its text annotation together.
      chart.removeOverlay({ groupId: id });
    } else {
      patchStoredOverlay(id, () => null);
    }
    // Deletion propagation (tombstone): record the id so the sync
    // merge filters it out on every device instead of re-adding it
    // from the server copy on the next sync. (Sync disabled
    // 2026-12-09: tombstone is local-only for now; kept so
    // propagation works if sync is re-enabled.)
    recordDeletedDrawingIds(storeKeyFor(deps.getSymbol()), [id]);
    // Stage C: keep the multi-selection in sync (same fallback as
    // deleteSelected: last remaining member, or clear).
    deps.multiSelect?.remove(id);
    if (selectedRef.current?.id === id) {
      const rest = deps.multiSelect?.getIds() ?? [];
      if (rest.length > 0) refreshSelected(rest[rest.length - 1]);
      else deselect();
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  /** Batch hide/show/lock/unlock/delete over the checked ids (G-08).
   *  One history step for the whole batch. Live overlays go through
   *  the setList* setters (no per-item push/persist); stored-only
   *  overlays are patched in a single store write. */
  const batchListAction = (action: ObjectListBatchAction) => {
    const chart = deps.getChart();
    if (!chart || objectListCheckedRef.current.length === 0) return;
    const ids = [...objectListCheckedRef.current];
    pushHistory();
    const storedIds = ids.filter(
      (id) => chart.getOverlays({ id })[0] === undefined,
    );
    for (const id of ids) {
      const live = chart.getOverlays({ id })[0];
      if (!live) continue;
      if (action === 'delete') {
        chart.removeOverlay({ groupId: id });
      } else if (action === 'hide') {
        setListVisible(id, false, { pushHist: false, persist: false });
      } else if (action === 'show') {
        setListVisible(id, true, { pushHist: false, persist: false });
      } else if (action === 'lock') {
        setListLock(id, true, { pushHist: false, persist: false });
      } else if (action === 'unlock') {
        setListLock(id, false, { pushHist: false, persist: false });
      }
    }
    if (storedIds.length > 0) {
      const store = loadDrawingsStore();
      const cur = store[storeKeyFor(deps.getSymbol())] ?? [];
      if (action === 'delete') {
        store[storeKeyFor(deps.getSymbol())] = cur.filter(
          (o) => !storedIds.includes(o.id),
        );
      } else {
        store[storeKeyFor(deps.getSymbol())] = cur.map((o) =>
          storedIds.includes(o.id)
            ? {
                ...o,
                ...(action === 'hide'
                  ? { visible: false }
                  : action === 'show'
                    ? { visible: undefined }
                    : action === 'lock'
                      ? { lock: true }
                      : { lock: undefined }),
              }
            : o,
        );
      }
      saveDrawingsStore(store);
    }
    const selectedDeleted =
      action === 'delete' &&
      selectedRef.current !== null &&
      ids.includes(selectedRef.current.id);
    if (action === 'delete') {
      // Deletion propagation (tombstones): record every id (live
      // and stored-only) so the sync merge filters them out on
      // every device instead of re-adding them from the server.
      recordDeletedDrawingIds(storeKeyFor(deps.getSymbol()), ids);
      deps.multiSelect?.removeMany(ids);
    }
    if (selectedDeleted) {
      // Stage C: fall back to the multi-selection's last remaining
      // member instead of clearing the selection outright.
      const rest = deps.multiSelect?.getIds() ?? [];
      if (rest.length > 0) refreshSelected(rest[rest.length - 1]);
      else deselect();
    } else if (selectedRef.current !== null) {
      // Keep the floating bar in sync (e.g. lock icon after batch lock).
      refreshSelected(selectedRef.current.id);
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  // ---- Stage C: canvas multi-select batch actions -----------------
  // Every method is one history step for the whole batch (one push
  // at the start, one persist at the end). They reuse the single-
  // item paths with pushing suppressed, so the per-item semantics
  // (text-annotation sync, shadow treatment, stored patching) stay
  // identical.

  /** Delete every id in the batch. */
  const batchDeleteMulti = (ids: string[]) => {
    const chart = deps.getChart();
    if (!chart || ids.length === 0) return;
    pushHistory();
    for (const id of ids) {
      const live = chart.getOverlays({ id })[0];
      if (live) chart.removeOverlay({ groupId: id });
    }
    // Deletion propagation (tombstones): record every id so the
    // sync merge filters them out on every device.
    recordDeletedDrawingIds(storeKeyFor(deps.getSymbol()), ids);
    deps.multiSelect?.removeMany(ids);
    const cur = selectedRef.current;
    if (cur && ids.includes(cur.id)) {
      const rest = deps.multiSelect?.getIds() ?? [];
      if (rest.length > 0) refreshSelected(rest[rest.length - 1]);
      else deselect();
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  /** Set the lock flag for every id in the batch. */
  const batchSetLockMulti = (ids: string[], lock: boolean) => {
    const chart = deps.getChart();
    if (!chart || ids.length === 0) return;
    pushHistory();
    for (const id of ids) {
      setListLock(id, lock, { pushHist: false, persist: false });
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    const cur = selectedRef.current;
    if (cur && ids.includes(cur.id)) refreshSelected(cur.id);
    refreshObjectList();
  };

  /** Set the visible flag for every id in the batch. */
  const batchSetVisibleMulti = (ids: string[], visible: boolean) => {
    const chart = deps.getChart();
    if (!chart || ids.length === 0) return;
    pushHistory();
    for (const id of ids) {
      setListVisible(id, visible, { pushHist: false, persist: false });
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    const cur = selectedRef.current;
    if (cur && ids.includes(cur.id)) refreshSelected(cur.id);
    refreshObjectList();
  };

  /**
   * Apply a style patch (color / size / style / opacity /
   * fillOpacity) to every id in the batch. Loops the single-item
   * applyEdit with pushing suppressed — the per-item semantics are
   * identical; the primary is restored at the end.
   */
  const batchApplyEditMulti = (
    ids: string[],
    patch: Partial<Omit<SelectedOverlayState, 'id' | 'name' | 'isRect'>>,
    pushHist = true,
  ) => {
    const chart = deps.getChart();
    if (!chart || ids.length === 0) return;
    const primaryId = selectedRef.current?.id ?? null;
    // pushHist=false is the opacity-slider path (the toolbar's
    // slider start already pushed once, same as single-mode
    // applyEdit). The shadow hook inside applyEdit still runs per
    // member (edits land on the shadow while a flag is on).
    if (pushHist) pushHistory();
    for (const id of ids) {
      if (!chart.getOverlays({ id })[0]) continue;
      refreshSelected(id);
      applyEdit(patch, false);
    }
    if (primaryId && chart.getOverlays({ id: primaryId })[0]) {
      refreshSelected(primaryId);
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  /**
   * Area 3: align / distribute every id in the batch in ONE history
   * step. Same skeleton as batchApplyEditMulti: one pushHistory up
   * front, per-id overrideOverlay + syncTextAnnotation, one persist
   * at the end. Points move by raw ms / value shifts (shiftPoints)
   * — never through pixels, so alignment survives the library's
   * bar quantisation. Locked overlays, ':text' companions and the
   * measure never move (same exclusion as multi-select drag).
   * No-ops (already aligned, or fewer than 3 members for
   * distribute) push no history.
   */
  const batchAlignMulti = (
    ids: string[],
    mode: AlignMode | 'distributeH' | 'distributeV',
  ) => {
    const chart = deps.getChart();
    if (!chart || ids.length === 0) return;
    const boxes: AlignBox[] = [];
    for (const id of ids) {
      if (id.endsWith(':text')) continue;
      const o = chart.getOverlays({ id })[0];
      if (!o) continue;
      if (o.lock === true) continue;
      if (o.name === MEASURE_NAME) continue;
      const box = boundsOf(id, o.points);
      if (box) boxes.push(box);
    }
    if (boxes.length < 2) return;
    const targets =
      mode === 'distributeH'
        ? distributeTargets(boxes, 'h')
        : mode === 'distributeV'
          ? distributeTargets(boxes, 'v')
          : alignTargets(boxes, mode);
    let anyMove = false;
    for (const s of targets.values()) {
      if (s.dtMs !== 0 || s.dv !== 0) {
        anyMove = true;
        break;
      }
    }
    if (!anyMove) return;
    pushHistory();
    for (const box of boxes) {
      const shift = targets.get(box.id);
      if (!shift || (shift.dtMs === 0 && shift.dv === 0)) continue;
      const live = chart.getOverlays({ id: box.id })[0];
      if (!live) continue;
      const points = shiftPoints(live.points, shift.dtMs, shift.dv);
      chart.overrideOverlay({ id: box.id, points });
      syncTextAnnotation(box.id);
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  /** Clone every id in the batch (in place, max zLevel + 1 each).
   *  The clones become the new multi-selection. */
  const batchCloneMulti = (ids: string[]) => {
    const chart = deps.getChart();
    if (!chart || ids.length === 0) return;
    pushHistory();
    const cloneIds: string[] = [];
    for (const id of ids) {
      const o = chart.getOverlays({ id })[0];
      if (!o) continue;
      const saved = toSavedOverlay(o, lineParsers);
      if (!saved) continue;
      const cid = cloneSaved(saved);
      if (cid) cloneIds.push(cid);
    }
    applyGlobalState();
    if (cloneIds.length > 0) {
      deps.multiSelect?.replace(cloneIds);
      refreshSelected(cloneIds[cloneIds.length - 1]);
    }
    persistDrawings(deps.getSymbol(), deps.getInterval());
    refreshObjectList();
  };

  /** Open/close the list panel; opening always re-reads the list. */
  const toggleObjectList = () => {
    if (!deps.getObjectListOpen()) refreshObjectList();
    deps.setObjectListOpen(!deps.getObjectListOpen());
  };

  // ---- settings dialog (Phase 2) -----------------------------------

  /** Build the dialog draft from the live overlay (same fields as
   *  refreshSelected, plus the current points for the coordinates tab). */
  const dialogDraftFromSelected = (
    cur: SelectedOverlayState,
  ): OverlayDialogDraft => ({
    color: cur.color,
    opacity: cur.opacity,
    size: cur.size,
    style: cur.style,
    extend: cur.extend,
    priceLabel: cur.priceLabel,
    rectBorder: cur.rectBorder,
    rectMiddleLine: cur.rectMiddleLine,
    rectFill: cur.rectFill,
    fill: cur.fill,
    fillOpacity: cur.fillOpacity,
    fillColor: cur.fillColor,
    markerStart: cur.markerStart,
    markerEnd: cur.markerEnd,
    midDot: cur.midDot,
    statsLabel: cur.statsLabel,
    fibTrendline: cur.fibTrendline,
    fibLevelColors: [...cur.fibLevelColors],
    fibExtend: cur.fibExtend,
    fibBackground: cur.fibBackground,
    fibLevelText: cur.fibLevelText,
    fibLevels: [...cur.fibLevels],
    fibLevelEnabled: [...cur.fibLevelEnabled],
    pitchExtend: cur.pitchExtend,
    showMedian: cur.showMedian,
    showOuter: cur.showOuter,
    medianBold: cur.medianBold,
    gannExtend: cur.gannExtend,
    gannAnglesEnabled: [...cur.gannAnglesEnabled],
    gannMainBold: cur.gannMainBold,
    gannAngleText: cur.gannAngleText,
    gannGrid: cur.gannGrid,
    gannShowDiagonal: cur.gannShowDiagonal,
    gannShowMidlines: cur.gannShowMidlines,
    gannShowLabels: cur.gannShowLabels,
    patternShowLabels: cur.patternShowLabels,
    patternShowNeckline: cur.patternShowNeckline,
    patternShowDashed: cur.patternShowDashed,
    patternShowRatios: cur.patternShowRatios,
    posRR: cur.posRR,
    posAccount: cur.posAccount,
    posRiskMode: cur.posRiskMode,
    posRisk: cur.posRisk,
    posLeverage: cur.posLeverage,
    posLotSize: cur.posLotSize,
    posQtyPrecision: cur.posQtyPrecision,
    posProfitColor: cur.posProfitColor,
    posRiskColor: cur.posRiskColor,
    posTextSize: cur.posTextSize,
    posStats: cur.posStats,
    posCompact: cur.posCompact,
    posShowStats: cur.posShowStats,
    text: cur.text ? { ...cur.text } : null,
    tagText: cur.tagText,
    points: cur.points.map((p) => ({ ...p })),
    visibleIntervals: cur.visibleIntervals
      ? [...cur.visibleIntervals]
      : undefined,
    lock: cur.lock,
    visible: cur.visible,
  });

  const openDialogFor = (
    id: string,
    tab: DialogTab,
    opts?: { fromDrawEnd?: boolean },
  ) => {
    refreshSelected(id, opts);
    const cur = selectedRef.current;
    if (!cur || cur.id !== id) return;
    const bars = deps.getChart()?.getDataList() ?? [];
    const draft = dialogDraftFromSelected(cur);
    // A fresh standalone text annotation has no text yet: pre-fill
    // the default so the 文字 tab's inputs are enabled immediately.
    // The pre-fill is this tool's remembered text style (2026-12-05
    // drawing-tool-memory): size / colour / bold / italic from the
    // last confirmed text annotation — never content.
    if (cur.name === TEXT_ANNOTATION_NAME && draft.text === null) {
      const remembered = deps.getToolMemory(TEXT_ANNOTATION_NAME).text;
      draft.text = { ...DEFAULT_OVERLAY_TEXT, ...(remembered ?? {}) };
    }
    // Position tools open on the Inputs tab (TV behaviour): it is the
    // first tab and holds the account / risk / leverage fields.
    const initialTab: DialogTab =
      isPositionTool(cur.name) && tab === 'style' ? 'inputs' : tab;
    deps.onDialogOpen(draft, initialTab, bars);
    // Overlay state: closeDialog restores the mode from before the
    // dialog opened (Selected in the normal path — never assume Idle).
    deps.mode.enterOverlayMode('Editing', 'dialog:open');
  };

  const closeDialog = () => {
    const pendingId = pendingTextIdRef.current;
    pendingTextIdRef.current = null;
    if (pendingId) {
      const chart = deps.getChart();
      const o = chart?.getOverlays({ id: pendingId })[0];
      const ext = (o?.extendData ?? {}) as Record<string, unknown>;
      if (o && parseOverlayText(ext.text) === null) {
        chart?.removeOverlay({ id: pendingId });
        if (selectedRef.current?.id === pendingId) deselect();
        persistDrawings(deps.getSymbol(), deps.getInterval());
        refreshObjectList();
      }
    }
    deps.onDialogClose();
    deps.mode.exitOverlayMode('dialog:close');
    // The dialog can delete or hide its own selection (empty text
    // annotation removed above; applyDialog's hidden-interval path):
    // a restored Selected with nothing selected is inconsistent, so
    // fall back to Idle.
    if (deps.mode.modeRef.current === 'Selected' && selectedRef.current === null) {
      deps.mode.transitionMode('Idle', 'dialog:close:no-selection');
    }
  };

  /**
   * Apply a confirmed dialog draft as one history step: style/price
   * label/rect/fib options via overrideOverlay, coordinates via
   * overrideOverlay points, lock/visible via overrideOverlay,
   * visibility via visibleIntervals, and an extend change via delete
   * + recreate (same id, points and styles, new name). Persist
   * BEFORE removing a now-hidden overlay (see applyEdit).
   */
  const applyDialog = (draft: OverlayDialogDraft) => {
    const cur = selectedRef.current;
    if (!cur) return;
    const chart = deps.getChart();
    if (!chart) return;
    const o = chart.getOverlays({ id: cur.id })[0];
    if (!o) {
      deselect();
      return;
    }
    // A standalone text annotation confirmed with no text is invisible
    // and unselectable: remove it instead of saving an empty label.
    if (
      o.name === TEXT_ANNOTATION_NAME &&
      (!draft.text || draft.text.content.trim() === '')
    ) {
      pushHistory();
      chart.removeOverlay({ id: cur.id });
      deselect();
      persistDrawings(deps.getSymbol(), deps.getInterval());
      refreshObjectList();
      closeDialog();
      return;
    }
    pushHistory();
    const family: LineFamily | null = lineFamilyOf(o.name);
    const currentExtend = extendForOverlay(
      o.name,
      o.points as Array<{ timestamp: number; value: number }>,
    );
    const ext: Record<string, unknown> = {
      ...((o.extendData ?? {}) as Record<string, unknown>),
    };
    delete ext.scope;
    delete ext.interval;
    // overrideOverlay deep-merges extendData (see applyEdit).
    if (draft.visibleIntervals !== undefined) {
      ext.visibleIntervals = draft.visibleIntervals;
    } else {
      ext.visibleIntervals = undefined;
    }
    if (draft.text) ext.text = draft.text;
    else ext.text = undefined;
    ext.priceLabel = draft.priceLabel;
    if (o.name === 'simpleTag') {
      // The Y-axis tag reads extendData.tagText (chart-theme) and
      // falls back to the price when it is empty. Blank clears the
      // custom tag: assign undefined rather than deleting the key —
      // overrideOverlay deep-merges extendData, so a deleted key
      // would survive on the live overlay (see applyEdit).
      ext.tagText =
        draft.tagText.trim() === '' ? undefined : draft.tagText;
    }
    if (o.name === 'rectangle') {
      ext.rectBorder = draft.rectBorder;
      ext.rectMiddleLine = draft.rectMiddleLine;
      ext.rectFill = draft.rectFill;
      ext.fillOpacity = draft.fillOpacity;
      ext.fillColor = draft.fillColor ?? undefined;
    }
    if (o.name === 'ellipse' || o.name === 'triangle') {
      ext.fill = draft.fill;
      ext.fillOpacity = draft.fillOpacity;
      ext.fillColor = draft.fillColor ?? undefined;
    }
    if (isFibTool(o.name)) {
      if (o.name !== 'fibSpiral') {
        ext.levels = draft.fibLevels;
        ext.levelEnabled = draft.fibLevelEnabled;
      }
      ext.levelColors = draft.fibLevelColors;
      if (
        o.name === 'fibonacciRetracement' ||
        o.name === 'fibChannel' ||
        o.name === 'fibFan'
      ) {
        ext.fibExtend = draft.fibExtend;
      }
      if (o.name === 'fibonacciRetracement') {
        ext.fibBackground = draft.fibBackground;
        ext.showTrendline = draft.fibTrendline;
        ext.fillColor = draft.fillColor ?? undefined;
      }
      ext.fibLevelText = draft.fibLevelText;
    }
    if (isLineTool(o.name)) {
      ext.markerStart = draft.markerStart;
      ext.markerEnd = draft.markerEnd;
      ext.midDot = draft.midDot;
      ext.statsLabel = draft.statsLabel;
    }
    if (isPitchforkTool(o.name)) {
      ext.pitchExtend = draft.pitchExtend;
      ext.showMedian = draft.showMedian;
      ext.showOuter = draft.showOuter;
      ext.medianBold = draft.medianBold;
    }
    if (isGannTool(o.name)) {
      ext.gannExtend = draft.gannExtend;
      ext.gannAnglesEnabled = draft.gannAnglesEnabled;
      ext.gannMainBold = draft.gannMainBold;
      ext.gannAngleText = draft.gannAngleText;
      ext.gannGrid = draft.gannGrid;
      ext.gannShowDiagonal = draft.gannShowDiagonal;
      ext.gannShowMidlines = draft.gannShowMidlines;
      ext.gannShowLabels = draft.gannShowLabels;
    }
    if (isPatternTool(o.name)) {
      ext.patternShowLabels = draft.patternShowLabels;
      ext.patternShowNeckline = draft.patternShowNeckline;
      ext.patternShowDashed = draft.patternShowDashed;
      ext.patternShowRatios = draft.patternShowRatios;
    }
    if (isPositionTool(o.name)) {
      ext.posAccount = draft.posAccount;
      ext.posRiskMode = draft.posRiskMode;
      ext.posRisk = draft.posRisk;
      ext.posLeverage = draft.posLeverage;
      ext.posLotSize = draft.posLotSize;
      ext.posQtyPrecision = draft.posQtyPrecision;
      ext.posProfitColor = draft.posProfitColor;
      ext.posRiskColor = draft.posRiskColor;
      ext.posTextSize = draft.posTextSize;
      ext.posStats = draft.posStats;
      ext.posCompact = draft.posCompact;
      ext.posShowStats = draft.posShowStats;
    }
    // Position v2: a dialog commit clamps to the same constraints
    // as a drag (target/stop to entry ± 1 tick, tEnd >= tStart + 1
    // bar, p1 wins for tEnd; target/stop snapped to tick). The
    // entry keeps the typed value exactly. posRR is NOT re-applied
    // here — it only presets a new position's target at creation
    // (the dialog has no RR input), so changing the dialog never
    // moves the target.
    const posSnap = isPositionTool(o.name)
      ? getPositionSnapConfig()
      : null;
    const points = isPositionTool(o.name)
      ? clampPositionPoints(
          draft.points.map((p) => ({
            timestamp: p.timestamp,
            value: p.value,
          })),
          posSnap?.tickSize ?? 0,
          posSnap?.intervalMs ?? 0,
          o.name === 'longPosition',
        )
      : draft.points.map((p) => ({
          timestamp: p.timestamp,
          value: p.value,
        }));
    const styles = stylesForOverlay(
      {
        color: draft.color,
        size: draft.size,
        style: draft.style,
        opacity: draft.opacity,
      },
      draft.fillOpacity,
      draft.fillColor,
    );
    // klinecharts overrideOverlay deep-merges extendData arrays by
    // index (merge() recurses into arrays), so a SHORTER levels list
    // would keep the old tail (e.g. [0,0.5,1] over 9 levels leaves 6
    // stale entries). A levels change therefore recreates the overlay
    // (same id), like an extend change, so the new list replaces the
    // old one wholesale.
    const levelsChanged =
      isFibTool(o.name) &&
      o.name !== 'fibSpiral' &&
      JSON.stringify(fibLevelsOf(o, o.name)) !==
        JSON.stringify(draft.fibLevels);
    if (
      (family !== null && draft.extend !== currentExtend) ||
      levelsChanged
    ) {
      // Extend changes the overlay name: delete + recreate, keeping the
      // same id, points and styles, ordered so the ray still points
      // from p0 through p1. A levels change keeps the same name and
      // point order (fib tools have no extend family).
      const ordered =
        family !== null && draft.extend !== currentExtend
          ? orderPointsForExtend(points, draft.extend, family)
          : points;
      const newName =
        family !== null && draft.extend !== currentExtend
          ? overlayNameForExtend(family, draft.extend)
          : o.name;
      const recreate: SavedOverlay = {
        id: cur.id,
        name: newName,
        points: ordered,
        styles: {
          color: draft.color,
          size: draft.size,
          style: draft.style,
          opacity: draft.opacity,
        },
        lock: draft.lock || undefined,
        visible: draft.visible === false ? false : undefined,
        extendData: ext,
        visibleIntervals: draft.visibleIntervals
          ? [...draft.visibleIntervals]
          : undefined,
        text: draft.text ? { ...draft.text } : undefined,
        zLevel: o.zLevel ?? 0,
      };
      deps.suppressSaveRef.current = true;
      chart.removeOverlay({ groupId: cur.id });
      deps.suppressSaveRef.current = false;
      chart.createOverlay(overlayCreate(recreate));
      markOverlayContinuousById(chart, cur.id);
      syncTextAnnotation(cur.id);
    } else {
      chart.overrideOverlay({
        id: cur.id,
        points,
        styles,
        lock: draft.lock,
        visible: draft.visible,
        needDefaultYAxisFigure: o.name === 'rectangle' ? false : draft.priceLabel,
        extendData: ext,
        zLevel: o.zLevel ?? 0,
        fixedZLevel: true,
      });
      syncTextAnnotation(cur.id);
    }
    // Stage C: a per-overlay visible/lock edit while a global flag
    // is on changes the SHADOW (the per-overlay value), not the
    // live effective value — same as applyEdit: record the draft
    // values in the shadow, then re-impose the flags before the
    // persist below.
    if (globalFlagsOn()) {
      deps.globalState?.setShadow(cur.id, {
        visible: draft.visible,
        lock: draft.lock,
      });
      applyGlobalState();
    }
    // Remember the style under THIS tool (2026-12-05
    // drawing-tool-memory): the next drawing of the same tool
    // reuses it, other tools keep their own.
    saveLastOverlayStyleForTool(o.name, {
      color: draft.color,
      size: draft.size,
      style: draft.style,
      opacity: draft.opacity,
      fillOpacity: draft.fillOpacity,
      // Same rule as applyEdit: a tool with no fill colour must not
      // drop the stored one.
      fillColor: hasFillColor(o.name)
        ? (draft.fillColor ?? undefined)
        : deps.getToolMemory(o.name).style.fillColor,
    });
    if (o.name === TEXT_ANNOTATION_NAME && draft.text) {
      // A text annotation's confirmed font style becomes the
      // default for the next new text annotation (content is
      // never remembered — each annotation types its own).
      saveLastTextStyleForTool(o.name, {
        color: draft.text.color,
        size: draft.text.size,
        bold: draft.text.bold,
        italic: draft.text.italic,
      });
    }
    if (isPositionTool(o.name)) {
      // The confirmed inputs become the defaults for the next new
      // position (same pattern as the last overlay style).
      saveLastPositionInputs({
        posAccount: draft.posAccount,
        posRiskMode: draft.posRiskMode,
        posRisk: draft.posRisk,
        posLeverage: draft.posLeverage,
        posLotSize: draft.posLotSize,
        posQtyPrecision: draft.posQtyPrecision,
        posProfitColor: draft.posProfitColor,
        posRiskColor: draft.posRiskColor,
        posTextSize: draft.posTextSize,
        posStats: draft.posStats,
        posCompact: draft.posCompact,
        posShowStats: draft.posShowStats,
      });
    }
    // Persist BEFORE removing a now-hidden overlay (see applyEdit).
    persistDrawings(deps.getSymbol(), deps.getInterval());
    if (
      draft.visibleIntervals !== undefined &&
      !draft.visibleIntervals.includes(deps.getInterval())
    ) {
      chart.removeOverlay({ groupId: cur.id });
      deselect();
      refreshObjectList();
      closeDialog();
      return;
    }
    refreshSelected(cur.id);
    refreshObjectList();
    closeDialog();
  };

  // ---- selection / draw accessors (for Chart's remaining call sites) ---

  const getSelected = (): SelectedOverlayState | null =>
    selectedRef.current;

  /** Clear the React selection (mode follows out of Selected). */
  const clearSelection = (): void => {
    setSelected(null);
  };

  const getDrawingId = (): string | null => drawingIdRef.current;

  const clearDrawingId = (): void => {
    drawingIdRef.current = null;
  };

  /**
   * Discard the unfinished overlay (Esc, disarm, tool switch) and
   * pop back its G-11 pre-draw history push. Returns false when no
   * draw is in progress.
   */
  const cancelDrawing = (): boolean => {
    const id = drawingIdRef.current;
    if (!id) return false;
    deps.getChart()?.removeOverlay({ id });
    drawingIdRef.current = null;
    deps.history.cancelPendingArmPush();
    return true;
  };

  /**
   * Rectangle (rule 4): cancel an in-progress rectangle drag
   * (Esc / window blur) — restore the mousedown snapshot. The
   * drag stays marked cancelled so the following mouseup restores
   * it explicitly and skips the release compensation / Shift
   * constrain; onPressedMoveEnd consumes it. Returns whether a
   * drag was cancelled.
   */
  const cancelRectangleDrag = (): boolean => {
    stopMagnetGlide();
    const chart = deps.getChart();
    if (!chart) return false;
    return cancelRectangleDragInTheme(chart);
  };

  /**
   * Horizontal ray (rule 4): same Esc / blur cancel as the
   * rectangle — restore the mousedown snapshot; onPressedMoveEnd
   * consumes it. Returns whether a drag was cancelled.
   */
  const cancelRayDrag = (): boolean => {
    stopMagnetGlide();
    const chart = deps.getChart();
    if (!chart) return false;
    return cancelRayDragInTheme(chart);
  };

  /** Toggle-all for the object list (checked set lives here). */
  const toggleAllChecked = (): void => {
    const items = objectListItemsRef.current;
    objectListCheckedRef.current =
      objectListCheckedRef.current.length === items.length &&
      items.length > 0
        ? []
        : items.map((it) => it.id);
    deps.onObjectListChange(items, objectListCheckedRef.current);
  };

  return {
    overlayCreate,
    armOverlay,
    restoreDrawings,
    refreshSelected,
    applyEdit,
    deleteSelected,
    copySelected,
    copyMeasure,
    getSelectedSavedList,
    pasteSavedList,
    nudgeSelected,
    bringToFront,
    sendToBack,
    syncTextAnnotation,
    syncAllTextAnnotations,
    deselect,
    clearSelection,
    resetChartClickOverlay,
    finishDrawing,
    finishStuckPositionDraw,
    currentOverlayMode,
    snapDrawPoint,
    getSelected,
    getDrawingId,
    clearDrawingId,
    cancelDrawing,
    setDrawMagnetModeAt,
    cancelPositionDrag,
    cancelRectangleDrag,
    cancelRayDrag,
    cancelPendingArmPush,
    openDialogFor,
    closeDialog,
    applyDialog,
    refreshObjectList,
    toggleListCheck,
    handleListRowClick,
    toggleListVisible,
    toggleListLock,
    deleteListOverlay,
    batchListAction,
    batchDeleteMulti,
    batchSetLockMulti,
    batchSetVisibleMulti,
    batchApplyEditMulti,
    batchCloneMulti,
    batchAlignMulti,
    toggleObjectList,
    toggleAllChecked,
  };
}
