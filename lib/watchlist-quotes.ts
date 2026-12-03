/**
 * lib/watchlist-quotes.ts — shared watchlist quote polling.
 *
 * Extracted verbatim from Watchlist.tsx (2026-12-03 redesign) so the
 * desktop panel and the mobile full page poll the same way instead of
 * duplicating the logic: crypto rows poll the 24h ticker
 * (GET /api/tickers, 5s); stock/index rows poll Yahoo daily quotes
 * (GET /api/klines interval=1d limit=2, 30s, narrow day-quantized
 * window). "—" until the first quote lands; last-known kept on
 * failure. Quotes are display-only.
 */

'use client';

import { useEffect, useState } from 'react';
import {
  quoteFromDailyBars,
  quoteWindowStart,
  type StockQuote,
} from '@/lib/stock-tickers';

/** 24h ticker refresh interval for the crypto price / change columns. */
export const TICKER_POLL_MS = 5000;
/** Yahoo daily-quote refresh interval for the stock/index columns.
 *  The server-side 1d cache TTL is 5 min, so a 30s cadence costs at
 *  most one upstream Yahoo call per ticker per 5 min. */
export const STOCK_QUOTE_POLL_MS = 30_000;

export interface TickerPrice {
  price: number;
  change: number;
}

export interface WatchlistQuotes {
  /** Last-known 24h ticker per crypto symbol (kept on fetch failure). */
  prices: Record<string, TickerPrice>;
  /** Last-known daily quote per stock/index ticker (kept on failure). */
  stockQuotes: Record<string, StockQuote>;
}

export function useWatchlistQuotes(
  symbols: string[],
  stockSymbols: string[],
): WatchlistQuotes {
  const [prices, setPrices] = useState<Record<string, TickerPrice>>({});
  const [stockQuotes, setStockQuotes] = useState<
    Record<string, StockQuote>
  >({});

  // Poll the 24h ticker for the listed symbols so the price / change
  // columns stay live (same Binance public host as /api/klines).
  useEffect(() => {
    if (symbols.length === 0) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(
          `/api/tickers?symbols=${symbols.join(',')}`,
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          tickers?: Array<{
            symbol: string;
            lastPrice: number;
            priceChangePercent: number;
          }>;
        };
        if (cancelled || !Array.isArray(json.tickers)) return;
        setPrices((prev) => {
          const next = { ...prev };
          for (const t of json.tickers ?? []) {
            next[t.symbol] = {
              price: t.lastPrice,
              change: t.priceChangePercent,
            };
          }
          return next;
        });
      } catch {
        // Keep the last-known prices; the next poll retries.
      }
    };
    load();
    const id = setInterval(load, TICKER_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbols]);

  // Poll daily quotes for the stock/index rows (Yahoo, 30s). One
  // /api/klines call per ticker (interval=1d limit=2, narrow
  // day-quantized window — never the 5-year default range). The
  // dispatcher cache (1d TTL 5 min) keeps upstream Yahoo calls to at
  // most one per ticker per 5 min.
  useEffect(() => {
    if (stockSymbols.length === 0) return;
    let cancelled = false;
    const load = async () => {
      const startTime = quoteWindowStart();
      const settled = await Promise.allSettled(
        stockSymbols.map(async (ticker) => {
          const res = await fetch(
            `/api/klines?source=yahoo&symbol=${encodeURIComponent(ticker)}&interval=1d&limit=2&startTime=${startTime}`,
          );
          if (!res.ok) return null;
          const json = (await res.json()) as {
            klines?: Array<{
              timestamp: number;
              open: number;
              high: number;
              low: number;
              close: number;
              volume: number;
            }>;
          };
          if (!Array.isArray(json.klines)) return null;
          return { ticker, quote: quoteFromDailyBars(json.klines) };
        }),
      );
      if (cancelled) return;
      setStockQuotes((prev) => {
        const next: Record<string, StockQuote> = {};
        // Prune tickers that left the list.
        for (const t of stockSymbols) {
          if (prev[t] !== undefined) next[t] = prev[t];
        }
        for (const r of settled) {
          if (r.status !== 'fulfilled' || r.value === null) continue;
          if (r.value.quote !== null) next[r.value.ticker] = r.value.quote;
        }
        return next;
      });
    };
    load();
    const id = setInterval(load, STOCK_QUOTE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [stockSymbols]);

  return { prices, stockQuotes };
}
