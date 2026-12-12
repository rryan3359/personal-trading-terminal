/**
 * Press-drag drawing (G1, Phase A §2.2): hold the pointer down and drag
 * from the first corner to the opposite corner; release to finish.
 * TV gesture; previously only click-click two-point drawing existed
 * (probe a1: a press-drag left the draw at step 1 with 1 point).
 *
 * Why the library cannot do this on its own (klinecharts 10.1.1,
 * read from node_modules/klinecharts/dist/index.esm.js):
 * - While a press is held, the chart routes moves to
 *   pressedMouseMoveEvent, whose OverlayView handler only drives
 *   CONTINUOUS-mode draws (pen/path). A step-drawing (rectangle)
 *   gets no preview-point update, and the un-consumed move pans the
 *   chart under the cursor (measured: a 200px drag scrolled 20 bars,
 *   which would skew the rectangle's end point).
 * - The release click never fires: the EventHandler cancels the
 *   click once the press moved more than 5px manhattan, so the
 *   library's mouseClickEvent (step + complete) never runs.
 * So this gesture drives the draw itself, mirroring the library's
 * own click/continuous-draw sequences:
 * - pointerdown: snapshot the hover-preview point (points[0]).
 *   Nothing is committed yet, so click-click is untouched.
 * - first pointermove past 6px: pin points[0] to the snapshot and
 *   call the overlay's nextStep() (step 1 -> 2). From here the
 *   library's mousemove/touchmove are blocked at window capture
 *   (the chart must not pan mid-draw); the moves before the
 *   threshold are at most ~6px of pan, a fraction of a bar.
 * - every later pointermove: set points[1] via the overlay's own
 *   stepDrawingModeEventMoveForDrawing (writes points[currentStep-1]
 *   + runs the template hook) and invoke the overlay's onDrawing so
 *   the controller's magnet gate, rectangle preview normalise and
 *   Shift constrain run exactly as on a library-driven move.
 * - pointerup: do NOT complete here. The library's own click
 *   (dispatched from mouseup, not from the DOM click event) still
 *   fires while its _cancelClick flag is clear — the moves were
 *   hidden from it, so it looks like a plain click — and that click
 *   runs the library's click-completion (set points[1] to the
 *   release point, nextStep, progressOverlayComplete, onDrawEnd).
 *   Under Keep Drawing the re-arm happens inside onDrawEnd, i.e.
 *   AFTER the click, so the new draw starts clean at step 1.
 *   Completing here instead would let that click land on the
 *   re-armed draw and advance it to step 2 with the release point
 *   as its first corner (the Keep-Drawing stale-point bug: the
 *   second press-drag then never engages, currentStep !== 1).
 *   If the library's click never comes (release outside the
 *   window, a touch drag with no compat click, or _cancelClick set
 *   by a pre-threshold wiggle), a 150ms fallback completes the
 *   draw the same way. The DOM click itself is still suppressed
 *   at window capture, so it cannot toggle the finished
 *   rectangle's selection off.
 * - below the threshold the gesture never engages: the release is a
 *   normal click and the first corner is set by the library, i.e.
 *   click-click is fully preserved.
 * - ESC mid-drag: the library cancels the draw; the later
 *   pointerup finds no overlay and does nothing (the move blockers
 *   are still removed).
 * Shared path: the mechanism is tool-agnostic (any totalStep 3
 * two-point draw); the allowlist is the only tool-specific part.
 * Phase B §4.2 (drag-to-set-take-profit) added longPosition /
 * shortPosition to it: the first point is the entry click, the
 * drag sets the take-profit candidate, the release completes.
 *
 * Touch extension (2026-12-09, mobile crosshair): on touch the
 * allowlist is every totalStep-3 two-point draw, and the gesture
 * also engages at step 2 — the first point is already placed by
 * tap, so the press-drag aims + places the second point instead
 * of tapping it blind (the touch crosshair shows
 * exactly where the release will land). Step 2 has no step
 * transition (nextStep would complete the draw); engaging only
 * drives the live preview and blocks the library moves, and the
 * release completes through the library click / the 150ms
 * fallback exactly as at step 1. Mouse keeps the original three
 * tools and step 1 only: desktop hover already aims the preview,
 * so a mouse drag must keep meaning pan / click-click.
 *
 * TV tap-to-place (2026-12-09, mobile tap-draw): on touch the
 * gesture is now aim-only — it drives the live preview while the
 * finger moves and blocks the library pan, but the release NEVER
 * places a point and never advances a step. The next tap places
 * the point through the library click (tap-tap), with the
 * persistent touch crosshair showing exactly where it will land.
 * Mouse is untouched: a mouse press-drag still advances and
 * completes on release.
 */
