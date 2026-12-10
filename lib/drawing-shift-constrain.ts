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
 * pattern as the magnet live-mode sync).
 *
 * Pixel math uses chart.convertToPixel / convertFromPixel with no
 * filter (pane-relative, same as the magnet gate): both points share the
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

/** Constrain `moved` around `fixed` to a square in pixels: the side
 * is the larger of |dx| / |dy|, with each sign preserved — the
 * draw-time applyShiftShapeConstrain rule. Returns the constrained
 * point, or null when it cannot be computed or is degenerate. */
function constrainSquareAround(
  chart: Chart,
  fixed: { timestamp: number; value: number },
  moved: { timestamp: number; value: number },
): { timestamp: number; value: number } | null {
  const px = toPixels(chart, [fixed, moved]);
  if (!px) return null;
  const dx = px[1].x - px[0].x;
  const dy = px[1].y - px[0].y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  if (side < 1) return null;
  const next = fromPixels(chart, [
    {
      x: px[0].x + Math.sign(dx) * side,
      y: px[0].y + Math.sign(dy) * side,
    },
  ]);
  return next?.[0] ?? null;
}

/** Re-derive a rectangle's four edge midpoints (after[2..5]) from
 * its two diagonal corners (after[0]/after[1]), in place. Same
 * layout as normalizeRectanglePoints (chart-theme): top / right /
 * bottom / left. No-op when the corners are unusable or the array
 * is short. */
function rewriteRectangleMidpoints(after: SavedPoint[]): void {
  if (after.length < 6) return;
  const p0 = after[0];
  const p1 = after[1];
  if (
    p0?.timestamp === undefined ||
    p0?.value === undefined ||
    p1?.timestamp === undefined ||
    p1?.value === undefined
  ) {
    return;
  }
  const leftTs = Math.min(p0.timestamp, p1.timestamp);
  const rightTs = Math.max(p0.timestamp, p1.timestamp);
  const topVal = Math.max(p0.value, p1.value);
  const botVal = Math.min(p0.value, p1.value);
  const midTs = (leftTs + rightTs) / 2;
  const midVal = (topVal + botVal) / 2;
  after[2] = { timestamp: midTs, value: topVal };
  after[3] = { timestamp: rightTs, value: midVal };
  after[4] = { timestamp: midTs, value: botVal };
  after[5] = { timestamp: leftTs, value: midVal };
}

/**
 * Midpoint + Shift rule (rectangle only). The dragged dimension
 * leads: its new extent is taken from the dragged midpoint's live
 * position, the other dimension follows to the same pixel size,
 * the opposite edge stays fixed, and the following dimension
 * adjusts symmetrically around the box centre. E.g. a top-midpoint
 * drag sets the height; the width follows to equal it, the
 * left/right edges move symmetrically around the centre x, the
 * bottom edge does not move. The dragged edge's position is read
 * from the live midpoint point (after[pointIndex]) rather than from
 * the corners, so the rule still holds when the drag inverts the
 * box. Pixel math (same space as the draw-time constrain); the
 * timestamps come back through fromPixels, so they snap to whole
 * candles and the final box may be a few px off square — the same
 * approximation the draw-time rule already carries. Returns true
 * when `after` changed.
 */
