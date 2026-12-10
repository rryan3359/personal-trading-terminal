'use client';

/**
 * ChartLegend.tsx — top-left legend (OHLC + indicator values +
 * live-feed status), moved verbatim from components/Chart.tsx in
 * MASTER TASK Phase 3 Step 1 (origin: Phase 1 step 2b). It owns the
 * hover state: the crosshair throttle publishes to it through
 * `subscribeHover`, so a hover update re-renders only this small
 * subtree — never the whole Chart. It re-renders only when its
 * props change (symbol / interval / indicators / lastKline /
 * loadError / connection / lastTick) or the hover target changes.
 *
 * The live-feed status ("Binance WS ● 即時 最後 tick …") sits next
 * to the symbol name here since 2026-12-11 (Ryan): it moved out of
 * the deleted status bar. The candle countdown ("收線 …") was
 * removed the same day (Ryan: "先刪掉") — CandleCountdown.tsx is
 * now unreferenced; do not re-add the countdown without Ryan.
 */
import { memo, useEffect, useState } from 'react';
import type { Chart, KLineData } from 'klinecharts';
import type { Interval, DataSourceId } from '@/lib/types';
import { INTERVAL_LABELS } from '@/lib/types';
import { formatPrice } from '@/lib/format';
import { STATUS_META } from '@/components/Toolbar';
import type { BinanceSocketStatus } from '@/lib/ws/binance';
import type { HoverTarget } from '@/lib/chart-crosshair';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Local wall-clock HH:MM:SS for the last-tick readout. */
function formatHMS(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}


interface ChartLegendProps {
  symbol: string;
  interval: Interval;
  /** Data source for the label ('binance' / 'yahoo' / 'okx'). */
  source: DataSourceId;
  /** Indicator names currently enabled, e.g. ["MA", "VOL"]. */
  indicators: string[];
  /** Last loaded / live candle (legend fallback when not hovering). */
  lastKline: KLineData | null;
  loadError: string | null;
  /** Stable accessor for the chart instance (reads Chart's own ref
   * inside the callback, never a ref read during Legend's render). */
  getChart: () => Chart | null;
  subscribeHover: (fn: (t: HoverTarget) => void) => () => void;
  /** Candle up/down colours (follow the appearance settings). */
  upColor?: string;
  downColor?: string;
  /** Muted label colour (axis text colour). */
  labelColor?: string;
  /**
   * Live-feed status, moved here from the deleted status bar
   * (2026-12-11, Ryan): shown next to the symbol name.
   * connectionStatus is the socket state; lastTickAt is the
   * wall-clock ms of the last live tick (null before the first
   * tick); okxTransport picks the OKX label (WS vs 輪詢).
   */
  connectionStatus?: BinanceSocketStatus;
  lastTickAt?: number | null;
  okxTransport?: 'ws' | 'rest' | null;
  /**
   * Bumps whenever the indicators effect (re)creates indicators, so
   * the memo re-renders after the new indicator's calc results exist.
   * Without it, toggling an indicator on leaves its legend row
   * missing until the next hover/prop change: the render that
   * carries the new `indicators` prop runs BEFORE the effect that
   * creates the indicator, and memo then blocks every later render
   * whose props are unchanged. Not displayed; only breaks the memo.
   */
  indicatorTick?: number;
}

/**
 * Top-left legend (OHLC + indicator values + live-feed status),
 * extracted from Chart in Phase 1 step 2b as an independent memoized
 * component. It owns the hover state: the crosshair throttle publishes
 * to it through `subscribeHover`, so a hover update re-renders only
 * this small subtree — never the whole Chart. It re-renders only when
 * its props change (symbol / interval / indicators / lastKline /
 * loadError / connection / lastTick) or the hover target changes.
 */
