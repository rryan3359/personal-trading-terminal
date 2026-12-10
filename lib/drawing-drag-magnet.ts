/**
 * lib/drawing-drag-magnet.ts — Drag-time magnet (P3, 2026-12-02).
 *
 * Before this, the magnet only worked while drawing: P4 switches a
 * dragged overlay's mode to 'normal' at press start (audit R4 — a
 * weak magnet once drifted the drag anchor 18px in y), so a drag
 * never snapped to OHLC, and position tools recompute from the raw
 * cursor and never snapped either. TradingView's magnet applies to
 * every movable element, drags included (tv-reference.md B2/B3:
 * strong snaps to OHLC at any distance, weak only when close).
 *
 * Approach (a), chosen by Ryan 2026-12-02: live snap DURING the
 * drag — weak within 8px, strong within 24px (3x weak; strong
 * was any-distance until 2026-12-09, when the touch probe
 * showed any-distance clamping makes a dragged point
 * undraggable — see DRAG_MAGNET_STRONG_ENTER_PX). The shape is
 * a distance gate, mirroring the P2 draw gate:
 *
 * - Non-position control-point drags: the gate flips the overlay's
 *   mode between its live mode and 'normal' once per mousemove
 *   (stepDragMagnet). The library already moved the points for the
 *   current event with the mode the previous step set, so the flip
 *   takes effect on the NEXT move — the same one-frame lag the P2
 *   draw gate has. The press anchor is re-anchored to the raw
 *   press point at press start (controller), so a snapped anchor
 *   can never shift the drag (the R4 drift). At release the
 *   controller evaluates the gate once more at the release cursor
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
 *   snapped (snapDragMagnetCursor) before computePoints. Body
 *   drags keep the raw cursor — no snap, per spec.
 *
 * Conflict with the library's own weak rule, documented (Ryan's
 * spec wins): klinecharts _coordinateToPoint snaps a weak magnet
 * to the nearest OHLC at ANY distance while the cursor is inside
 * the candle's [low, high] range — only outside the range does it
 * use the 8px modeSensitivity radius. Ryan specified weak = 8px,
 * so the gate, not the library, decides when weak snaps. Strong
 * no longer matches the library for drags (the library clamps a
 * strong-magnet point to the nearest OHLC at any distance, in or
 * out of range) — the drag gate bounds it to 24px so a dragged
 * point stays movable; drawing with strong still uses the
 * library's any-distance snap, since the draw path never calls
 * this gate.
 *
 * Rebase note (2026-12-02): the P1 batch's weakMagnetOhlcGeometry
 * and this module's dragMagnetNearestOhlc measured the same
 * geometry (four convertToPixel calls) — merged into the single
 * magnetOhlcGeometry below, used by both the P2 draw gate / P4
 * press-drag snap (controller) and the drag gate here. The P4
 * batch's snapDrawPoint (draw-preview snap) and this module's
 * drag snap remain separate paths by design.
 */
import type { Chart, KLineData, OverlayMode } from 'klinecharts';

/** Weak drag magnet engages within 8px of an OHLC (Ryan's spec). */
export const DRAG_MAGNET_WEAK_ENTER_PX = 8;
/** ...and stays engaged until 10px, so the snap does not flicker
 * at the boundary (same hysteresis idea as the P2 draw gate's
 * 10-enter / 8-exit, mirrored because the spec fixes entry at 8). */
export const DRAG_MAGNET_WEAK_EXIT_PX = 10;
/**
 * Strong drag magnet engages within 24px of an OHLC (3x weak)
 * and stays engaged until 26px. Strong used to engage at ANY
 * distance (mirroring the library, which clamps a strong-magnet
 * point to the nearest OHLC in value space) — that made a
 * dragged point undraggable: a ray sitting at an OHLC extreme
 * could not move vertically within its own candle, and a
 * horizontal drag jumped its price to other candles' OHLCs
 * (2026-12-09 touch probe S-A1/S-A2, same on mouse). A drag is
 * not a draw: placing a point wants a hard snap, moving one
 * wants it to follow the finger and snap only when near an
 * OHLC. Draws are unaffected — the draw path never calls this
 * gate, so drawing with strong still snaps at any distance.
 */
