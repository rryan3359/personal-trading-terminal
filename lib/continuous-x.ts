/**
 * lib/continuous-x.ts — sub-bar (continuous) time-axis conversion.
 *
 * Continuous horizontal drag (2026-12-13, Ryan desktop video:
 * dragging a rectangle body left/right at high zoom, the box
 * jumped rigidly candle to candle). Completed overlays are
 * flipped to the library's 'continuous' drawingMode so its own
 * drag translate + rendering use float data indices (see
 * markOverlayContinuous in lib/drawing-controller.ts), but the
 * chart-level convertToPixel still maps a timestamp through
 * timestampToDataIndex (integer) — any app code that converts an
 * overlay point to a pixel with it (hit classification, resize
 * cursor, rectangle draft coordinates, nearest-overlay distance)
 * would see the point quantized to the nearest bar, up to half a
 * bar (~20px at Ryan's zoom) away from where it is drawn. These
 * helpers interpolate between adjacent bar centres instead.
 * Y conversion is unchanged (convertToPixel value -> y is exact).
 */
import type { Chart } from 'klinecharts';

function barCentreX(chart: Chart, timestamp: number): number | null {
  const raw = chart.convertToPixel([{ timestamp, value: 0 }]);
  const first = Array.isArray(raw) ? raw[0] : raw;
  return typeof first?.x === 'number' && Number.isFinite(first.x)
    ? first.x
    : null;
}

/**
 * Pane X for a (possibly sub-bar) timestamp, interpolated between
 * bar centres; extrapolates past the loaded range using the
 * edge bars' spacing. Null when there is no data to anchor on.
 */
export function continuousTimestampToX(
  chart: Chart,
  timestamp: number,
): number | null {
  const list = chart.getDataList?.() ?? [];
  if (list.length === 0) return null;
  const lastIndex = list.length - 1;
  // Binary search: floor bar (last bar with ts <= timestamp).
  let lo = 0;
  let hi = lastIndex;
  let floor = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].timestamp <= timestamp) {
      floor = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (floor >= 0 && floor < lastIndex) {
    const a = list[floor];
    const b = list[floor + 1];
    const ax = barCentreX(chart, a.timestamp);
    const bx = barCentreX(chart, b.timestamp);
    if (ax === null || bx === null || b.timestamp === a.timestamp) {
      return ax;
    }
    return ax + ((timestamp - a.timestamp) / (b.timestamp - a.timestamp)) * (bx - ax);
  }
  // Outside the loaded range: extrapolate from the two edge bars.
  if (list.length < 2) return barCentreX(chart, list[0].timestamp);
  const edge = floor < 0 ? list[0] : list[lastIndex];
  const neighbour = floor < 0 ? list[1] : list[lastIndex - 1];
  const edgeX = barCentreX(chart, edge.timestamp);
  const neighbourX = barCentreX(chart, neighbour.timestamp);
  if (
    edgeX === null ||
    neighbourX === null ||
    edge.timestamp === neighbour.timestamp
  ) {
    return edgeX;
  }
  const pxPerMs =
    (edgeX - neighbourX) / (edge.timestamp - neighbour.timestamp);
  return edgeX + (timestamp - edge.timestamp) * pxPerMs;
}

/**
 * Points -> pane pixels with continuous X (Y via convertToPixel,
 * honouring `absolute` for Y exactly as the library does).
 * Entries whose X or Y cannot convert come back as {} so callers'
 * existing finite checks filter them, same as convertToPixel.
 */
export function continuousPointsToPixels(
  chart: Chart,
  points: Array<{ timestamp: number; value: number }>,
  filter?: { absolute?: boolean },
): Array<{ x?: number; y?: number }> {
  const raw = chart.convertToPixel(points, filter);
  const arr = (Array.isArray(raw) ? raw : [raw]) as Array<{
    x?: number;
    y?: number;
  }>;
  return points.map((p, i) => {
    const x = continuousTimestampToX(chart, p.timestamp);
    const y = arr[i]?.y;
    if (x === null || typeof y !== 'number') return {};
    return { x, y };
  });
}

/**
 * Milliseconds per pane pixel at the current zoom (bar duration /
 * bar width), from the last two loaded bars. Null when unknown.
 * For turning a pixel offset into a continuous time shift
 * (paste offset) without a quantized round-trip.
 */
export function msPerPixelX(chart: Chart): number | null {
  const list = chart.getDataList?.() ?? [];
  if (list.length < 2) return null;
  const a = list[list.length - 2];
  const b = list[list.length - 1];
  const ax = barCentreX(chart, a.timestamp);
  const bx = barCentreX(chart, b.timestamp);
  if (ax === null || bx === null || bx === ax) return null;
  const ms = (b.timestamp - a.timestamp) / (bx - ax);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}