import type { Chart, Overlay } from 'klinecharts';

const PRESS_DRAG_TOOLS = new Set([
  'rectangle',
  'longPosition',
  'shortPosition',
]);
// Touch-only extension (2026-12-09): every totalStep-3 two-point
// draw can be press-dragged on a phone, so the second point is
// aimed by dragging instead of tapped blind — the touch crosshair
// (lib/touch-crosshair.ts) shows exactly where the
// release will land. Desktop mouse is untouched (its hover already
// aims the preview, and a mouse drag must keep meaning pan /
// click-click). Step-2 press-drag is touch-only for the same
// reason: it only exists to make the tapped second point aimable.
const PRESS_DRAG_TOUCH_TOOLS = new Set([
  ...PRESS_DRAG_TOOLS,
  'arrow',
  'datePriceRange',
  'dateRange',
  'ellipse',
  'fibArc',
  'fibChannel',
  'fibFan',
  'fibSpiral',
  'fibTimeZones',
  'fibonacciRetracement',
  'gannBox',
  'gannFan',
  'gannSquare',
  'infoLine',
  'measure',
  'priceRange',
  'rayLine',
  'segment',
  'straightLine',
  'trendAngle',
]);
const PRESS_DRAG_THRESHOLD_PX = 6;

type DrawPoint = { timestamp?: number; dataIndex?: number; value?: number };

type OverlayImp = Overlay & {
  currentStep: number;
  totalStep: number;
  nextStep?: () => void;
  isDrawing?: () => boolean;
  stepDrawingModeEventMoveForDrawing?: (point: DrawPoint) => void;
  onDrawing?: (e: {
    chart: Chart;
    overlay: Overlay;
    x?: number;
    y?: number;
  }) => void;
  onDrawEnd?: (e: {
    chart: Chart;
    overlay: Overlay;
    x?: number;
    y?: number;
  }) => void;
};

type ChartStoreImp = {
  progressOverlayComplete?: () => void;
  getProgressOverlayInfo?: () => unknown;
};

// Canvas origin cache (2026-12-12 drag-lag profile): drivePreviewTo
// runs per pointermove, and querySelector + getBoundingClientRect
// there forced layout after the touch crosshair's style writes on
// every move (the aim path's top cost under 6x CPU throttling).
// The canvas does not move during a gesture; a short TTL bounds
// staleness if layout shifts between gestures (tab animation,
// rotation) without a resize/scroll invalidation hook.
let canvasRectCache: {
  el: Element;
  left: number;
  top: number;
  at: number;
} | null = null;
const CANVAS_RECT_TTL_MS = 250;

const canvasRect = (): { left: number; top: number } | null => {
  const now = performance.now();
  const cached = canvasRectCache;
  if (
    cached !== null &&
    cached.el.isConnected &&
    now - cached.at < CANVAS_RECT_TTL_MS
  ) {
    return cached;
  }
  const cv = document.querySelector(
    '[data-testid="chart-container"] canvas',
  );
  if (!cv) {
    canvasRectCache = null;
    return null;
  }
  const r = cv.getBoundingClientRect();
  canvasRectCache = { el: cv, left: r.left, top: r.top, at: now };
  return canvasRectCache;
};

export type DrawPreviewDeps = {
  getChart: () => Chart | null;
  getDrawingId: () => string | null;
  snapPreviewPoint?: (
    chart: Chart,
    overlay: Overlay,
    x: number,
    y: number,
  ) => { timestamp: number; dataIndex?: number; value: number } | null;
};