function constrainMidpointDrag(
  chart: Chart,
  before: SavedPoint[],
  after: SavedPoint[],
  pointIndex: number,
): boolean {
  const b0 = before[0];
  const b1 = before[1];
  const mid = after[pointIndex];
  if (
    b0?.timestamp === undefined ||
    b0?.value === undefined ||
    b1?.timestamp === undefined ||
    b1?.value === undefined ||
    mid?.timestamp === undefined ||
    mid?.value === undefined
  ) {
    return false;
  }
  const pxBefore = toPixels(chart, [
    { timestamp: b0.timestamp, value: b0.value },
    { timestamp: b1.timestamp, value: b1.value },
  ]);
  const pxMid = toPixels(chart, [
    { timestamp: mid.timestamp, value: mid.value },
  ]);
  if (!pxBefore || !pxMid) return false;
  const leftXb = Math.min(pxBefore[0].x, pxBefore[1].x);
  const rightXb = Math.max(pxBefore[0].x, pxBefore[1].x);
  const topYb = Math.min(pxBefore[0].y, pxBefore[1].y);
  const botYb = Math.max(pxBefore[0].y, pxBefore[1].y);
  let newLeftX = leftXb;
  let newRightX = rightXb;
  let newTopY = topYb;
  let newBotY = botYb;
  if (pointIndex === 2) {
    // Top edge dragged: height leads, width follows, bottom fixed.
    const heightPx = Math.abs(pxMid[0].y - botYb);
    if (heightPx < 1) return false;
    const cx = (leftXb + rightXb) / 2;
    newTopY = pxMid[0].y;
    newBotY = botYb;
    newLeftX = cx - heightPx / 2;
    newRightX = cx + heightPx / 2;
  } else if (pointIndex === 4) {
    // Bottom edge dragged: height leads, width follows, top fixed.
    const heightPx = Math.abs(pxMid[0].y - topYb);
    if (heightPx < 1) return false;
    const cx = (leftXb + rightXb) / 2;
    newTopY = topYb;
    newBotY = pxMid[0].y;
    newLeftX = cx - heightPx / 2;
    newRightX = cx + heightPx / 2;
  } else if (pointIndex === 3) {
    // Right edge dragged: width leads, height follows, left fixed.
    const widthPx = Math.abs(pxMid[0].x - leftXb);
    if (widthPx < 1) return false;
    const cy = (topYb + botYb) / 2;
    newLeftX = leftXb;
    newRightX = pxMid[0].x;
    newTopY = cy - widthPx / 2;
    newBotY = cy + widthPx / 2;
  } else if (pointIndex === 5) {
    // Left edge dragged: width leads, height follows, right fixed.
    const widthPx = Math.abs(pxMid[0].x - rightXb);
    if (widthPx < 1) return false;
    const cy = (topYb + botYb) / 2;
    newLeftX = pxMid[0].x;
    newRightX = rightXb;
    newTopY = cy - widthPx / 2;
    newBotY = cy + widthPx / 2;
  } else {
    return false;
  }
  // Write the four corners back onto the two stored diagonal
  // points, keeping each stored corner's role (left/right,
  // top/bottom) from before the drag. Ties fall to p0 so the two
  // stored corners always stay diagonal opposites.
  const left0 =
    pxBefore[0].x < pxBefore[1].x
      ? true
      : pxBefore[0].x > pxBefore[1].x
        ? false
        : true;
  const top0 =
    pxBefore[0].y < pxBefore[1].y
      ? true
      : pxBefore[0].y > pxBefore[1].y
        ? false
        : true;
  const roles = [
    { left: left0, top: top0 },
    { left: !left0, top: !top0 },
  ];
  const next = fromPixels(chart, [
    {
      x: roles[0].left ? newLeftX : newRightX,
      y: roles[0].top ? newTopY : newBotY,
    },
    {
      x: roles[1].left ? newLeftX : newRightX,
      y: roles[1].top ? newTopY : newBotY,
    },
  ]);
  if (!next) return false;
  const a0 = after[0];
  const a1 = after[1];
  if (
    next[0].timestamp === a0?.timestamp &&
    next[0].value === a0?.value &&
    next[1].timestamp === a1?.timestamp &&
    next[1].value === a1?.value
  ) {
    return false;
  }
  if (a0 === undefined || a1 === undefined) return false;
  a0.timestamp = next[0].timestamp;
  a0.value = next[0].value;
  a1.timestamp = next[1].timestamp;
  a1.value = next[1].value;
  rewriteRectangleMidpoints(after);
  return true;
}

/**
 * Derived corner (rectangle only, pointIndex 6 top / 7 bottom) from
 * the two stored diagonal corners. The derived top corner sits on
 * the side the stored top corner is NOT on, same for the bottom
 * (the chart-theme rectangleControlPoint rule, duplicated here —
 * this file stays standalone). Ties fall to a0 so the two derived
 * corners always stay diagonal opposites.
 */
function derivedCorner(
  a0: SavedPoint,
  a1: SavedPoint,
  which: 'top' | 'bottom',
): { timestamp: number; value: number } | null {
  if (
    a0.timestamp === undefined ||
    a0.value === undefined ||
    a1.timestamp === undefined ||
    a1.value === undefined
  ) {
    return null;
  }
  const leftTs = Math.min(a0.timestamp, a1.timestamp);
  const rightTs = Math.max(a0.timestamp, a1.timestamp);
  const topVal = Math.max(a0.value, a1.value);
  const botVal = Math.min(a0.value, a1.value);
  const edgeVal = which === 'top' ? topVal : botVal;
  const storedIsLeft =
    a0.value === edgeVal
      ? a0.timestamp === leftTs
      : a1.timestamp === leftTs;
  return {
    timestamp: storedIsLeft ? rightTs : leftTs,
    value: edgeVal,
  };
}

/**
 * Derived-corner + Shift rule (rectangle only). The dragged corner
 * (6 top, 7 bottom) is squared around its diagonal opposite (the
 * other derived corner) with the same draw-time rule as a stored
 * corner, then the stored diagonal is rebuilt from the new edges
 * using before's orientation — the same rebuild
 * computeRectanglePoints does for the live drag. Returns true when
 * `after` changed.
 */
