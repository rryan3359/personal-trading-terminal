/**
 * lib/drawing-zoom.ts — Zoom-in tool (parity pass Stage D).
 *
 * Drag a rectangle on the chart to zoom to it, TradingView style.
 * Pure functions over the klinecharts Chart API — no React, no
 * drawing state: a zoom is a view operation, it never touches
 * overlays, history or persistence.
 *
 * Time-range math (verified against klinecharts 10.1.1 StoreImp,
 * index.esm.js `_adjustVisibleRange`):
 *   visibleBarCount V = totalBarSpace / barSpace
 *   to   = min(round(diff + N + 0.5), N)        (exclusive end)
 *   from = max(round(to - V) - 1, 0)
 * where N = data length, diff = offsetRightDistance / barSpace
 * (bars), totalBarSpace = candle-pane MAIN width in px (getSize
 * 'main' — the pane root width includes the y-axis strip and is
 * NOT the bar space; verified live: from only matches with the
 * main width). For a target
 * window [i1, i2] (inclusive) the exact fit is:
 *   barSpace = paneWidth / (count - 0.5), count = i2 - i1 + 1
 *   diff     = i2 - N + 0.5
 * (round(to - V) must land on i1 + 1, hence the -0.5, not count).
 * barSpace is clamped to the app's [2, 50] convention (the library
 * limit is [1, 50]); when clamped, the window is re-centred on the
 * target range instead of pinning its right edge. One correction
 * pass after applying reads getVisibleRange() back and fixes any
 * residual offset error (rounding / pane-width measurement) — but
 * only for an exact (unclamped) fit; a centred zoom keeps its
 * computed offset.
 *
 * Price range: the rect's y-range converts to values via
 * convertFromPixel; the caller applies them through the engine's
 * setPriceRange (manual price range, gap-compensated — see
 * lib/chart-engine.ts).
 */
import type { Chart } from 'klinecharts';

/** Container-relative px rectangle, candle-pane coordinates. */
export interface ZoomRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** A resolved zoom target, ready to apply. */
export interface ZoomTarget {
  /** Bar space in px (already clamped to [2, 50]). */
  barSpace: number;
  /** Right offset in px (diff * barSpace). */
  offsetRightDistancePx: number;
  /** Displayed price range the rect covers (values, low/high). */
  priceFrom: number;
  priceTo: number;
  /** Data indices covered (inclusive), for verification. */
  fromIndex: number;
  toIndex: number;
  /**
   * True when the ideal bar space fit inside [2, 50] — the target
   * window then maps exactly onto the pane. False when the ideal
   * space was clamped (tiny rect): the window is centred in the
   * view instead, so the offset must NOT be "corrected" to an
   * exact right edge afterwards (that would un-centre it).
   */
  exact: boolean;
}

/** Minimum drag size in px — smaller drags are treated as a click
 *  (no zoom, tool stays armed). */
export const ZOOM_MIN_DRAG_PX = 8;

/** App bar-space convention (engine.applyRange uses the same). */
const BAR_SPACE_MIN = 2;
const BAR_SPACE_MAX = 50;

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

/**
 * Resolve a drag rectangle to a zoom target, or null when it cannot
 * zoom (too small, outside the data, fewer than 2 bars covered).
 * The rect is in candle-pane MAIN-area coordinates (the bar area
 * from getSize('candle_pane', 'main') — it excludes the y-axis
 * strip; the pane root size is NOT the bar space), and
 * paneWidthPx / paneHeightPx are that main area's size; the rect
 * is clamped to the pane before converting.
 */
