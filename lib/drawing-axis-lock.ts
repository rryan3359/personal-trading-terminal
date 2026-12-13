/**
 * lib/drawing-axis-lock.ts — Shift axis lock + multi-drag delta helpers
 * (TV Parity pass, Stage E, items 5 + 7).
 *
 * Pure functions, no chart access: the controller owns the live
 * overlay reads / writes and calls these per onPressedMoving frame.
 *
 * Axis convention: 'x' = horizontal movement (timestamps change,
 * values stay at the pre-drag snapshot); 'y' = vertical movement
 * (values change, timestamps stay). The dominant axis is decided
 * from the pointer displacement in pixels, once per drag (the
 * controller stores it in axisLockRef); a tie goes horizontal.
 */

export type AxisLock = 'x' | 'y';

export type DragPoint = { timestamp?: number; value?: number };

/** Dominant axis of a pixel displacement. */
export function dominantAxis(dxPx: number, dyPx: number): AxisLock {
  return Math.abs(dxPx) >= Math.abs(dyPx) ? 'x' : 'y';
}

/**
 * Lock a dragged overlay's live points to one axis: keep the
 * after-points' component along the axis, restore the snapshot's
 * component across it. Returns fresh point objects (never mutates
 * either input: the library owns the live array, the snapshot is
 * shared with the history manager).
 */
export function lockPointsToAxis(
  before: DragPoint[],
  after: DragPoint[],
  axis: AxisLock,
): DragPoint[] {
  return after.map((p, i) => {
    const b = before[i];
    if (!b) return { ...p };
    if (axis === 'x') {
      return {
        timestamp: p.timestamp ?? b.timestamp,
        value: b.value,
      };
    }
    return {
      timestamp: b.timestamp,
      value: p.value ?? b.value,
    };
  });
}

/**
 * Shift every point by the same time / price delta. Points missing a
 * component keep it missing (a live point dragged past the loaded
 * data can lose its timestamp; the shift must not invent one).
 */
export function shiftPoints(
  points: DragPoint[],
  dtMs: number,
  dv: number,
): DragPoint[] {
  return points.map((p) => ({
    ...(p.timestamp !== undefined
      ? { timestamp: p.timestamp + dtMs }
      : {}),
    ...(p.value !== undefined ? { value: p.value + dv } : {}),
  }));
}

/**
 * The whole-drag delta between a snapshot's points and the live
 * points: first point pair with both timestamps defined wins
 * (timestamps are continuous/sub-bar since 2026-12-13, so the
 * delta is the exact cursor displacement). Returns null when no pair can
 * supply it (e.g. the drag ran past the loaded data and the live
 * points lost their timestamps); the caller skips the frame.
 */
export function computeDragDelta(
  before: DragPoint[],
  after: DragPoint[],
): { dtMs: number; dv: number } | null {
  const n = Math.min(before.length, after.length);
  for (let i = 0; i < n; i++) {
    const b = before[i];
    const a = after[i];
    if (
      b?.timestamp !== undefined &&
      a?.timestamp !== undefined &&
      b?.value !== undefined &&
      a?.value !== undefined
    ) {
      return { dtMs: a.timestamp - b.timestamp, dv: a.value - b.value };
    }
  }
  return null;
}