export const DRAG_MAGNET_STRONG_ENTER_PX = 24;
export const DRAG_MAGNET_STRONG_EXIT_PX = 26;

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
 * Shared OHLC geometry for the P2 draw gate, the P4 press-drag
 * snap, and the P3 drag gate (P1 weakMagnetOhlcGeometry +
 * P3 dragMagnetNearestOhlc, merged at the P3 rebase 2026-12-02):
 * the nearest OHLC of a candle to a pane-relative cursor Y, its
 * px distance, and whether the cursor sits inside the candle's
 * [low, high] range. convertToPixel / cursor Y share the
 * pane-relative system (both default absolute=false). Null when
 * no OHLC converts (off-chart candle). The high/low px
 * comparison is orientation-proof (min/max), so a reversed
 * y-axis is safe. Ties on distance keep the first OHLC in
 * [open, high, low, close] order (strict <).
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
  for (const v of ohlc) {
    const px = chart.convertToPixel([{ timestamp, value: v }]);
    const p = Array.isArray(px) ? px[0] : px;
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
 * Nearest OHLC price to a raw cursor value, across all loaded
 * candles. For a horizontal-ray anchor drag the timestamp is
 * pinned to the press candle, so the value must be an OHLC price
 * near the raw cursor value — not the OHLC of one fixed candle.
 * The press candle alone saturates at its high/low (drag up from
 * the high and the value cannot move, looking stuck); the
 * cursor's candle alone can sit far below/above the raw value
 * when the cursor moves many bars, so its nearest OHLC goes the
 * wrong way (drag up, value down). The nearest OHLC in price is
 * direction-correct by construction and always a real OHLC. The
 * px distance is measured against the cursor Y via the cursor
 * candle's timestamp (the y-axis maps value -> pixel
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
  let best: number | null = null;
  let bestDist = Infinity;
  for (const candle of list) {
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
 * The engage rule. Weak: enter within 8px, exit past 10px.
 * Strong: enter within 24px, exit past 26px (same shape, 3x
 * weak). Strong used to engage at any distance; that clamped
 * a dragged point to the nearest OHLC and made it
 * undraggable (see DRAG_MAGNET_STRONG_ENTER_PX). Anything
 * else (normal / off) never engages. A null target never
 * engages.
 */
export function dragMagnetEngaged(
  liveMode: OverlayMode,
  target: DragMagnetTarget | null,
  engaged: boolean,
): boolean {
  if (target === null) return false;
  if (liveMode === 'strong_magnet') {
    return (
      target.distPx <= DRAG_MAGNET_STRONG_ENTER_PX ||
      (engaged && target.distPx <= DRAG_MAGNET_STRONG_EXIT_PX)
    );
  }
  if (liveMode !== 'weak_magnet') return false;
  return (
    target.distPx <= DRAG_MAGNET_WEAK_ENTER_PX ||
    (engaged && target.distPx <= DRAG_MAGNET_WEAK_EXIT_PX)
  );
}

export interface DragMagnetGate {
  id: string;
  liveMode: 'weak_magnet' | 'strong_magnet';
  engaged: boolean;
  /**
   * Press-time pane coordinates (the press pixel). The release
   * snap must only run for a real drag: a plain click (press +
   * release with no movement) must never move the point — under
   * strong the release evaluation engages within 24px, so
   * without this a click on a control point near an OHLC would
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
}

export function createDragMagnetGate(
  id: string,
  liveMode: 'weak_magnet' | 'strong_magnet',
  pressX: number,
  pressY: number,
): DragMagnetGate {
  return { id, liveMode, engaged: false, snappedLive: false, pressX, pressY };
}

/**
 * Step the gate for one mousemove. Call in onPressedMoving AFTER
 * the library has moved the points for this event: snappedLive
 * records whether THOSE points were snapped (governed by the
 * previous step's decision — the press itself was raw, P4 having
 * switched the mode to 'normal'), then the gate is evaluated from
 * the current raw cursor and the returned mode (null = unchanged)
 * governs the NEXT move. One frame of lag, same as the P2 gate;
 * the release snap (dragMagnetReleaseTarget) covers a release
 * that lands within one frame of entering the zone.
 */
export function stepDragMagnet(
  gate: DragMagnetGate,
  chart: Chart,
  x: number,
  y: number,
): OverlayMode | null {
  gate.snappedLive = gate.engaged;
  const target = dragMagnetTarget(chart, x, y);
  const next = dragMagnetEngaged(gate.liveMode, target, gate.engaged);
  if (next === gate.engaged) return null;
  gate.engaged = next;
  return next ? gate.liveMode : 'normal';
}

/**
 * Release-time snap target. The library computes each move's point
 * BEFORE onPressedMoving runs, so a mode flip only takes effect on
 * the NEXT move (one frame of lag, same as the P2 draw gate). A
 * drag that releases within one frame of entering the snap zone
 * would otherwise end raw — the controller evaluates the gate at
 * the release cursor (same rule, same hysteresis flag) and snaps
 * the final geometry instead of running the Item 4 compensation.
 * Returns the target when the release cursor is in the snap zone,
 * else null.
 *
 * The target is the OHLC nearest the raw release value across ALL
 * loaded candles (nearestOhlcToValue) — the same target as the live
 * drag snaps (ray anchor, position, generic control-point override).
 * The cursor's candle alone can sit far from the raw value when the
 * drag crosses many bars, so its nearest OHLC goes the wrong way —
 * and it differs from the live value, which would jump the point at
 * release (2026-12-10: strong stuck to the cursor candle's wick tip
 * while weak followed raw; unifying the target on nearestOhlcToValue).
 */
export function dragMagnetReleaseTarget(
  chart: Chart,
  liveMode: OverlayMode,
  engaged: boolean,
  x: number,
  y: number,
): DragMagnetTarget | null {
  const raw = chart.convertFromPixel([{ x, y }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof first?.value !== 'number' ||
    typeof first?.timestamp !== 'number'
  ) {
    return null;
  }
  const target = nearestOhlcToValue(chart, first.value, y, first.timestamp);
  if (target === null) return null;
  return dragMagnetEngaged(liveMode, target, engaged) ? target : null;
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
 * price across ALL loaded candles under the same gate rule.
 * Returns the value to feed computePoints (the OHLC when
 * engaged, else the raw value) and the updated engaged flag
 * (hysteresis lives in the drag session). Callers pass the
 * already-converted cursor and its pane Y.
 *
 * The cursor's candle alone is the wrong scope (2026-12-09,
 * BTCUSDT 4h): a horizontal drag holds the raw value constant
 * while the cursor crosses bars, so the nearest OHLC of each new
 * candle jumps non-monotonically (entry 60359 -> 60130 -> 60197
 * -> 60163 -> 60206 -> 59647 -> 59464 -> 60136 for one straight
 * horizontal drag) and the entry line's label jumps with it
 * while the (undragged) ray beside it stays fixed — the 22:28
 * video. The nearest OHLC in price across all candles is
 * direction-correct by construction (same fix as the ray anchor
 * drag, nearestOhlcToValue, bf293215): a horizontal drag holds
 * one OHLC, a vertical drag tracks the raw value. The press
 * candle alone would also saturate at its high/low.
 */
export function snapDragMagnetCursor(
  chart: Chart,
  cursor: { timestamp: number; value: number },
  cursorYPx: number,
  liveMode: OverlayMode,
  engaged: boolean,
): { value: number; engaged: boolean } {
  const target = nearestOhlcToValue(
    chart,
    cursor.value,
    cursorYPx,
    cursor.timestamp,
  );
  const next = dragMagnetEngaged(liveMode, target, engaged);
  return {
    value: next && target !== null ? target.ohlc : cursor.value,
    engaged: next,
  };
}
