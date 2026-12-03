/**
 * Shared Yahoo-ticker helpers for the watchlist + add-symbol dialog.
 *
 * The watchlist stores tickers in bare form: '2330', 'AAPL', '^TWII'
 * (the Yahoo adapter re-derives .TW/.TWO itself, and `^`-prefixed
 * index symbols pass through as-is). All classification here works on
 * that bare form.
 */

import type { Kline } from './types';

/** Canonical stock ticker: uppercased, whitespace stripped, and any
 * `.TW` / `.TWO` suffix removed. A `^`-prefixed index symbol (^TWII)
 * passes through unchanged. (Moved here from Watchlist.tsx so the
 * dialog can share it; Watchlist re-exports it for page.tsx and
 * MobileCapsules.tsx.) */
export function normalizeStockTicker(ticker: string): string {
  return ticker
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/\.TW$|\.TWO$/, '');
}

/** Watchlist group a Yahoo ticker belongs to. */
export type StockGroup = 'tw' | 'us' | 'index';

/** Group labels as shown in the watchlist headers / dialog chips. */
export const STOCK_GROUP_LABELS: Record<StockGroup, string> = {
  tw: '台股',
  us: '美股',
  index: '指數',
};

/**
 * Classify a (bare) ticker: `^`-prefixed → 指數， all digits → 台股，
 * letters only → 美股. Anything else (e.g. 'BRK.B', 'BTC-USD') is not
 * servable through our Yahoo path and returns null rather than a guess.
 */
export function classifyTicker(ticker: string): StockGroup | null {
  const t = normalizeStockTicker(ticker);
  if (t.startsWith('^')) return 'index';
  if (/^\d+$/.test(t)) return 'tw';
  if (/^[A-Z]+$/.test(t)) return 'us';
  return null;
}

/**
 * Format check for the stock quick-add input and the dialog's free-text
 * add (same rule as the old submitStock, plus the `^` index prefix):
 * optional leading `^`, then 1–12 letters/digits.
 */
export function isStockTickerFormat(ticker: string): boolean {
  const t = normalizeStockTicker(ticker);
  return /^\^?[A-Z0-9]{1,12}$/.test(t);
}

const DAY_MS = 86_400_000;

/**
 * Quantized startTime for a watchlist quote fetch: the UTC-day floor of
 * now, 7 days back. The quantization is load-bearing: the dispatcher
 * cache key includes startTime, so an unquantized `Date.now()` value
 * would change the key on every 30s poll and defeat the cache (every
 * poll would hit Yahoo upstream). With this, the key is stable within
 * a UTC day and the 1d TTL (5 min) actually applies.
 */
export function quoteWindowStart(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / DAY_MS) * DAY_MS - 7 * DAY_MS;
}

export interface StockQuote {
  /** Latest close (the forming bar's close is the current price). */
  price: number;
  /** Latest close − previous close; null when fewer than 2 bars. */
  change: number | null;
  /** change / previous close × 100; null when fewer than 2 bars. */
  changePct: number | null;
}

/**
 * Derive a watchlist quote from the last two daily bars (the quote poll
 * fetches interval=1d limit=2). Never throws for short/empty input:
 * 0 bars → null, 1 bar → price only with null change.
 */
export function quoteFromDailyBars(bars: Kline[]): StockQuote | null {
  if (bars.length === 0) return null;
  const last = bars[bars.length - 1];
  if (bars.length < 2) {
    return { price: last.close, change: null, changePct: null };
  }
  const prev = bars[bars.length - 2];
  if (prev.close === 0) {
    return { price: last.close, change: null, changePct: null };
  }
  const change = last.close - prev.close;
  return { price: last.close, change, changePct: (change / prev.close) * 100 };
}
