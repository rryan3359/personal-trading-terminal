/**
 * components/MobileMiniQuoteBar.tsx — mobile-only mini quote bar.
 *
 * Current symbol + price + today's change% + sparkline, on the
 * watchlist / menu tabs — NEVER on the chart tab (2026-12-04,
 * Ryan: the top-right chevron minimises the chart into this bar
 * instead). Tap anywhere → chart tab (the `^` chevron is the same
 * action; no expand panel in batch 1).
 *
 * Frosted capsule (2026-12-04, Ryan): a floating rounded-full pill
 * with side margins, semi-transparent frosted glass — the same
 * tokens as the bottom nav — not a full-width dark bar. It mounts
 * when leaving the chart, so it fades/slides in (`mini-bar-in`
 * keyframe in globals.css, 200 ms).
 *
 * Price / change%: the same sources as the watchlist rows — crypto:
 * /api/tickers (5s poll); Yahoo: the 1d quote (/api/klines
 * interval=1d limit=2, 30s poll). "—" until the first quote lands.
 * Sparkline: last ~30 closes of the CURRENT chart interval
 * (/api/klines limit=30), fetched on symbol/interval change + 30s
 * refresh. No new data sources.
 */

'use client';

import { useEffect, useState } from 'react';
import CryptoIcon from '@/components/CryptoIcon';
import { baseAssetOf } from '@/lib/crypto-icons';
import { iconColorFor } from '@/lib/watchlist-ui';
import { formatPrice } from '@/lib/format';
import {
  quoteFromDailyBars,
  quoteWindowStart,
  type StockQuote,
} from '@/lib/stock-tickers';
import type { SymbolInfo } from '@/lib/symbols';
import type { DataSourceId, Interval } from '@/lib/types';

const SPARKLINE_POLL_MS = 30_000;

function sparklinePoints(closes: number[]): string {
  const w = 64;
  const h = 22;
  if (closes.length < 2) return '';
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min || 1;
  return closes
    .map((c, i) => {
      const x = (i / (closes.length - 1)) * w;
      const y = h - 2 - ((c - min) / span) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

export default function MobileMiniQuoteBar({
  symbol,
  source,
  interval,
  symbolList,
  onTap,
}: {
  symbol: string;
  source: DataSourceId;
  interval: Interval;
  symbolList: SymbolInfo[] | null;
  onTap: () => void;
}) {
  const [cryptoTick, setCryptoTick] = useState<{
    price: number;
    change: number;
  } | null>(null);
  const [stockQuote, setStockQuote] = useState<StockQuote | null>(null);
  const [closes, setCloses] = useState<number[]>([]);

  // Crypto price / 24h change (same endpoint as the watchlist rows).
  useEffect(() => {
    if (source !== 'binance') return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(
          `/api/tickers?symbols=${encodeURIComponent(symbol)}`,
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          tickers?: Array<{
            symbol: string;
            lastPrice: number;
            priceChangePercent: number;
          }>;
        };
        if (cancelled) return;
        const t = json.tickers?.[0];
        if (t) {
          setCryptoTick({ price: t.lastPrice, change: t.priceChangePercent });
        }
      } catch {
        // Keep the last-known quote; the next poll retries.
      }
    };
    load();
    const id = setInterval(load, 5000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbol, source]);

  // Yahoo daily quote (same narrow 1d window as the watchlist rows).
  useEffect(() => {
    if (source !== 'yahoo') return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(
          `/api/klines?source=yahoo&symbol=${encodeURIComponent(symbol)}&interval=1d&limit=2&startTime=${quoteWindowStart()}`,
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          klines?: Array<{ close: number }>;
        };
        if (cancelled || !Array.isArray(json.klines)) return;
        const quote = quoteFromDailyBars(
          json.klines as Array<{
            timestamp: number;
            open: number;
            high: number;
            low: number;
            close: number;
            volume: number;
          }>,
        );
        if (quote !== null) setStockQuote(quote);
      } catch {
        // Keep the last-known quote; the next poll retries.
      }
    };
    load();
    const id = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbol, source]);

  // Sparkline: last ~30 closes of the current interval.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(
          `/api/klines?source=${source}&symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=30`,
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          klines?: Array<{ close: number }>;
        };
        if (cancelled || !Array.isArray(json.klines)) return;
        setCloses(json.klines.map((k) => k.close));
      } catch {
        // Keep the last sparkline; the next poll retries.
      }
    };
    load();
    const id = setInterval(load, SPARKLINE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbol, source, interval]);

  const price = source === 'binance' ? cryptoTick?.price : stockQuote?.price;
  const changePct =
    source === 'binance' ? cryptoTick?.change : stockQuote?.changePct;
  const up = (changePct ?? 0) >= 0;
  const changeColor =
    changePct === null || changePct === undefined
      ? 'text-tv-muted'
      : up
        ? 'text-tv-up'
        : 'text-tv-down';
  const points = sparklinePoints(closes);
  const sparkUp =
    closes.length >= 2
      ? closes[closes.length - 1] >= closes[0]
      : true;
  const info = symbolList?.find((i) => i.symbol === symbol);
  const isCrypto = source === 'binance';

  return (
    <button
      type="button"
      data-testid="mobile-mini-quote-bar"
      onClick={onTap}
      className="pointer-events-auto flex w-full shrink-0 animate-[mini-bar-in_200ms_ease-out] items-center gap-2 rounded-full border border-[#2a2e39]/60 bg-[#000000]/10 px-3 py-2 text-left shadow-2xl backdrop-blur-xl md:hidden"
    >
      {isCrypto ? (
        <CryptoIcon
          baseAsset={info?.baseAsset ?? baseAssetOf(symbol)}
          letter={symbol[0] ?? '?'}
          sizeClass="h-6 w-6"
          textClass="text-[11px]"
          bgColor={iconColorFor(symbol)}
        />
      ) : (
        <span
          aria-hidden
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-tv-text-strong"
          style={{ backgroundColor: iconColorFor(symbol) }}
        >
          {symbol[0] ?? '?'}
        </span>
      )}
      <span className="truncate text-xs font-bold text-tv-text-strong">
        {symbol}
      </span>
      <span className="shrink-0 text-xs font-medium tabular-nums text-tv-text-strong">
        {price !== undefined ? formatPrice(price) : '—'}
      </span>
      <span className={`shrink-0 text-xs tabular-nums ${changeColor}`}>
        {changePct !== null && changePct !== undefined
          ? `${up ? '+' : ''}${changePct.toFixed(2)}%`
          : '—'}
      </span>
      <span className="min-w-0 flex-1" aria-hidden />
      {points !== '' && (
        <svg
          width="64"
          height="22"
          viewBox="0 0 64 22"
          className="shrink-0"
          aria-hidden="true"
        >
          <polyline
            points={points}
            fill="none"
            stroke={sparkUp ? '#26a69a' : '#ef5350'}
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      )}
      <span aria-hidden className="shrink-0 text-xs text-tv-muted">
        ^
      </span>
    </button>
  );
}
