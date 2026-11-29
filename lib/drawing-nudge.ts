/**
 * lib/drawing-nudge.ts — arrow-key nudge step (TV Parity pass,
 * Stage E, item 3).
 *
 * Horizontal step is one bar (INTERVAL_MS, same as the horizontal
 * nudge TV does). Vertical step is the pixel-equivalent: the value
 * change of one screen pixel at the reference point. One tick
 * (10^-pricePrecision, 0.01 on BTC) is invisible at BTC prices and
 * would read as broken; the pixel step matches the TV feel of a
 * small visible nudge. Switching to tick-exact is a one-line change
 * in verticalStepFor (use 10^-precision instead).
 */
import type { Chart } from 'klinecharts';
import { INTERVAL_MS } from '@/lib/chart-config';

export type NudgeDirection = 'left' | 'right' | 'up' | 'down';

/**
 * The (dtMs, dv) step for one arrow-key press. Horizontal: one bar
 * in time, no price change. Vertical: no time change, one pixel in
 * price at the reference point's height (convertFromPixel round-trip
 * at y and y+1); falls back to one tick when the conversion fails.
 */
export function nudgeStepFor(
  chart: Chart,
  interval: string,
  refPoint: { timestamp: number; value: number },
  dir: NudgeDirection,
): { dtMs: number; dv: number } {
  if (dir === 'left' || dir === 'right') {
    const step = INTERVAL_MS[interval] ?? 0;
    return { dtMs: dir === 'left' ? -step : step, dv: 0 };
  }
  const sign = dir === 'up' ? 1 : -1;
  const step = verticalPixelStep(chart, refPoint);
  return { dtMs: 0, dv: sign * step };
}

function verticalPixelStep(
  chart: Chart,
  refPoint: { timestamp: number; value: number },
): number {
  try {
    const px = chart.convertToPixel([
      { timestamp: refPoint.timestamp, value: refPoint.value },
    ]);
    const arr = (Array.isArray(px) ? px : [px]) as Array<{
      x?: number;
      y?: number;
    }>;
    const y = arr[0]?.y;
    if (typeof y !== 'number') return tickStep(chart);
    const back = chart.convertFromPixel([
      { x: 0, y },
      { x: 0, y: y + 1 },
    ]);
    const backArr = (Array.isArray(back) ? back : [back]) as Array<{
      value?: number;
    }>;
    const v0 = backArr[0]?.value;
    const v1 = backArr[1]?.value;
    if (typeof v0 !== 'number' || typeof v1 !== 'number') return tickStep(chart);
    const step = Math.abs(v1 - v0);
    return step > 0 && Number.isFinite(step) ? step : tickStep(chart);
  } catch {
    return tickStep(chart);
  }
}

function tickStep(chart: Chart): number {
  const precision = chart.getSymbol()?.pricePrecision ?? 2;
  return Math.pow(10, -precision);
}