// Set the preview point (points[currentStep-1]) from the cursor
// pixel, then run the controller's onDrawing hooks, exactly as
// the library's mouseMoveEvent handler does for a step-drawing.
// P4 (2026-12-02): the point goes through the magnet snap first
// (deps.snapPreviewPoint, the controller's replica of the
// library's _coordinateToPoint rules for the single magnet) —
// the old raw convertFromPixel meant a press-drag never snapped
// (mouse or touch).
// Returns false when the pixel converts to no point (cursor off
// the chart); the last good preview point is kept then.
const drivePreviewTo = (
  deps: DrawPreviewDeps,
  overlay: OverlayImp,
  chart: Chart,
  clientX: number,
  clientY: number,
): boolean => {
  const rect = canvasRect();
  if (!rect) return false;
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  let point = deps.snapPreviewPoint?.(chart, overlay, x, y) ?? null;
  if (!point) {
    const raw = chart.convertFromPixel([{ x, y }]);
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (
      typeof first?.timestamp !== 'number' ||
      typeof first?.value !== 'number'
    ) {
      return false;
    }
    point = {
      timestamp: first.timestamp,
      dataIndex: first.dataIndex,
      value: first.value,
    };
  }
  overlay.stepDrawingModeEventMoveForDrawing?.({
    timestamp: point.timestamp,
    dataIndex: point.dataIndex,
    value: point.value,
  });
  overlay.onDrawing?.({ chart, overlay, x, y });
  return true;
};

/**
 * Drive the in-progress draw's preview point to a client pixel
 * (TV tap-to-place: the persistent touch crosshair position).
 * No-op (false) when no draw is in progress or the pixel converts
 * to no point. Shared by the press-drag gesture and the chart's
 * touch handlers so the preview follows the crosshair from the
 * first pixel of any touch, not only past the drag threshold.
 */
export function driveCurrentDrawPreview(
  deps: DrawPreviewDeps,
  clientX: number,
  clientY: number,
): boolean {
  const chart = deps.getChart();
  const id = deps.getDrawingId();
  if (!chart || !id) return false;
  const overlay = chart.getOverlays({ id })[0] as OverlayImp | undefined;
  if (!overlay || overlay.currentStep < 1) return false;
  return drivePreviewTo(deps, overlay, chart, clientX, clientY);
}

