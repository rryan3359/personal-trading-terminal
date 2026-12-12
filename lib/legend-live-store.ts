'use client';

/**
 * legend-live-store.ts — external store for the chart legend's live
 * values (last candle + last-tick clock), 2026-12-12 drawing-lag
 * round 2.
 *
 * Before: `lastKline` was React state inside the huge Chart
 * component (set on every kline WS frame, ~4/s) and `lastTickAt`
 * was state in app/page.tsx (set ~1/s), so every tick re-rendered
 * Chart / the whole page tree and collided with drag frames —
 * measured 16.5 FPS body-drag with ticks on vs 48.3 FPS ticks off
 * at 6x CPU throttle, one rectangle. Now only ChartLegend
 * subscribes (useSyncExternalStore); tick updates re-render just
 * the small legend subtree.
 */

import type { KLineData } from 'klinecharts';

export interface LegendLiveSnapshot {
  lastKline: KLineData | null;
  lastTickAt: number | null;
}

const EMPTY: LegendLiveSnapshot = { lastKline: null, lastTickAt: null };

let snapshot: LegendLiveSnapshot = EMPTY;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export const legendLiveStore = {
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  getSnapshot(): LegendLiveSnapshot {
    return snapshot;
  },
  getServerSnapshot(): LegendLiveSnapshot {
    return EMPTY;
  },
  setLastKline(kline: KLineData | null): void {
    if (snapshot.lastKline === kline) return;
    snapshot = { ...snapshot, lastKline: kline };
    emit();
  },
  setLastTickAt(atMs: number): void {
    // The readout is HH:MM:SS — skip updates inside the same second
    // so the legend does not re-render more than once a second.
    const prev = snapshot.lastTickAt;
    if (prev !== null && Math.floor(prev / 1000) === Math.floor(atMs / 1000)) {
      return;
    }
    snapshot = { ...snapshot, lastTickAt: atMs };
    emit();
  },
};