const ChartLegend = memo(function ChartLegend({
  symbol,
  interval,
  source,
  indicators,
  lastKline,
  loadError,
  getChart,
  subscribeHover,
  upColor = '#26a69a',
  downColor = '#ef5350',
  labelColor = '#787b86',
  connectionStatus = 'closed',
  lastTickAt = null,
  okxTransport = null,
}: ChartLegendProps) {
  // Hover starts empty: no crosshair event can precede this mount,
  // and symbol switches clear it through the subscription below.
  const [hover, setHover] = useState<HoverTarget>({
    kline: null,
    index: null,
  });
  useEffect(() => subscribeHover(setHover), [subscribeHover]);

  // Legend candle: the hovered candle while the crosshair is on the
  // chart, otherwise the last candle. Its change is vs its own open.
  const legendKline = hover.kline ?? lastKline;
  const legendChangePct =
    legendKline !== null && legendKline.open !== 0
      ? ((legendKline.close - legendKline.open) / legendKline.open) * 100
      : 0;

  // ---- live-feed status (ex-status bar) ---------------------------
  // Transport label, same wording as the old status bar: Yahoo is
  // REST polling, OKX shows WS vs 輪詢 by its live transport,
  // Binance is WS. The dot + text come from Toolbar's STATUS_META
  // so the legend and the top bar never disagree.
  const transportLabel =
    source === 'yahoo'
      ? 'Yahoo 輪詢'
      : source === 'okx'
        ? okxTransport === 'ws'
          ? 'OKX WS'
          : 'OKX 輪詢'
        : 'Binance WS';
  const status = STATUS_META[connectionStatus];
  const lastTickText = lastTickAt !== null ? formatHMS(lastTickAt) : '—';

  // ---- legend indicator values ---------------------------------------
  // Read straight from klinecharts' own computed results (never
  // re-computed here, so the numbers always match the drawn lines).
  // result[i] holds the indicator's values for dataList[i]; each
  // figure is one line keyed into that row. Line colours come from
  // the theme (styles.indicator.lines[i], verified at runtime); the
  // volume bar takes the candle's up/down colour, like the drawn bar.
  const legendChart = getChart();
  const legendIndex =
    hover.index ??
    (legendChart ? legendChart.getDataList().length - 1 : -1);
  const legendIndicators: Array<{
    name: string;
    values: Array<{ label: string; text: string; color: string }>;
  }> = (() => {
    const chart = legendChart;
    if (!chart || legendIndex < 0) return [];
    const list = chart.getDataList();
    if (legendIndex >= list.length) return [];
    const lineColors = chart.getStyles().indicator?.lines ?? [];
    const rows: Array<{
      name: string;
      values: Array<{ label: string; text: string; color: string }>;
    }> = [];
    for (const ind of chart.getIndicators()) {
      if (!indicators.includes(ind.name)) continue;
      const row = ind.result?.[legendIndex] as
        | Record<string, unknown>
        | undefined;
      if (!row) continue;
      const values: Array<{ label: string; text: string; color: string }> =
        [];
      for (let fi = 0; fi < ind.figures.length; fi += 1) {
        const fig = ind.figures[fi];
        const v = row[fig.key];
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        let text: string;
        if (ind.shouldFormatBigNumber) {
          // klinecharts' formatBigNumber only compacts >= 1000 (1.23K);
          // below that it returns the raw float, so format small
          // volumes to 2 decimals ourselves.
          text =
            Math.abs(v) >= 1000
              ? chart.getFormatter().formatBigNumber(v)
              : v.toFixed(2);
        } else if (ind.series === 'price') {
          text = formatPrice(v);
        } else {
          text = v.toFixed(2);
        }
        const color =
          fig.type === 'bar'
            ? legendChangePct >= 0
              ? upColor
              : downColor
            : (lineColors[fi]?.color ?? '#b2b5be');
        values.push({
          label: (fig.title ?? fig.key).replace(/:\s*$/, ''),
          text,
          color,
        });
      }
      if (values.length > 0) {
        rows.push({ name: ind.shortName || ind.name, values });
      }
    }
    return rows;
  })();

  if (legendKline === null || loadError !== null) return null;
  return (
    <div className="pointer-events-none absolute left-2 top-14 z-10 leading-snug md:left-3 md:top-2">
      <div className="text-xs font-semibold text-tv-text-strong md:text-[13px]">
        {symbol} · {INTERVAL_LABELS[interval]} · {source === 'yahoo' ? 'Yahoo Finance' : source === 'okx' ? 'OKX' : 'Binance'}
        <span
          data-testid="legend-connection"
          className="font-normal text-tv-muted"
        >
          {' '}· {transportLabel}{' '}
          <span
            className={`inline-block h-2 w-2 rounded-full align-middle ${status.dot}`}
            aria-hidden="true"
          />{' '}
          {status.text}{' '}
          <span className="font-mono tabular-nums">最後 tick {lastTickText}</span>
        </span>
      </div>
      <div className="text-[11px] text-tv-text-2">
        開 {formatPrice(legendKline.open)} 高 {formatPrice(legendKline.high)}{' '}
        低 {formatPrice(legendKline.low)} 收{' '}
        <span
          style={{ color: legendChangePct >= 0 ? upColor : downColor }}
        >
          {formatPrice(legendKline.close)}{' '}
          {legendChangePct >= 0 ? '+' : ''}
          {legendChangePct.toFixed(2)}%
        </span>
      </div>
      {legendIndicators.map((row) => (
        <div
          key={row.name}
          // The VOL row shows on mobile too now: VOL lives in the
          // candle pane (no separate volume pane below any more) and
          // the built-in canvas indicator tooltips are hidden, so
          // there is nothing left for it to collide with — and the
          // legend is the only place VOL numbers appear.
          className="text-[11px]"
          data-testid={`legend-indicator-${row.name}`}
        >
          <span style={{ color: labelColor }}>{row.name} </span>
          {row.values.map((v) => (
            <span
              key={v.label}
              className="tabular-nums"
              style={{ color: v.color }}
            >
              {v.label} {v.text}{' '}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
});

export default ChartLegend;