export function attachPressDragDraw(deps: {
  getChart: () => Chart | null;
  getDrawingId: () => string | null;
  /**
   * P4 (2026-12-02): magnet snap for a raw preview point
   * (pane-relative cursor x/y), replicating the library's
   * _coordinateToPoint rules so a press-drag preview snaps exactly
   * like a click-click preview. Returns null when the cursor
   * converts to no point. Optional — without it the preview falls
   * back to the raw convertFromPixel point (the old behaviour).
   */
  snapPreviewPoint?: (
    chart: Chart,
    overlay: Overlay,
    x: number,
    y: number,
  ) => { timestamp: number; dataIndex?: number; value: number } | null;
}): () => void {
  let press: {
    id: string;
    x: number;
    y: number;
    point: DrawPoint;
    /** Step the gesture started at (1 = fresh draw, 2 = second point). */
    startStep: number;
  } | null = null;
  let advanced = false;
  let suppressClick = false;
  let fallbackTimer: number | null = null;

  // While a press-drag draw is active, the library must not see the
  // moves: its pressed path would pan the chart under the cursor
  // (the in-progress overlay's points are data coords, so a pan
  // would skew the rectangle) and it never drives the preview point
  // for a step-drawing anyway. Window capture runs before the
  // library's container/document listeners, so one stopPropagation
  // is enough. NOTE: no e.buttons check here — a real browser
  // reports buttons=1 during a drag, but CDP-dispatched moves
  // (button:'none', the probe harness) report buttons=0 while the
  // button is held, so a buttons guard would drop the press on the
  // first move. The press state is owned by pointerdown / pointerup
  // / pointercancel instead.
  const blockLibraryMove = (e: Event): void => {
    e.stopPropagation();
  };
  const blockLibraryTouchMove = (e: Event): void => {
    e.stopPropagation();
    e.preventDefault();
  };
  const startBlockingMoves = (): void => {
    window.addEventListener('mousemove', blockLibraryMove, true);
    window.addEventListener('touchmove', blockLibraryTouchMove, {
      capture: true,
      passive: false,
    });
  };
  const stopBlockingMoves = (): void => {
    window.removeEventListener('mousemove', blockLibraryMove, true);
    // removeEventListener only matches on capture; passive is not
    // part of its options type.
    window.removeEventListener('touchmove', blockLibraryTouchMove, true);
  };

  // The release click must not reach the library: with the moves
  // hidden from it, the release looks like a plain click on the
  // finished rectangle and would toggle its selection off.
  // One-shot; also cleared on the next pointerdown (a touch drag
  // fires no click, so the flag would otherwise linger).
  const blockSuppressedClick = (e: Event): void => {
    if (!suppressClick) return;
    suppressClick = false;
    e.stopPropagation();
    e.preventDefault();
  };

  // The library's mouseClickEvent completion, invoked directly:
  // nextStep (2 -> FINISHED for a totalStep 3 draw), then
  // progressOverlayComplete + onDrawEnd (persist + disarm + select,
  // via the controller's handler). Guarded like finishDrawing: if
  // a future klinecharts removes these internals, the draw is left
  // at step 2 instead of completing.
  const completeDraw = (
    overlay: OverlayImp,
    chart: Chart,
    clientX: number,
    clientY: number,
  ): void => {
    const rect = canvasRect();
    const x = rect ? clientX - rect.left : undefined;
    const y = rect ? clientY - rect.top : undefined;
    drivePreviewTo(deps, overlay, chart, clientX, clientY);
    overlay.nextStep?.();
    if (overlay.isDrawing?.() === false) {
      const store = (
        chart as unknown as { getChartStore?: () => ChartStoreImp }
      ).getChartStore?.();
      if (
        typeof store?.progressOverlayComplete === 'function' &&
        store?.getProgressOverlayInfo?.() != null
      ) {
        store.progressOverlayComplete();
        overlay.onDrawEnd?.({ chart, overlay, x, y });
      }
    }
  };

  const getPressOverlay = (): OverlayImp | undefined => {
    if (press === null) return undefined;
    const chart = deps.getChart();
    if (!chart) return undefined;
    return chart.getOverlays({ id: press.id })[0] as
      | OverlayImp
      | undefined;
  };

  const onPointerDown = (e: PointerEvent): void => {
    suppressClick = false;
    press = null;
    advanced = false;
    const chart = deps.getChart();
    const id = deps.getDrawingId();
    if (!chart || !id) return;
    const overlay = chart.getOverlays({ id })[0] as
      | OverlayImp
      | undefined;
    if (!overlay) return;
    // Touch gets the full two-point allowlist; mouse keeps the
    // original three (desktop behaviour unchanged).
    const tools =
      e.pointerType === 'touch' ? PRESS_DRAG_TOUCH_TOOLS : PRESS_DRAG_TOOLS;
    if (!tools.has(overlay.name)) return;
    // Step 1: fresh draw. Step 2 (touch only): the first point is
    // already placed by tap; the press-drag aims + places the
    // second point instead of tapping it blind.
    if (
      overlay.currentStep !== 1 &&
      !(e.pointerType === 'touch' && overlay.currentStep === 2)
    ) {
      return;
    }
    // The hover preview point: the library sets points[0] from the
    // cursor on every mousemove while the draw is armed, so at the
    // press it is the press pixel, magnet-snapped. Snapshot the
    // whole point (timestamp + dataIndex + value). Touch has no
    // hover, so a touch press finds no preview point: derive the
    // press point from the press pixel instead (the library snaps
    // it to the candle, like the hover preview would have).
    // At step 2 the owned point is points[1] (the live preview),
    // not points[0] (already placed).
    let p0 = overlay.points[overlay.currentStep - 1];
    if (
      typeof p0?.timestamp !== 'number' ||
      typeof p0?.value !== 'number'
    ) {
      const rect = canvasRect();
      if (!rect) return;
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      // P4 (2026-12-02): no hover ran before this press, so route
      // the press point through the magnet snap — the old raw
      // derivation meant a touch press-drag never snapped at all.
      // Without a snap function, fall back to the raw conversion
      // as before.
      const snapped = deps.snapPreviewPoint?.(chart, overlay, px, py);
      if (
        snapped &&
        typeof snapped.timestamp === 'number' &&
        typeof snapped.value === 'number'
      ) {
        p0 = snapped;
      } else {
        const raw = chart.convertFromPixel([{ x: px, y: py }]);
        const first = Array.isArray(raw) ? raw[0] : raw;
        if (
          typeof first?.timestamp !== 'number' ||
          typeof first?.value !== 'number'
        ) {
          return;
        }
        p0 = first;
      }
    }
    press = {
      id,
      x: e.clientX,
      y: e.clientY,
      point: { ...p0 },
      startStep: overlay.currentStep,
    };
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (press === null) return;
    const chart = deps.getChart();
    if (!chart) {
      press = null;
      advanced = false;
      stopBlockingMoves();
      return;
    }
    const overlay = getPressOverlay();
    // TV tap-to-place (2026-12-09): on touch the gesture is
    // aim-only — it never advances a step and never completes, so
    // the draw stays at the step the gesture started at while the
    // preview is driven. Mouse keeps the old behaviour (step 1
    // advances 1 -> 2 on engage). Anything else (a click advanced
    // it, ESC cancelled it) ends the gesture.
    const touchAimOnly = e.pointerType === 'touch';
    const expectedStep =
      press.startStep === 1
        ? advanced && !touchAimOnly
          ? 2
          : 1
        : 2;
    if (!overlay || overlay.currentStep !== expectedStep) {
      press = null;
      advanced = false;
      stopBlockingMoves();
      return;
    }
    if (!advanced) {
      const dx = e.clientX - press.x;
      const dy = e.clientY - press.y;
      if (Math.hypot(dx, dy) <= PRESS_DRAG_THRESHOLD_PX) return;
      // Pin the first corner to the press-point snapshot, then
      // advance to step 2. The library never advances a step from
      // a move (only from a click), so this is the gesture's own
      // step transition; if the internals are gone the draw stays
      // click-click. Step 2 has no transition: the first point is
      // already placed, so engaging only starts driving the live
      // preview (and blocking the library moves). Touch aim-only
      // skips the pin + advance entirely: the drag only aims the
      // current step's preview point, and the next tap places it.
      if (press.startStep === 1 && !touchAimOnly) {
        overlay.points[0] = { ...press.point };
        overlay.nextStep?.();
        if (overlay.currentStep !== 2) {
          press = null;
          return;
        }
      }
      advanced = true;
      startBlockingMoves();
    }
    // Touch aim-only: do NOT drive the preview here. The chart
    // container's React pointermove handler already drives it
    // once per move (driveDrawPreviewTo, from the first pixel
    // past the tap threshold — a >6px hypot drag is always past
    // that 5px Manhattan gate). Driving it here too ran the
    // whole preview pipeline (snap + magnet gate + onDrawing)
    // twice per touchmove (2026-12-12 drag-lag profile: aim
    // handler median 5.5ms at 6x CPU throttling, the heaviest
    // move path). This gesture's touch job is only to block the
    // library pan once engaged. Mouse has no container-handler
    // drive, so it keeps driving here.
    if (touchAimOnly) return;
    drivePreviewTo(deps, overlay, chart, e.clientX, e.clientY);
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (press === null) return;
    const wasAdvanced = advanced;
    const id = press.id;
    const clientX = e.clientX;
    const clientY = e.clientY;
    press = null;
    advanced = false;
    stopBlockingMoves();
    if (!wasAdvanced) return;
    // TV tap-to-place (mobile): a touch aim-drag only aims — the
    // release never places the point and never completes the draw;
    // the next tap does (library click). No click suppression and
    // no fallback completion: after a >5px drag the library has
    // already cancelled its click, so nothing would fire, and a
    // tap (no drag) never engages this gesture at all. Mouse keeps
    // the old behaviour below.
    if (e.pointerType === 'touch') return;
    // See the header: the library's mouseup-click completes the
    // draw; only fall back to completing here when it never comes.
    suppressClick = true;
    fallbackTimer = window.setTimeout(() => {
      fallbackTimer = null;
      const chart = deps.getChart();
      if (!chart) return;
      const overlay = chart.getOverlays({ id })[0] as
        | OverlayImp
        | undefined;
      if (!overlay || overlay.currentStep !== 2) return;
      completeDraw(overlay, chart, clientX, clientY);
    }, 150);
  };

  const onPointerCancel = (): void => {
    press = null;
    advanced = false;
    stopBlockingMoves();
  };

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerCancel, true);
  window.addEventListener('click', blockSuppressedClick, true);
  return () => {
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointercancel', onPointerCancel, true);
    window.removeEventListener('click', blockSuppressedClick, true);
    stopBlockingMoves();
  };
}
