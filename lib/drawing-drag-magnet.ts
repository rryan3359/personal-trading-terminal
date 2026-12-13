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
 * as the draw snap. Hand-off (2026-12-13, Ryan high-zoom
 * video): retention also yields when another pool OHLC is
 * nearer the cursor by more than
 * MAGNET_STICKY_SWITCH_MARGIN_PX, because at high zoom the
 * aimed-at level can lie inside the stuck level's own 24px
 * band and pure gate retention would block it forever
 * (stickyRetainedValue).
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
 * Smooth glide (2026-12-13, Ryan picked "glide smoothly toward
 * the snap point" over a smaller gate / snap-on-release): the
 * sticky dwell itself read as lag — the object hard-locked to
 * one level, then jumped ~24px to the next when the cursor left
 * the gate (stay-jump-stay-jump at any FPS). The exact snap
 * target selection above is unchanged, but the RENDERED value
 * is the raw cursor value plus an eased snap offset
 * (glideMagnetValue: time constant MAGNET_GLIDE_TAU_MS,
 * per-frame offset travel capped at MAGNET_GLIDE_MAX_STEP_PX
 * during a slow drag). Only the snap offset (exact - raw,
 * bounded by the 24px gate) is eased; raw cursor motion is
 * followed instantly, so a fast drag never trails the cursor
 * (the first glide version eased the whole rendered value and
 * lagged a fast mouse by ~150px — Ryan's desktop video
 * 2026-12-13 10:24). Move handlers only record the target;
 * the controller's rAF tick steps the glide once per rendered
 * frame, so the object settles onto the level in ~100ms and
 * then dwells exactly as before. Release
 * never uses the gliding value: every path commits the exact
 * target (release snap / compensation / exact position draft),
 * so persisted points land on the OHLC exactly as before.
 * Magnet off never enters this code (raw follow, unchanged);
 * drawing snap is unchanged.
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

/**
 * Sticky hand-off margin (2026-12-13, Ryan desktop video at
 * high zoom: dragging a rectangle's bottom edge up to a candle
 * bottom, the edge stayed ~15px below and would not snap up).
 * Pure gate retention locks onto the first level inside 24px
 * and keeps it while the cursor stays within 24px of it — at
 * high zoom the level the user is aiming at can sit INSIDE
 * that same 24px band, so the cursor reaches it, holds, even
 * releases there, and the edge never leaves the lower level.
 * Retention therefore also yields when another pool OHLC is
 * nearer the cursor than the stuck level by more than this
 * margin: the cursor has demonstrably arrived at the nearer
 * level. The margin preserves the dwell at normal zoom, where
 * OHLC spacing is a few px and the nearest level's advantage
 * over the stuck one can never exceed ~half the spacing
 * (< margin), so no hand-off fires and the object still
 * dwells level to level as before.
 */
export const MAGNET_STICKY_SWITCH_MARGIN_PX = 4;

/**
 * Smooth-glide tuning (2026-12-13, Ryan feel feedback adjusts
 * these): the rendered snap offset chases the exact offset
 * (exact - raw) with exponential easing. TAU is the time
 * constant in ms — smaller settles faster / feels harder,
 * larger floats more. MAX_STEP_PX caps offset travel per
 * 16.7ms frame during a slow drag, so a sticky target switch
 * glides over ~5 frames instead of jumping in one; raw cursor
 * motion is never capped, so the object cannot trail a fast
 * cursor. SETTLE_PX is the distance at which the rendered
 * value snaps exactly onto the target and the glide stops.
 */
export const MAGNET_GLIDE_TAU_MS = 30;
export const MAGNET_GLIDE_MAX_STEP_PX = 6;
export const MAGNET_GLIDE_SETTLE_PX = 0.5;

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
 *
 * Glide fields (2026-12-13): `display` is the rendered value
 * = raw cursor value + eased snap offset; `target` is the
 * exact value (snap OHLC inside the gate, raw cursor value
 * outside it) and `raw` the last raw cursor value, so a move
 * can shift `display` by the raw delta instantly and only the
 * offset (target - raw, gate-bounded) eases on rAF ticks.
 * All three null until the first live step of the drag.
 * `pxPerUnit` is the y-axis scale near the cursor (for the
 * px-space step cap), refreshed whenever the exact target
 * differs from the raw cursor value; `lastStepAt` is the
 * performance.now() of the last glide step, so move events
 * and rAF ticks share one clock and neither double-steps.
 */
export interface StickyMagnet {
  ohlc: number | null;
  display: number | null;
  target: number | null;
  raw: number | null;
  /** |raw delta| of the last move in px (offset cap budget). */
  rawStepPx: number;
  /** Live moves recorded this drag (first-move engage cap). */
  moves: number;
  pxPerUnit: number | null;
  lastStepAt: number;
}

export function createStickyMagnet(): StickyMagnet {
  return {
    ohlc: null,
    display: null,
    target: null,
    raw: null,
    rawStepPx: 0,
    moves: 0,
    pxPerUnit: null,
    lastStepAt: 0,
  };
}

/**
 * Y-axis scale (px per price unit) near a value, from one
 * batched conversion. The probe span is ~1% of the price, NOT
 * the exact-vs-raw difference: convertToPixel rounds to whole
 * pixels, so a scale measured over the few units between the
 * snap target and the cursor is rounding noise (observed
 * 0.5 vs the true 0.82 px/unit, which doubled the glide step
 * cap in rendered px). Null when conversion fails — the
 * caller keeps the state's previous scale.
 */
function pxPerUnitBetween(
  chart: Chart,
  timestamp: number,
  valueA: number,
  valueB: number,
): number | null {
  const span = Math.max(
    Math.abs(valueA) * 0.01,
    Math.abs(valueA - valueB),
    1e-9,
  );
  const px = chart.convertToPixel([
    { timestamp, value: valueA },
    { timestamp, value: valueA + span },
  ]);
  const pixels = Array.isArray(px) ? px : [px];
  const ya = pixels[0]?.y;
  const yb = pixels[1]?.y;
  if (typeof ya !== 'number' || typeof yb !== 'number') return null;
  const scale = Math.abs(ya - yb) / span;
  return Number.isFinite(scale) && scale > 0 ? scale : null;
}

/**
 * Record the exact target + raw cursor value for the glide
 * and return the current rendered value WITHOUT easing.
 * Raw cursor motion is applied to the rendered value
 * instantly (display += raw delta, keeping the eased offset);
 * only the offset toward (exact - raw) eases, on the
 * controller's rAF tick (stepMagnetGlide), once per rendered
 * frame. Easing the whole rendered value instead trailed a
 * fast cursor by the full easing lag (~150px in Ryan's
 * 2026-12-13 desktop video) because raw motion was capped
 * too; easing only the gate-bounded offset cannot trail.
 * An unseeded display starts at the raw cursor (offset 0)
 * and glides into the snap; a display seeded at the press
 * cursor (state.raw still null) treats the seed as the press
 * raw value.
 */
export function recordMagnetGlideTarget(
  state: StickyMagnet,
  exact: number,
  pxPerUnit: number | null,
  rawValue: number,
  now: number = performance.now(),
): number {
  state.target = exact;
  if (pxPerUnit !== null) state.pxPerUnit = pxPerUnit;
  if (state.display === null || !Number.isFinite(state.display)) {
    state.display = rawValue;
    state.lastStepAt = now;
  } else {
    const prevRaw = state.raw ?? state.display;
    let rawDelta = rawValue - prevRaw;
    // First-move engage cap: a touch drag's first pressed-move
    // carries the whole sub-threshold finger travel at once
    // (~16px observed), which raw-instant rendering would jump
    // in one frame (the old whole-value glide masked it).
    // Apply at most one slow-drag step now; the remainder is
    // offset error the tick eases over the next frames. Later
    // moves apply raw in full, however fast.
    if (state.moves === 0 && state.pxPerUnit !== null) {
      const cap = MAGNET_GLIDE_MAX_STEP_PX / state.pxPerUnit;
      if (Math.abs(rawDelta) > cap) {
        rawDelta = Math.sign(rawDelta) * cap;
      }
    }
    state.display += rawDelta;
    // Budget for the tick's offset step: raw motion already
    // moved the rendered value this frame, so the offset cap
    // shrinks by the raw step and the TOTAL rendered step
    // stays at the slow-drag cap instead of raw + offset.
    state.rawStepPx =
      state.pxPerUnit !== null
        ? Math.abs(rawValue - prevRaw) * state.pxPerUnit
        : 0;
  }
  state.raw = rawValue;
  state.moves += 1;
  return state.display;
}

/**
 * One glide step: move the rendered value toward the exact
 * target and return it. Exponential easing with time constant
 * MAGNET_GLIDE_TAU_MS, per-frame travel capped in px space
 * (MAGNET_GLIDE_MAX_STEP_PX per 16.7ms, raised when the gap
 * exceeds two gate widths so a fast cursor is followed
 * promptly instead of trailed). Within
 * MAGNET_GLIDE_SETTLE_PX the rendered value lands exactly on
 * the target. dt is capped at one 60Hz frame: after a settled
 * dwell the rAF loop is stopped, so the first tick after a
 * target switch would otherwise step with the whole dwell
 * duration and jump; capped, it steps one frame and the
 * following ticks finish the settle. (On a 30Hz display the
 * settle takes ~2x wall time — still smooth, slightly
 * floatier.)
 */
function glideMagnetValue(
  state: StickyMagnet,
  exact: number,
  pxPerUnit: number | null,
  now: number = performance.now(),
): number {
  state.target = exact;
  if (pxPerUnit !== null) state.pxPerUnit = pxPerUnit;
  if (state.display === null || !Number.isFinite(state.display)) {
    state.display = exact;
    state.lastStepAt = now;
    return exact;
  }
  const dt = Math.min(1000 / 60, Math.max(0, now - state.lastStepAt));
  state.lastStepAt = now;
  const gap = exact - state.display;
  if (gap === 0 || dt === 0) return state.display;
  const scale = state.pxPerUnit;
  const gapPx = scale !== null ? Math.abs(gap) * scale : null;
  if (gapPx !== null && gapPx <= MAGNET_GLIDE_SETTLE_PX) {
    state.display = exact;
    return exact;
  }
  let step = gap * (1 - Math.exp(-dt / MAGNET_GLIDE_TAU_MS));
  if (scale !== null && gapPx !== null) {
    const frames = dt / (1000 / 60);
    // The raised cap only kicks in beyond two gate widths: a
    // sticky target switch during a slow drag can put the new
    // exact up to ~48px from the settled display (old level
    // 24px behind the cursor, new level 24px ahead), and that
    // glide must stay at the slow-drag step cap. Wider gaps
    // cannot arise from cursor speed any more (raw motion is
    // applied instantly in recordMagnetGlideTarget, so the
    // gap is only the offset error); the raised cap remains
    // as a safety net for axis-rescale discontinuities.
    const offsetCapPx = Math.max(
      2,
      MAGNET_GLIDE_MAX_STEP_PX - Math.min(state.rawStepPx, 4),
    );
    const capPx =
      (offsetCapPx + Math.max(0, gapPx - 2 * MAGNET_SNAP_PX) * 0.5) *
      frames;
    const cap = capPx / scale;
    if (Math.abs(step) > cap) step = Math.sign(step) * cap;
    // Decay the raw-step budget: while moves keep coming it is
    // refreshed every move; once the cursor holds still the
    // offset cap grows back to the full slow-drag cap so the
    // settle does not crawl.
    state.rawStepPx *= 0.5;
  }
  state.display += step;
  return state.display;
}

/**
 * Step the glide toward the state's current exact target (the
 * controller's rAF tick between move events). Returns the
 * rendered value, or null when there is nothing to render
 * (no live step yet this drag).
 */
export function stepMagnetGlide(
  state: StickyMagnet,
  now: number = performance.now(),
): number | null {
  if (state.target === null || state.display === null) return null;
  return glideMagnetValue(state, state.target, null, now);
}

/** True when the rendered value has settled exactly on target. */
export function magnetGlideSettled(state: StickyMagnet): boolean {
  return state.display !== null && state.display === state.target;
}

/**
 * Sticky retention with hand-off (2026-12-13): the exact value
 * a drag stuck to `state.ohlc` should use at this cursor, or
 * null when there is no stick (never engaged, or the cursor
 * left the 24px gate — the stick is cleared and the caller
 * picks a fresh nearest). While the cursor stays within the
 * gate of the stuck level that level is kept (the dwell),
 * UNLESS another pool OHLC is nearer the cursor by more than
 * MAGNET_STICKY_SWITCH_MARGIN_PX — then the stick hands off
 * to that nearer level, so a level the cursor has reached is
 * never permanently blocked by an earlier lock inside the
 * same gate band (Ryan's high-zoom snap-up video). The
 * nearest scan runs every move now, not only on engage; the
 * pool is the visible candles + margin, so it stays a few
 * hundred arithmetic iterations.
 */
function stickyRetainedValue(
  chart: Chart,
  rawValue: number,
  y: number,
  timestamp: number,
  state: StickyMagnet,
): number | null {
  if (state.ohlc === null) return null;
  const px = chart.convertToPixel([{ timestamp, value: state.ohlc }]);
  const p = Array.isArray(px) ? px[0] : px;
  if (typeof p?.y !== 'number' || Math.abs(p.y - y) > MAGNET_SNAP_PX) {
    state.ohlc = null;
    return null;
  }
  const stickyDistPx = Math.abs(p.y - y);
  const nearest = nearestOhlcToValue(chart, rawValue, y, timestamp);
  if (
    nearest !== null &&
    nearest.ohlc !== state.ohlc &&
    dragMagnetEngaged(nearest) &&
    nearest.distPx < stickyDistPx - MAGNET_STICKY_SWITCH_MARGIN_PX
  ) {
    state.ohlc = nearest.ohlc;
    return nearest.ohlc;
  }
  return state.ohlc;
}

/**
 * Exact sticky snap value for a raw cursor (pane coords): if
 * the drag is already stuck to an OHLC and the cursor is still
 * within MAGNET_SNAP_PX of it, keep returning that OHLC (the
 * dwell); otherwise pick the nearest OHLC across the visible
 * pool under the same 24px gate and stick to it. Outside the
 * gate the raw value is returned and the stick is cleared.
 * Null when the cursor does not convert to a value/timestamp.
 * This is the value release commits; live rendering glides
 * toward it (stickyMagnetValue).
 */
function stickyMagnetExactValue(
  chart: Chart,
  x: number,
  y: number,
  state: StickyMagnet,
  rawPoint?: { timestamp?: number; value?: number } | null,
): { exact: number; rawValue: number; timestamp: number } | null {
  const raw = rawPoint ?? chart.convertFromPixel([{ x, y }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof first?.value !== 'number' ||
    typeof first?.timestamp !== 'number'
  ) {
    return null;
  }
  const rawValue = first.value;
  const timestamp = first.timestamp;
  const retained = stickyRetainedValue(chart, rawValue, y, timestamp, state);
  if (retained !== null) {
    return { exact: retained, rawValue, timestamp };
  }
  const target = nearestOhlcToValue(chart, rawValue, y, timestamp);
  if (target !== null && dragMagnetEngaged(target)) {
    state.ohlc = target.ohlc;
    return { exact: target.ohlc, rawValue, timestamp };
  }
  return { exact: rawValue, rawValue, timestamp };
}

/**
 * Live sticky snap value for a raw cursor (pane coords): the
 * exact target from stickyMagnetExactValue, rendered through
 * the smooth glide (2026-12-13) — the returned value chases
 * the exact OHLC/raw value instead of hard-locking then
 * jumping when the sticky target switches. The controller
 * keeps stepping the glide on rAF ticks (stepMagnetGlide)
 * between moves; release commits the exact target, never this
 * rendered value. Null when the cursor does not convert.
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
  const resolved = stickyMagnetExactValue(chart, x, y, state, rawPoint);
  if (resolved === null) return null;
  return recordMagnetGlideTarget(
    state,
    resolved.exact,
    pxPerUnitBetween(
      chart,
      resolved.timestamp,
      resolved.exact,
      resolved.rawValue,
    ),
    resolved.rawValue,
  );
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
  // the final geometry off the level it dwelled on. Hand-off
  // (2026-12-13): if the release cursor has reached a nearer
  // level inside the same gate band, release commits that one
  // (stickyRetainedValue), matching the live drag.
  if (state !== undefined) {
    const retained = stickyRetainedValue(
      chart,
      first.value,
      y,
      first.timestamp,
      state,
    );
    if (retained !== null) {
      const px = chart.convertToPixel([
        { timestamp: first.timestamp, value: retained },
      ]);
      const p = Array.isArray(px) ? px[0] : px;
      return {
        ohlc: retained,
        distPx: typeof p?.y === 'number' ? Math.abs(p.y - y) : 0,
      };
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
 * Returns the rendered value to feed computePoints live (the
 * smooth glide chasing the OHLC when engaged, else chasing
 * the raw value — 2026-12-13) plus the exact value the
 * release draft must commit. Callers pass the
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
): { value: number; exactValue: number } {
  let exact: number | null = null;
  if (state !== undefined) {
    exact = stickyRetainedValue(
      chart,
      cursor.value,
      cursorYPx,
      cursor.timestamp,
      state,
    );
  }
  if (exact === null) {
    const target = nearestOhlcToValue(
      chart,
      cursor.value,
      cursorYPx,
      cursor.timestamp,
    );
    const engaged = dragMagnetEngaged(target);
    if (engaged && target !== null) {
      if (state !== undefined) state.ohlc = target.ohlc;
      exact = target.ohlc;
    } else {
      exact = cursor.value;
    }
  }
  // Smooth glide (2026-12-13): live rendering chases the exact
  // value; the caller keeps the exact draft for release. No
  // state (no per-drag record) renders exact, as before.
  const value =
    state !== undefined
      ? recordMagnetGlideTarget(
          state,
          exact,
          pxPerUnitBetween(chart, cursor.timestamp, exact, cursor.value),
          cursor.value,
        )
      : exact;
  return { value, exactValue: exact };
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
 * shift there the snap would be undone on mouseup). Smooth
 * glide (2026-12-13): `shift` is the rendered shift (grabbed
 * point gliding toward the exact target), `exactShift` the
 * exact one release / the position draft commit. Without a
 * per-drag state there is no glide and both are exact; the
 * release call passes the drag's state but must read only
 * exactShift (the glide step it performs is discarded with
 * the state).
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
): { shift: number; exactShift: number } {
  const raw = rawPoint ?? chart.convertFromPixel([{ x, y }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof first?.value !== 'number' ||
    typeof first?.timestamp !== 'number'
  ) {
    return { shift: 0, exactShift: 0 };
  }
  if (state !== undefined) {
    const resolved = stickyMagnetExactValue(chart, x, y, state, first);
    if (resolved === null) return { shift: 0, exactShift: 0 };
    const display = recordMagnetGlideTarget(
      state,
      resolved.exact,
      pxPerUnitBetween(
        chart,
        resolved.timestamp,
        resolved.exact,
        resolved.rawValue,
      ),
      resolved.rawValue,
    );
    return {
      shift: display - first.value,
      exactShift: resolved.exact - first.value,
    };
  }
  const target = nearestOhlcToValue(chart, first.value, y, first.timestamp);
  if (target === null || !dragMagnetEngaged(target)) {
    return { shift: 0, exactShift: 0 };
  }
  const exactShift = target.ohlc - first.value;
  return { shift: exactShift, exactShift };
}
