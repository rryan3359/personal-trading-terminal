/**
 * lib/drawing-align.ts — Multi-select align / distribute (TV-feel Area 3).
 *
 * Pure functions, no React / chart access (same pattern as
 * lib/drawing-axis-lock.ts): the controller owns the live overlay
 * reads / writes and calls these with the selection's bounding
 * boxes. Times are ms, values are price — the same units as
 * Overlay points — so aligning shifts raw points (shiftPoints) and
 * never round-trips through pixels (a pixel round-trip would snap
 * to whole bars and destroy alignment precision).
 */

/** Bounding box of one overlay, in raw ms / value units. */
export interface AlignBox {
  id: string;
  minT: number;
  maxT: number;
  minV: number;
  maxV: number;
}

export type AlignMode =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'centerH'
  | 'centerV';

export type DistributeAxis = 'h' | 'v';

/** Per-overlay shift that realises the alignment. */
export interface AlignShift {
  dtMs: number;
  dv: number;
}

/** Bounding box of an overlay's points (points without a timestamp
 *  or value are skipped). Returns null when no point carries both. */
export function boundsOf(
  id: string,
  points: Array<{ timestamp?: number; value?: number }>,
): AlignBox | null {
  let minT = Infinity;
  let maxT = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of points) {
    if (p.timestamp === undefined || p.value === undefined) continue;
    if (p.timestamp < minT) minT = p.timestamp;
    if (p.timestamp > maxT) maxT = p.timestamp;
    if (p.value < minV) minV = p.value;
    if (p.value > maxV) maxV = p.value;
  }
  if (!Number.isFinite(minT) || !Number.isFinite(minV)) return null;
  return { id, minT, maxT, minV, maxV };
}

/**
 * Six-direction alignment against the selection's bounding box
 * (the min / max over all boxes): left / right align the min / max
 * time edges, top / bottom align the max / min value edges,
 * centerH / centerV align the midpoints. Every point of an overlay
 * moves by the same delta, so its shape is preserved.
 */
export function alignTargets(
  boxes: AlignBox[],
  mode: AlignMode,
): Map<string, AlignShift> {
  const out = new Map<string, AlignShift>();
  if (boxes.length === 0) return out;
  const selMinT = Math.min(...boxes.map((b) => b.minT));
  const selMaxT = Math.max(...boxes.map((b) => b.maxT));
  const selMinV = Math.min(...boxes.map((b) => b.minV));
  const selMaxV = Math.max(...boxes.map((b) => b.maxV));
  for (const b of boxes) {
    let dtMs = 0;
    let dv = 0;
    switch (mode) {
      case 'left':
        dtMs = selMinT - b.minT;
        break;
      case 'right':
        dtMs = selMaxT - b.maxT;
        break;
      case 'top':
        dv = selMaxV - b.maxV;
        break;
      case 'bottom':
        dv = selMinV - b.minV;
        break;
      case 'centerH':
        dtMs = (selMinT + selMaxT) / 2 - (b.minT + b.maxT) / 2;
        break;
      case 'centerV':
        dv = (selMinV + selMaxV) / 2 - (b.minV + b.maxV) / 2;
        break;
    }
    out.set(b.id, { dtMs, dv });
  }
  return out;
}

/**
 * Equal distribution along one axis: the first and last boxes stay
 * put (by their min edge); the middle ones are spaced so the gaps
 * between boxes are equal. Returns an empty map for n < 3.
 */
export function distributeTargets(
  boxes: AlignBox[],
  axis: DistributeAxis,
): Map<string, AlignShift> {
  const out = new Map<string, AlignShift>();
  if (boxes.length < 3) return out;
  const minOf = (b: AlignBox) => (axis === 'h' ? b.minT : b.minV);
  const maxOf = (b: AlignBox) => (axis === 'h' ? b.maxT : b.maxV);
  const sizeOf = (b: AlignBox) => maxOf(b) - minOf(b);
  const sorted = [...boxes].sort((a, b) => minOf(a) - minOf(b));
  const firstMin = minOf(sorted[0]);
  const lastMax = maxOf(sorted[sorted.length - 1]);
  const totalSize = sorted.reduce((s, b) => s + sizeOf(b), 0);
  const gap = (lastMax - firstMin - totalSize) / (sorted.length - 1);
  let cursor = firstMin;
  for (const b of sorted) {
    const d = cursor - minOf(b);
    cursor += sizeOf(b) + gap;
    out.set(b.id, axis === 'h' ? { dtMs: d, dv: 0 } : { dtMs: 0, dv: d });
  }
  return out;
}