function constrainDerivedCornerDrag(
  chart: Chart,
  before: SavedPoint[],
  after: SavedPoint[],
  pointIndex: number,
): boolean {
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
  const dragged = derivedCorner(
    a0,
    a1,
    pointIndex === 6 ? 'top' : 'bottom',
  );
  const opposite = derivedCorner(
    a0,
    a1,
    pointIndex === 6 ? 'bottom' : 'top',
  );
  if (dragged === null || opposite === null) return false;
  const next = constrainSquareAround(chart, opposite, dragged);
  if (next === null) return false;
  const leftTs = Math.min(next.timestamp, opposite.timestamp);
  const rightTs = Math.max(next.timestamp, opposite.timestamp);
  const topVal = Math.max(next.value, opposite.value);
  const botVal = Math.min(next.value, opposite.value);
  const p0IsLeft = b0.timestamp <= b1.timestamp;
  const p0IsTop = b0.value >= b1.value;
  const n0 = {
    timestamp: p0IsLeft ? leftTs : rightTs,
    value: p0IsTop ? topVal : botVal,
  };
  const n1 = {
    timestamp: p0IsLeft ? rightTs : leftTs,
    value: p0IsTop ? botVal : topVal,
  };
  if (
    n0.timestamp === a0.timestamp &&
    n0.value === a0.value &&
    n1.timestamp === a1.timestamp &&
    n1.value === a1.value
  ) {
    return false;
  }
  a0.timestamp = n0.timestamp;
  a0.value = n0.value;
  a1.timestamp = n1.timestamp;
  a1.value = n1.value;
  rewriteRectangleMidpoints(after);
  return true;
}

/**
 * Move-end hook: constrain a finished shape drag (rectangle /
 * ellipse / range tools — the isShapeConstrainableTool family).
 * `before` is the pre-drag snapshot's points, `after` the live
 * points (mutated in place when the constraint applies), and
 * `pointIndex` is the dragged control-point index (null for a body
 * drag, or for tools whose press never records one). Returns true
 * when `after` was changed. The caller writes the result back with
 * overrideOverlay and includes it in the history comparison, so one
 * undo step covers the constrained move.
 *
 * Corner drags (pointIndex 0/1, or exactly one corner changed when
 * the index is unknown) constrain the moved corner around the fixed
 * opposite corner to a square — the draw-time rule
 * (applyShiftShapeConstrain): side = max(|dx|, |dy|), sign
 * preserved. A body drag (both corners moved by the same delta)
 * never changes the shape, so there is nothing to constrain.
 * Derived-corner drags (rectangle only, 6/7) use the same square
 * rule around their diagonal opposite (constrainDerivedCornerDrag).
 *
 * Midpoint drags (rectangle only, pointIndex 2..5) use the
 * midpoint rule (constrainMidpointDrag): the dragged dimension
 * leads, the other follows proportionally, the opposite edge stays
 * fixed, and the other dimension adjusts symmetrically around the
 * box centre. The corner-only before/after cannot tell a midpoint
 * drag from a corner drag (both change exactly one stored diagonal
 * corner — the other corner of the dragged edge is derived), which
 * is why the index is a parameter instead of being inferred.
 */
export function applyShiftShapeConstrainOnMoveEnd(
  chart: Chart,
  tool: string,
  before: SavedPoint[],
  after: SavedPoint[],
  pointIndex: number | null,
): boolean {
  if (!isShapeConstrainableTool(tool)) return false;
  if (before.length < 2 || after.length < 2) return false;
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
  // Midpoint drags (rectangle only): the dragged dimension leads.
  if (pointIndex !== null && pointIndex >= 2 && pointIndex <= 5) {
    if (tool !== 'rectangle' || after.length < 6) return false;
    return constrainMidpointDrag(chart, before, after, pointIndex);
  }
  // Derived-corner drags (rectangle only, 6/7): square around the
  // diagonal opposite, like a stored corner. Must come before the
  // corner branch below: both stored corners change on a derived
  // drag, so its inference (exactly one corner changed) would
  // return false.
  if (pointIndex === 6 || pointIndex === 7) {
    if (tool !== 'rectangle' || after.length < 6) return false;
    return constrainDerivedCornerDrag(chart, before, after, pointIndex);
  }
  // Corner / anchor drags. The moved corner is the recorded index
  // when known; otherwise it is inferred from which stored corner
  // changed (a body drag changes both by the same delta, so it is
  // left alone — a whole drag never changes the shape).
  let movedIndex: number | null = null;
  if (pointIndex === 0 || pointIndex === 1) {
    movedIndex = pointIndex;
  } else {
    const changed0 =
      a0.timestamp !== b0.timestamp || a0.value !== b0.value;
    const changed1 =
      a1.timestamp !== b1.timestamp || a1.value !== b1.value;
    if (!changed0 && !changed1) return false;
    if (changed0 === changed1) return false;
    movedIndex = changed0 ? 0 : 1;
  }
  const fixed = movedIndex === 0 ? a1 : a0;
  const moved = movedIndex === 0 ? a0 : a1;
  if (
    fixed.timestamp === undefined ||
    fixed.value === undefined ||
    moved.timestamp === undefined ||
    moved.value === undefined
  ) {
    return false;
  }
  const next = constrainSquareAround(
    chart,
    { timestamp: fixed.timestamp, value: fixed.value },
    { timestamp: moved.timestamp, value: moved.value },
  );
  if (!next) return false;
  if (next.timestamp === moved.timestamp && next.value === moved.value) {
    return false;
  }
  moved.timestamp = next.timestamp;
  moved.value = next.value;
  if (tool === 'rectangle' && after.length >= 6) {
    rewriteRectangleMidpoints(after);
  }
  return true;
}
