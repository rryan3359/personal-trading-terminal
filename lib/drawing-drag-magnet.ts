/**
 * lib/drawing-drag-magnet.ts — Drag-time magnet.
 *
 * Single magnet (2026-12-10, Ryan's decision): one on/off magnet,
 * no weak/strong split. Snap target is the OHLC price nearest the
 * raw cursor value across the visible candles plus a margin
 * (nearestOhlcToValue; visible pool added 2026-12-12, see below);
 * the snap distance is a single 24px (the old strong drag gate's
 * enter distance). No hysteresis: the gate is a pure distance
 * test, evaluated fresh every frame. The old weak (8/10px) and
 * strong (24/26px) gate pairs and their hysteresis are deleted.
 *
 * History: before the single magnet, the magnet only worked while
 * drawing; P4 switches a dragged overlay's mode to 'normal' at
 * press start (audit R4 — a weak magnet once drifted the drag
 * anchor 18px in y), so a drag never snapped to OHLC, and
 * position tools recompute from the raw cursor and never snapped
 * either. TradingView's magnet applies to every movable element,
 * drags included. The shape is a distance gate:
 *
 * - Non-position control-point drags: the gate flips the overlay's
 *   mode between 'strong_magnet' and 'normal' once per mousemove
 *   (stepDragMagnet) — this only matters for tools whose live
 *   value the app does not override (measure); ray anchor,
 *   generic control points and position drags all override the
 *   live value themselves from nearestOhlcToValue. The library
 *   already moved the points for the current event with the mode
 *   the previous step set, so the flip takes effect on the NEXT
 *   move. The press anchor is re-anchored to the raw press point
 *   at press start (controller), so a snapped anchor can never
 *   shift the drag (the R4 drift). At release the controller
 *   evaluates the gate once more at the release cursor
 *   (dragMagnetReleaseTarget) and snaps the final geometry when
 *   the release is in the zone — without that, a drag that
 *   releases within one frame of entering the zone would end raw.
 *   The Item 4 compensation is skipped when the release snap
 *   applies (it would rebuild from the raw press -> release
 *   delta and undo the snap); when the release is outside the
 *   zone the compensation runs as before and the final geometry
 *   is raw.
 * - Position control-point drags (entry / target / stop lines):
 *   the library's move is discarded and computePoints rebuilds
 *   from the cursor every frame, so the cursor value itself is
 *   snapped (snapDragMagnetCursor) before computePoints.
 * - Body drags (whole-overlay translate, position included):
 *   the object translates rigidly by the raw press -> cursor
 *   delta plus a snap shift (bodyDragSnapShift): when the raw
 *   cursor value is within 24px of its nearest OHLC (visible
 *   pool, same target as every other drag snap), the whole
 *   object shifts by (OHLC - raw cursor value), so the grabbed
 *   point lands on the OHLC exactly as a drawn / control point
 *   would. Added 2026-12-12 (Ryan: objects only interacted with
 *   the magnet when first drawn; dragging them afterward had no
 *   magnet effect — body drags were magnet-free by the old spec).
 *
 * Sticky target (2026-12-12 follow-up, Ryan's video after the
 * body-drag fix: "still the same"): re-picking the nearest OHLC
 * every frame gives no dwell — with ~500 loaded candles the
 * nearest OHLC to any raw value is only a few price units away,
 * so the snapped value tracks the cursor almost 1:1 and the
 * magnet is invisible, unlike drawing (library strong snap to
 * the cursor candle's OHLC sticks to a visible level). Every
 * drag path therefore carries a StickyMagnet state for the
 * duration of one drag: once engaged on an OHLC, that OHLC
 * stays the target while the cursor remains within 24px of it;
 * only when the cursor leaves that zone is a new nearest OHLC
 * picked (and then stuck to in turn). The dragged point visibly
 * dwells on each level, then steps to the next — the same feel
 * as the draw snap.
 *
 * Visible pool (2026-12-12, Ryan after the sticky fix: "still
 * weird, can't say why"; discussed with Codex): sticky dwell
 * levels picked from all ~500 loaded candles are arbitrary
 * old-candle OHLC values — invisible levels Ryan cannot relate
 * to (live check of his scenario dwelled at 47441.15 /
 * 47510.12 / 47578.51, none of them the visible high 47427.19
 * he was aiming at), while drawing sticks to a visible level.
 * Drag snap targets therefore come from the candles in the
 * chart's visible time range plus a margin of 25% of the
 * visible bar count on each side (visiblePoolBounds), applied
 * to every drag path via nearestOhlcToValue. Sticky retention
 * holds the target by value until the cursor leaves the 24px
 * gate, so a level cannot vanish mid-drag; the margin keeps
 * just-off-screen levels reachable.
 *
 * Draws use the library's own strong snap (overlay mode
 * 'strong_magnet' while the magnet is on): a point being placed
 * wants a hard snap to the cursor candle's OHLC. The draw path
 * never calls this gate.
 */