export function computeZoomTarget(
  chart: Chart,
  rect: ZoomRect,
  paneWidthPx: number,
  paneHeightPx: number,
): ZoomTarget | null {
  const x1 = clamp(Math.min(rect.x1, rect.x2), 0, paneWidthPx);
  const x2 = clamp(Math.max(rect.x1, rect.x2), 0, paneWidthPx);
  const y1 = clamp(Math.min(rect.y1, rect.y2), 0, paneHeightPx);
  const y2 = clamp(Math.max(rect.y1, rect.y2), 0, paneHeightPx);
  if (x2 - x1 < ZOOM_MIN_DRAG_PX || y2 - y1 < ZOOM_MIN_DRAG_PX) {
    return null;
  }
  const data = chart.getDataList();
  if (data.length < 2) return null;
  const yMid = (y1 + y2) / 2;
  const pts = chart.convertFromPixel([
    { x: x1, y: yMid },
    { x: x2, y: yMid },
  ]);
  const list = Array.isArray(pts) ? pts : [pts];
  const t1 = list[0]?.timestamp;
  const t2 = list[1]?.timestamp;
  if (typeof t1 !== 'number' || typeof t2 !== 'number') return null;
  const lo = Math.min(t1, t2);
  const hi = Math.max(t1, t2);
  let fromIndex = -1;
  let toIndex = -1;
  for (let i = 0; i < data.length; i++) {
    const ts = data[i]?.timestamp;
    if (typeof ts !== 'number') continue;
    if (ts >= lo && fromIndex < 0) fromIndex = i;
    if (ts <= hi) toIndex = i;
  }
  if (fromIndex < 0 || toIndex < 0 || toIndex - fromIndex < 1) {
    return null;
  }
  const count = toIndex - fromIndex + 1;
  const n = data.length;
  // Exact fit (see header): barSpace for the window, diff for the
  // right edge. When the ideal space is out of range, clamp it and
  // re-centre the window instead of pinning its right edge.
  const idealSpace = paneWidthPx / (count - 0.5);
  const barSpace = clamp(idealSpace, BAR_SPACE_MIN, BAR_SPACE_MAX);
  const exact = barSpace === idealSpace;
  let diff: number;
  if (barSpace === idealSpace) {
    diff = toIndex - n + 0.5;
  } else {
    const visible = paneWidthPx / barSpace;
    const toExclusive = toIndex + 1 + (visible - count) / 2;
    diff = toExclusive - n - 0.5;
  }
  // Price range from the rect's y edges (top = high, bottom = low).
  const yPts = chart.convertFromPixel([
    { x: (x1 + x2) / 2, y: y1 },
    { x: (x1 + x2) / 2, y: y2 },
  ]);
  const yList = Array.isArray(yPts) ? yPts : [yPts];
  const vTop = yList[0]?.value;
  const vBottom = yList[1]?.value;
  if (typeof vTop !== 'number' || typeof vBottom !== 'number') {
    return null;
  }
  const priceFrom = Math.min(vTop, vBottom);
  const priceTo = Math.max(vTop, vBottom);
  if (!(priceTo > priceFrom)) return null;
  return {
    barSpace,
    offsetRightDistancePx: diff * barSpace,
    priceFrom,
    priceTo,
    fromIndex,
    toIndex,
    exact,
  };
}

/**
 * Apply a zoom target to the chart and verify the resulting visible
 * range. Returns the post-apply range ({from, to} as getVisibleRange
 * reports them: from inclusive, to exclusive). One correction pass
 * fixes a residual right-edge error by re-setting the offset — but
 * only when the fit was exact; a clamped (centred) zoom must keep
 * its computed offset, or the correction would un-centre it.
 */
export function applyZoomToRect(
  chart: Chart,
  target: ZoomTarget,
): { from: number; to: number } {
  chart.setBarSpace(target.barSpace);
  chart.setOffsetRightDistance(target.offsetRightDistancePx);
  let range = chart.getVisibleRange();
  const wantTo = target.toIndex + 1;
  if (target.exact && range.to !== wantTo) {
    const errBars = wantTo - range.to;
    chart.setOffsetRightDistance(
      target.offsetRightDistancePx + errBars * target.barSpace,
    );
    range = chart.getVisibleRange();
  }
  return { from: range.from, to: range.to };
}

// ---------------------------------------------------------------------
// Drag gesture (window capture, same pattern as Stage A's
// attachShiftMeasureGesture). Attached once; the press is only
// intercepted while zoom is armed, only when it starts on the chart
// canvas itself (inside the container), and only for the primary
// button. The press never reaches the library, so no pan, no overlay
// drag and no selection starts; the drag's own click is swallowed by
// the one-shot click guard (flag consumed by the window capture
// handler first, by Chart's handleContainerClick as fallback).
// The flag can never go stale: every new press clears it first,
// and a touch drag never arms it at all (see onUp) — a stale flag
// used to eat the next legitimate click (e.g. a toolbar button
// after a touch zoom drag). A press that never moves far enough is
// a plain click — the tool stays armed and the click proceeds
// normally.
// ---------------------------------------------------------------------

