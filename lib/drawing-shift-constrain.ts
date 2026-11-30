/**
 * lib/drawing-shift-constrain.ts — Shift angle constraint for 2-point line tools
 * (TV Parity pass, Stage A).
 *
 * TradingView constrains a 2-point line to horizontal / vertical / 45°
 * while Shift is held during the draw (and on release after a drag).
 * The constraint runs on the live preview points, mutated in place —
 * the same pattern as applyPositionPreviewNormalize: NEVER
 * overrideOverlay points during a draw (OverlayImp.override sets
 * currentStep FINISHED, which ends the draw on the first preview
 * frame). The library only writes points[currentStep - 1] on the next
 * mousemove, so the constrained point survives it; the next onDrawing
 * re-constrains after each new preview point (one frame of lag, same
 * pattern as the P2 weak-magnet gate).
 *
 * Pixel math uses chart.convertToPixel / convertFromPixel with no
 * filter (pane-relative, same as the P2 gate): both points share the
 * pane, so the angle is computed in one consistent space.
 */
import type { Chart, Overlay } from 'klinecharts';

/** 2-point line tools whose angle Shift constrains. Horizontal /
 *  vertical variants are already axis-locked and priceLine is a
 *  single point, so they are not listed. Stage E extends the
 *  constraint to the channel tools' first segment
 *  (parallelStraightLine / priceChannelLine are 3-point, fibChannel
 *  is 2-point; applyShiftConstrain only ever moves p1 around p0). */
export function isConstrainableTool(tool: string): boolean {
  return (
    tool === 'segment' ||
    tool === 'straightLine' ||
    tool === 'rayLine' ||
    tool === 'arrow' ||
    // Stage G: the two-point line tools constrain like a trend line.
    tool === 'infoLine' ||
    tool === 'trendAngle' ||
    tool === 'parallelStraightLine' ||
    tool === 'priceChannelLine' ||
    tool === 'fibChannel'
  );
}

/**
 * Stage G: two-point rect tools whose bounding box Shift constrains
 * to a square, like the rectangle. The range tools share the
 * rectangle's geometry, so they share its Shift behaviour.
 */
export function isShapeConstrainableTool(tool: string): boolean {
  return (
    tool === 'rectangle' ||
    tool === 'ellipse' ||
    tool === 'priceRange' ||
    tool === 'dateRange' ||
    tool === 'datePriceRange'
  );
}

const SNAP_STEP_RAD = Math.PI / 4;

/** Snap an angle (radians, screen coords, y down) to the nearest 45°. */
function snapAngle(rad: number): number {
  return Math.round(rad / SNAP_STEP_RAD) * SNAP_STEP_RAD;
}

type XY = { x: number; y: number };

function toPixels(
  chart: Chart,
  pts: Array<{ timestamp: number; value: number }>,
): XY[] | null {
  const raw = chart.convertToPixel(
    pts.map((p) => ({ timestamp: p.timestamp, value: p.value })),
  );
  const arr = (Array.isArray(raw) ? raw : [raw]) as Array<Partial<XY>>;
  if (arr.length !== pts.length) return null;
  const out: XY[] = [];
  for (const c of arr) {
    if (typeof c?.x !== 'number' || typeof c?.y !== 'number') return null;
    out.push({ x: c.x, y: c.y });
  }
  return out;
}

function fromPixels(
  chart: Chart,
  coords: XY[],
): Array<{ timestamp: number; value: number }> | null {
  const raw = chart.convertFromPixel(coords);
  const arr = (Array.isArray(raw) ? raw : [raw]) as Array<{
    timestamp?: number;
    value?: number;
  }>;
  if (arr.length !== coords.length) return null;
  const out: Array<{ timestamp: number; value: number }> = [];
  for (const p of arr) {
    if (typeof p?.timestamp !== 'number' || typeof p?.value !== 'number')
      return null;
    out.push({ timestamp: p.timestamp, value: p.value });
  }
  return out;
}

/** Constrain p1's angle around p0 to the nearest 45° multiple, in pixels. */
function constrainAround(
  chart: Chart,
  fixed: { timestamp: number; value: number },
  moved: { timestamp: number; value: number },
): { timestamp: number; value: number } | null {
  const px = toPixels(chart, [fixed, moved]);
  if (!px) return null;
  const dx = px[1].x - px[0].x;
  const dy = px[1].y - px[0].y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;
  const angle = snapAngle(Math.atan2(dy, dx));
  const next = fromPixels(chart, [
    {
      x: px[0].x + len * Math.cos(angle),
      y: px[0].y + len * Math.sin(angle),
    },
  ]);
  return next?.[0] ?? null;
}

/**
 * Live-draw hook: constrain the preview point of a 2-point line to
 * horizontal / vertical / 45° around the anchor. Mutates
 * overlay.points in place; no-op when the tool is not constrainable
 * or the preview has fewer than 2 usable points.
 */
export function applyShiftConstrain(chart: Chart, overlay: Overlay): void {
  if (!isConstrainableTool(overlay.name)) return;
  const pts = overlay.points;
  if (pts.length < 2) return;
  const p0 = pts[0];
  const p1 = pts[1];
  if (
    p0?.timestamp === undefined ||
    p0?.value === undefined ||
    p1?.timestamp === undefined ||
    p1?.value === undefined
  ) {
    return;
  }
  const next = constrainAround(
    chart,
    { timestamp: p0.timestamp, value: p0.value },
    { timestamp: p1.timestamp, value: p1.value },
  );
  if (!next) return;
  p1.timestamp = next.timestamp;
  p1.value = next.value;
}