import type { Chart, KLineData, OverlayMode } from 'klinecharts';

/**
 * Single magnet snap distance: engage within 24px of the nearest
 * OHLC (the old strong drag gate's enter distance). No exit
 * threshold, no hysteresis — the gate is a pure distance test,
 * evaluated fresh every frame. The old weak (8px enter / 10px
 * exit) and strong (24px enter / 26px exit) pairs are deleted
 * with the weak/strong split (2026-12-10).
 */
export const MAGNET_SNAP_PX = 24;

export interface DragMagnetTarget {
  /** Nearest OHLC value of the cursor's candle. */
  ohlc: number;
  /** Pane-px distance from the cursor to that OHLC. */
  distPx: number;
}

/**
 * Candle lookup by exact bar timestamp. The data list is sorted
 * ascending, so this is a binary search — cheap enough to run per
 * mousemove without a snapshot cache (live ticks rewrite the last
 * candle's OHLC, so a press-time snapshot would go stale mid-drag).
 * Null when the timestamp is not a loaded bar.
 */
export function dragMagnetCandle(
  chart: Chart,
  timestamp: number,
): KLineData | null {
  const list = chart.getDataList() ?? [];
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = list[mid]?.timestamp;
    if (t === undefined) return null;
    if (t === timestamp) return list[mid] ?? null;
    if (t < timestamp) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/**
 * Shared OHLC geometry: the nearest OHLC of a candle to a
 * pane-relative cursor Y, its px distance, and whether the cursor
 * sits inside the candle's [low, high] range. Used by the drag
 * gate (dragMagnetTarget) and the draw-preview snap
 * (snapDrawPoint, via the cursor candle). convertToPixel /
 * cursor Y share the pane-relative system (both default
 * absolute=false). Null when no OHLC converts (off-chart candle).
 * The high/low px comparison is orientation-proof (min/max), so a
 * reversed y-axis is safe. Ties on distance keep the first OHLC
 * in [open, high, low, close] order (strict <).
 */
export function magnetOhlcGeometry(
  chart: Chart,
  candle: { open: number; high: number; low: number; close: number },
  timestamp: number,
  cursorY: number,
): { ohlc: number; distPx: number; inRange: boolean } | null {
  const ohlc = [candle.open, candle.high, candle.low, candle.close];
  let best: number | null = null;
  let distPx = Infinity;
  let highPx: number | undefined;
  let lowPx: number | undefined;
  // One batched conversion for all four OHLC values (2026-12-12
  // drag-lag profile: this runs on every control-point / draw
  // move; four separate convertToPixel calls were pure overhead).
  const px = chart.convertToPixel(
    ohlc.map((value) => ({ timestamp, value })),
  );
  const pixels = Array.isArray(px) ? px : [px];
  for (let i = 0; i < ohlc.length; i++) {
    const v = ohlc[i] as number;
    const p = pixels[i];
    if (typeof p?.y !== 'number') continue;
    const d = Math.abs(p.y - cursorY);
    if (d < distPx) {
      distPx = d;
      best = v;
    }
    if (v === candle.high) highPx = p.y;
    if (v === candle.low) lowPx = p.y;
  }
  if (best === null || distPx === Infinity) return null;
  const inRange =
    highPx !== undefined &&
    lowPx !== undefined &&
    cursorY >= Math.min(highPx, lowPx) &&
    cursorY <= Math.max(highPx, lowPx);
  return { ohlc: best, distPx, inRange };
}

/**
 * Snap target under a raw cursor (pane coords): the candle under
 * the cursor (convertFromPixel snaps X to the bar, exactly the
 * candle the library uses in _coordinateToPoint) and its nearest
 * OHLC. Null when the cursor converts to no bar.
 */
export function dragMagnetTarget(
  chart: Chart,
  x: number,
  y: number,
): DragMagnetTarget | null {
  const raw = chart.convertFromPixel([{ x, y }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first?.timestamp !== 'number') return null;
  const candle = dragMagnetCandle(chart, first.timestamp);
  if (candle === null) return null;
  return magnetOhlcGeometry(chart, candle, candle.timestamp, y);
}

/**
 * Visible-pool bounds (2026-12-12, Ryan + Codex): drag snap
 * targets come from candles in the chart's visible time range
 * plus a margin of 25% of the visible bar count on each side —
 * not all ~500 loaded candles, whose sticky dwell levels are
 * invisible old-candle prices (see the file header). The margin
 * keeps just-off-screen levels reachable; sticky retention
 * holds an engaged target by value until the cursor leaves the
 * 24px gate, so a level cannot vanish mid-drag even if the
 * visible range shifts. Falls back to the full list when the
 * visible range is unavailable or degenerate.
 */
function visiblePoolBounds(
  chart: Chart,
  listLength: number,
): { lo: number; hi: number } {
  const full = { lo: 0, hi: listLength - 1 };
  let range: { from: number; to: number } | null = null;
  try {
    range = chart.getVisibleRange();
  } catch {
    range = null;
  }
  if (
    range === null ||
    !Number.isFinite(range.from) ||
    !Number.isFinite(range.to)
  ) {
    return full;
  }
  const visibleCount = Math.max(1, range.to - range.from + 1);
  const margin = Math.ceil(visibleCount * 0.25);
  const lo = Math.max(0, Math.floor(range.from) - margin);
  const hi = Math.min(listLength - 1, Math.ceil(range.to) + margin);
  return lo <= hi ? { lo, hi } : full;
}

/**
 * Nearest OHLC price to a raw cursor value, across the visible
 * pool (visible candles + 25% margin, visiblePoolBounds). For a
 * horizontal-ray anchor drag the timestamp is pinned to the
 * press candle, so the value must be an OHLC price near the raw
 * cursor value — not the OHLC of one fixed candle. The press
 * candle alone saturates at its high/low (drag up from the high
 * and the value cannot move, looking stuck); the cursor's
 * candle alone can sit far below/above the raw value when the
 * cursor moves many bars, so its nearest OHLC goes the wrong
 * way (drag up, value down). The nearest OHLC in price is
 * direction-correct by construction and always a real, visible
 * OHLC. The px distance is measured against the cursor Y via
 * the cursor candle's timestamp (the y-axis maps value -> pixel
 * independently of timestamp). Null when no candle converts.
 */
export function nearestOhlcToValue(
  chart: Chart,
  rawValue: number,
  cursorY: number,
  timestamp: number,
): DragMagnetTarget | null {
  if (!Number.isFinite(rawValue)) return null;
  const list = chart.getDataList() ?? [];
  if (list.length === 0) return null;
  const { lo, hi } = visiblePoolBounds(chart, list.length);
  let best: number | null = null;
  let bestDist = Infinity;
  for (let i = lo; i <= hi; i++) {
    const candle = list[i];
    if (candle === undefined) continue;
    const ohlc = [candle.open, candle.high, candle.low, candle.close];
    for (const v of ohlc) {
      const d = Math.abs(v - rawValue);
      if (d < bestDist) {
        bestDist = d;
        best = v;
      }
    }
  }
  if (best === null) return null;
  const px = chart.convertToPixel([{ timestamp, value: best }]);
  const p = Array.isArray(px) ? px[0] : px;
  if (typeof p?.y !== 'number') return null;
  return { ohlc: best, distPx: Math.abs(p.y - cursorY) };
}

/**
 * The engage rule (single magnet, 2026-12-10): engage when the
 * nearest OHLC is within MAGNET_SNAP_PX (24px) of the cursor.
 * No mode, no hysteresis — a pure distance test, evaluated fresh
 * every frame. A null target never engages.
 */
export function dragMagnetEngaged(
  target: DragMagnetTarget | null,
): boolean {
  if (target === null) return false;
  return target.distPx <= MAGNET_SNAP_PX;
}

/**
 * Per-drag sticky magnet state (2026-12-12 follow-up): the OHLC
 * the current drag is stuck to, or null when not engaged. One
 * instance per drag (control gate / body-drag record / position
 * session); discarded at move end.
 */
export interface StickyMagnet {
  ohlc: number | null;
}

export function createStickyMagnet(): StickyMagnet {
  return { ohlc: null };
}

/**
 * Sticky snap value for a raw cursor (pane coords): if the drag
 * is already stuck to an OHLC and the cursor is still within
 * MAGNET_SNAP_PX of it, keep returning that OHLC (the dwell);
 * otherwise pick the nearest OHLC across the visible pool
 * under the same 24px gate and stick to it. Outside the gate
 * the raw value is returned and the stick is cleared. Null
 * when the cursor does not convert to a value/timestamp.
 */
export function stickyMagnetValue(
  chart: Chart,
  x: number,
  y: number,
  state: StickyMagnet,
  // Callers that already converted the cursor (body / control
  // drags) pass it in so the same pixel is not converted twice
  // per move (2026-12-12 drag-lag profile).
  rawPoint?: { timestamp?: number; value?: number } | null,
): number | null {
  const raw = rawPoint ?? chart.convertFromPixel([{ x, y }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof first?.value !== 'number' ||
    typeof first?.timestamp !== 'number'
  ) {
    return null;
  }
  if (state.ohlc !== null) {
    const px = chart.convertToPixel([
      { timestamp: first.timestamp, value: state.ohlc },
    ]);
    const p = Array.isArray(px) ? px[0] : px;
    if (typeof p?.y === 'number' && Math.abs(p.y - y) <= MAGNET_SNAP_PX) {
      return state.ohlc;
    }
    state.ohlc = null;
  }
  const target = nearestOhlcToValue(chart, first.value, y, first.timestamp);
  if (target !== null && dragMagnetEngaged(target)) {
    state.ohlc = target.ohlc;
    return target.ohlc;
  }
  return first.value;
}

export interface DragMagnetGate {
  id: string;
  engaged: boolean;
  /**
   * Press-time pane coordinates (the press pixel). The release
   * snap must only run for a real drag: a plain click (press +
   * release with no movement) must never move the point — under
   * the single magnet the release evaluation engages within 24px,
   * so without this a click on a control point near an OHLC would
   * snap it to that OHLC. The controller compares these against
   * the release cursor with the library's 5px Manhattan
   * click-cancel threshold (same as the drag-priority stage-2
   * check).
   */
  pressX: number;
  pressY: number;
  /**
   * Whether the live points — as moved by the library for the most
   * recent move event — reflect a snap. Diagnostic only: the
   * release decision is made by dragMagnetReleaseTarget, which
   * re-evaluates the gate at the release cursor (a drag that
   * releases within one frame of entering the zone ends raw
   * without it, because the library computes each move's point
   * before onPressedMoving runs).
   */
  snappedLive: boolean;
  /** Sticky target for this drag (2026-12-12 follow-up). */
  sticky: StickyMagnet;
}

export function createDragMagnetGate(
  id: string,
  pressX: number,
  pressY: number,
): DragMagnetGate {
  return {
    id,
    engaged: false,
    snappedLive: false,
    pressX,
    pressY,
    sticky: createStickyMagnet(),
  };
}

/**
 * Step the gate for one mousemove. Call in onPressedMoving AFTER
 * the library has moved the points for this event: snappedLive
 * records whether THOSE points were snapped (governed by the
 * previous step's decision — the press itself was raw, P4 having
 * switched the mode to 'normal'), then the gate is evaluated from
 * the current raw cursor and the returned mode (null = unchanged)
 * governs the NEXT move. One frame of lag, same as the old draw
 * gate; the release snap (dragMagnetReleaseTarget) covers a release
 * that lands within one frame of entering the zone. The mode flip
 * only matters for tools whose live value the app does not
 * override (measure) — ray anchor, generic control points and
 * position drags all override the live value themselves.
 */
export function stepDragMagnet(
  gate: DragMagnetGate,
  chart: Chart,
  x: number,
  y: number,
): OverlayMode | null {
  gate.snappedLive = gate.engaged;
  const target = dragMagnetTarget(chart, x, y);
  const next = dragMagnetEngaged(target);
  if (next === gate.engaged) return null;
  gate.engaged = next;
  return next ? 'strong_magnet' : 'normal';
}

/**
 * Release-time snap target. The library computes each move's point
 * BEFORE onPressedMoving runs, so a mode flip only takes effect on
 * the NEXT move (one frame of lag, same as the old draw gate). A
 * drag that releases within one frame of entering the snap zone
 * would otherwise end raw — the controller evaluates the gate at
 * the release cursor (same rule) and snaps the final geometry
 * instead of running the Item 4 compensation.
 * Returns the target when the release cursor is in the snap zone,
 * else null.
 *
 * The target is the OHLC nearest the raw release value across
 * the visible pool (nearestOhlcToValue) — the same target as the live
 * drag snaps (ray anchor, position, generic control-point override).
 * The cursor's candle alone can sit far from the raw value when the
 * drag crosses many bars, so its nearest OHLC goes the wrong way —
 * and it differs from the live value, which would jump the point at
 * release (2026-12-10: strong stuck to the cursor candle's wick tip
 * while weak followed raw; unifying the target on nearestOhlcToValue).
 */
export function dragMagnetReleaseTarget(
  chart: Chart,
  x: number,
  y: number,
  state?: StickyMagnet,
): DragMagnetTarget | null {
  const raw = chart.convertFromPixel([{ x, y }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof first?.value !== 'number' ||
    typeof first?.timestamp !== 'number'
  ) {
    return null;
  }
  // Sticky target (2026-12-12 follow-up): a drag stuck to an
  // OHLC releases on that same OHLC while the release cursor is
  // still within the gate — re-picking the nearest would jump
  // the final geometry off the level it dwelled on.
  if (state !== undefined && state.ohlc !== null) {
    const px = chart.convertToPixel([
      { timestamp: first.timestamp, value: state.ohlc },
    ]);
    const p = Array.isArray(px) ? px[0] : px;
    if (typeof p?.y === 'number' && Math.abs(p.y - y) <= MAGNET_SNAP_PX) {
      return { ohlc: state.ohlc, distPx: Math.abs(p.y - y) };
    }
  }
  const target = nearestOhlcToValue(chart, first.value, y, first.timestamp);
  if (target === null) return null;
  return dragMagnetEngaged(target) ? target : null;
}

/**
 * Raw press point for re-anchoring the library's drag anchor
 * (startPressedMove): the bar-snapped timestamp and the raw value
 * at the press pixel. The library's anchor was computed with the
 * live magnet mode before onPressedMoveStart ran; re-anchoring to
 * this removes the press snap offset (the R4 drift) so the
 * dragged point lands on the snapped cursor, not offset from it.
 * Null when the press converts to no point.
 */
export function dragMagnetRawPressPoint(
  chart: Chart,
  x: number,
  y: number,
): { timestamp?: number; dataIndex?: number; value?: number } | null {
  const raw = chart.convertFromPixel([{ x, y }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof first?.timestamp !== 'number' &&
    typeof first?.value !== 'number'
  ) {
    return null;
  }
  return {
    timestamp: first.timestamp,
    dataIndex: first.dataIndex,
    value: first.value,
  };
}

/**
 * Position drags: snap a raw cursor value to the nearest OHLC
 * price across the visible pool under the single 24px gate.
 * Returns the value to feed computePoints (the OHLC when
 * engaged, else the raw value). Callers pass the
 * already-converted cursor and its pane Y.
 *
 * The cursor's candle alone is the wrong scope (2026-12-09,
 * BTCUSDT 4h): a horizontal drag holds the raw value constant
 * while the cursor crosses bars, so the nearest OHLC of each new
 * candle jumps non-monotonically (entry 60359 -> 60130 -> 60197
 * -> 60163 -> 60206 -> 59647 -> 59464 -> 60136 for one straight
 * horizontal drag) and the entry line's label jumps with it
 * while the (undragged) ray beside it stays fixed — the 22:28
 * video. The nearest OHLC in price across the pool is
 * direction-correct by construction (same fix as the ray anchor
 * drag, nearestOhlcToValue, bf293215): a horizontal drag holds
 * one OHLC, a vertical drag tracks the raw value. The press
 * candle alone would also saturate at its high/low.
 */
export function snapDragMagnetCursor(
  chart: Chart,
  cursor: { timestamp: number; value: number },
  cursorYPx: number,
  state?: StickyMagnet,
): number {
  if (state !== undefined && state.ohlc !== null) {
    const px = chart.convertToPixel([
      { timestamp: cursor.timestamp, value: state.ohlc },
    ]);
    const p = Array.isArray(px) ? px[0] : px;
    if (
      typeof p?.y === 'number' &&
      Math.abs(p.y - cursorYPx) <= MAGNET_SNAP_PX
    ) {
      return state.ohlc;
    }
    state.ohlc = null;
  }
  const target = nearestOhlcToValue(
    chart,
    cursor.value,
    cursorYPx,
    cursor.timestamp,
  );
  const engaged = dragMagnetEngaged(target);
  if (engaged && target !== null) {
    if (state !== undefined) state.ohlc = target.ohlc;
    return target.ohlc;
  }
  return cursor.value;
}

/**
 * Body-drag snap shift (2026-12-12): the value shift to add to a
 * whole-overlay rigid translate so the grabbed point lands on an
 * OHLC. The reference is the raw cursor value (pane coords x/y):
 * when its nearest OHLC across the visible pool is within the
 * single 24px gate, the shift is (OHLC - raw cursor value) —
 * the same target and gate as the control-point / position /
 * release snaps, so a body drag sticks at exactly the levels a
 * drawn point would. Outside the zone (or when the cursor does
 * not convert) the shift is 0 and the translate is raw. The
 * caller adds the shift to every translated point value, live
 * per frame and once more at release (the release compensation
 * rebuilds from the raw press -> release delta, so without the
 * shift there the snap would be undone on mouseup).
 */
export function bodyDragSnapShift(
  chart: Chart,
  x: number,
  y: number,
  state?: StickyMagnet,
  // Already-converted cursor, when the caller has it (drag-lag:
  // the body-drag paths convert the cursor for their own math
  // and must not convert the same pixel again here).
  rawPoint?: { timestamp?: number; value?: number } | null,
): number {
  const raw = rawPoint ?? chart.convertFromPixel([{ x, y }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof first?.value !== 'number' ||
    typeof first?.timestamp !== 'number'
  ) {
    return 0;
  }
  if (state !== undefined) {
    const value = stickyMagnetValue(chart, x, y, state, first);
    return value === null ? 0 : value - first.value;
  }
  const target = nearestOhlcToValue(chart, first.value, y, first.timestamp);
  if (target === null || !dragMagnetEngaged(target)) return 0;
  return target.ohlc - first.value;
}