export interface ZoomDragHandlers {
  getContainer: () => HTMLElement | null;
  isArmed: () => boolean;
  /** Shared one-shot flag: set on a real drag release, consumed by
   *  the click guard (window capture) or Chart's click handler. */
  dragJustEndedRef: { current: boolean };
  /** Live rect for the overlay div (null to clear). */
  onRectChange: (rect: ZoomRect | null) => void;
  /** Called with the finished rect; return true if a zoom applied. */
  tryZoom: (rect: ZoomRect) => boolean;
  /** Called after a zoom applied (page clears the RangeBar
   *  highlight). Not called for a cancelled / too-small drag. */
  onZoomApplied: () => void;
}

export function attachZoomDragGesture(
  handlers: ZoomDragHandlers,
): () => void {
  let start: { x: number; y: number } | null = null;
  let startPointerType: string | null = null;
  let moved = false;
  let onMove: ((e: PointerEvent) => void) | null = null;
  let onUp: ((e: PointerEvent) => void) | null = null;

  const containerRectOf = (
    clientX: number,
    clientY: number,
  ): ZoomRect | null => {
    const container = handlers.getContainer();
    if (!container || !start) return null;
    const r = container.getBoundingClientRect();
    return {
      x1: start.x - r.left,
      y1: start.y - r.top,
      x2: clientX - r.left,
      y2: clientY - r.top,
    };
  };

  const onPointerDown = (e: PointerEvent): void => {
    // Any new press invalidates a stale click guard: the previous
    // drag's own click (if it was coming) already fired before
    // this press, so a flag still set here can only be stale — it
    // must never eat this press's click (e.g. a toolbar button
    // after a touch drag, whose compat click our preventDefault
    // suppressed — see onUp).
    handlers.dragJustEndedRef.current = false;
    if (!handlers.isArmed()) return;
    if (e.button !== 0) return;
    const container = handlers.getContainer();
    if (!container || !container.contains(e.target as Node)) return;
    start = { x: e.clientX, y: e.clientY };
    startPointerType = e.pointerType;
    moved = false;
    e.stopPropagation();
    e.preventDefault();
    onMove = (ev: PointerEvent): void => {
      if (!start) return;
      ev.preventDefault();
      const rect = containerRectOf(ev.clientX, ev.clientY);
      if (!rect) return;
      if (
        Math.abs(rect.x2 - rect.x1) >= ZOOM_MIN_DRAG_PX ||
        Math.abs(rect.y2 - rect.y1) >= ZOOM_MIN_DRAG_PX
      ) {
        moved = true;
      }
      handlers.onRectChange(rect);
    };
    onUp = (ev: PointerEvent): void => {
      if (onMove) window.removeEventListener('pointermove', onMove, true);
      if (onUp) {
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onUp, true);
      }
      const rect = containerRectOf(ev.clientX, ev.clientY);
      const wasDrag = moved;
      const pointerType = startPointerType;
      start = null;
      startPointerType = null;
      moved = false;
      onMove = null;
      onUp = null;
      handlers.onRectChange(null);
      if (!rect || !wasDrag) return;
      // The drag's own click must be swallowed (it would otherwise
      // select / deselect under the release point). Mouse and pen
      // DO fire that click after pointerup, so arm the one-shot
      // guard for them. Touch does NOT: our preventDefault on the
      // touch pointerdown suppresses the compat click entirely, so
      // there is nothing to swallow — arming the guard would leave
      // a stale flag that eats the next legitimate click instead
      // (verified: a toolbar button click after a touch zoom drag
      // was swallowed until this fix).
      if (pointerType !== 'touch') {
        handlers.dragJustEndedRef.current = true;
      }
      if (handlers.tryZoom(rect)) {
        handlers.onZoomApplied();
      }
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
  };

  const onClick = (e: MouseEvent): void => {
    if (!handlers.dragJustEndedRef.current) return;
    handlers.dragJustEndedRef.current = false;
    e.stopPropagation();
    e.preventDefault();
  };

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('click', onClick, true);
  return () => {
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('click', onClick, true);
    if (onMove) window.removeEventListener('pointermove', onMove, true);
    if (onUp) {
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
    }
  };
}