/**
 * Stage E: Shift while drawing a rectangle / ellipse constrains the
 * bounding box to a square (rectangle) / circle (ellipse). Stage G:
 * the range tools (priceRange / dateRange / datePriceRange) share
 * the rectangle's square constrain. Same pattern as
 * applyShiftConstrain: mutate the preview point in place (p1 around
 * the p0 anchor), in pixels, keeping the drag direction: the side
 * is the larger of |dx| / |dy|, with each sign preserved. No-op for
 * other tools, fewer than 2 usable points, or a zero-size preview.
 */
export function applyShiftShapeConstrain(
  chart: Chart,
  overlay: Overlay,
): void {
  if (!isShapeConstrainableTool(overlay.name)) return;
  const pts = overlay.points;
  if (pts.length < 2) return;
  const p0 = pts[0];
  const p1 = pts[1];
  if (
    p0?.timestamp === undefined ||
    p0?.value === undefined ||
    p1?.timestamp === undefined ||
    p1?.value === undefined
  ) {
    return;
  }
  const px = toPixels(chart, [
    { timestamp: p0.timestamp, value: p0.value },
    { timestamp: p1.timestamp, value: p1.value },
  ]);
  if (!px) return;
  const dx = px[1].x - px[0].x;
  const dy = px[1].y - px[0].y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  if (side < 1) return;
  const next = fromPixels(chart, [
    {
      x: px[0].x + Math.sign(dx) * side,
      y: px[0].y + Math.sign(dy) * side,
    },
  ]);
  if (!next) return;
  p1.timestamp = next[0].timestamp;
  p1.value = next[0].value;
}

export type SavedPoint = { timestamp?: number; value?: number };

/**
 * Move-end hook: constrain a finished 2-point line drag. `before` is
 * the pre-drag snapshot's points, `after` the live points (mutated in
 * place when the constraint applies). Anchor drags (exactly one point
 * changed) constrain the moved point around the fixed one; whole
 * drags (both points moved by the same delta) constrain the drag
 * direction. Returns true when `after` was changed. The caller writes
 * the result back with overrideOverlay and includes it in the history
 * comparison, so one undo step covers the constrained move.
 */
export function applyShiftConstrainOnMoveEnd(
  chart: Chart,
  tool: string,
  before: SavedPoint[],
  after: SavedPoint[],
): boolean {
  if (!isConstrainableTool(tool)) return false;
  if (before.length !== 2 || after.length !== 2) return false;
  const b0 = before[0];
  const b1 = before[1];
  const a0 = after[0];
  const a1 = after[1];
  if (
    b0?.timestamp === undefined ||
    b0?.value === undefined ||
    b1?.timestamp === undefined ||
    b1?.value === undefined ||
    a0?.timestamp === undefined ||
    a0?.value === undefined ||
    a1?.timestamp === undefined ||
    a1?.value === undefined
  ) {
    return false;
  }
  const changed0 =
    a0.timestamp !== b0.timestamp || a0.value !== b0.value;
  const changed1 =
    a1.timestamp !== b1.timestamp || a1.value !== b1.value;
  if (!changed0 && !changed1) return false;
  if (changed0 !== changed1) {
    // Anchor drag: constrain the moved point around the fixed one.
    const fixed = changed0 ? a1 : a0;
    const moved = changed0 ? a0 : a1;
    if (
      fixed.timestamp === undefined ||
      fixed.value === undefined ||
      moved.timestamp === undefined ||
      moved.value === undefined
    ) {
      return false;
    }
    const next = constrainAround(
      chart,
      { timestamp: fixed.timestamp, value: fixed.value },
      { timestamp: moved.timestamp, value: moved.value },
    );
    if (!next) return false;
    if (next.timestamp === moved.timestamp && next.value === moved.value)
      return false;
    moved.timestamp = next.timestamp;
    moved.value = next.value;
    return true;
  }
  // Whole drag: constrain the translation direction, keep its length.
  const pxBefore = toPixels(chart, [
    { timestamp: b0.timestamp, value: b0.value },
    { timestamp: b1.timestamp, value: b1.value },
  ]);
  const pxAfter = toPixels(chart, [
    { timestamp: a0.timestamp, value: a0.value },
    { timestamp: a1.timestamp, value: a1.value },
  ]);
  if (!pxBefore || !pxAfter) return false;
  const dx = pxAfter[0].x - pxBefore[0].x;
  const dy = pxAfter[0].y - pxBefore[0].y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return false;
  const angle = snapAngle(Math.atan2(dy, dx));
  const ndx = len * Math.cos(angle);
  const ndy = len * Math.sin(angle);
  if (Math.abs(ndx - dx) < 0.5 && Math.abs(ndy - dy) < 0.5) return false;
  const next = fromPixels(chart, [
    { x: pxBefore[0].x + ndx, y: pxBefore[0].y + ndy },
    { x: pxBefore[1].x + ndx, y: pxBefore[1].y + ndy },
  ]);
  if (!next) return false;
  a0.timestamp = next[0].timestamp;
  a0.value = next[0].value;
  a1.timestamp = next[1].timestamp;
  a1.value = next[1].value;
  return true;
}
