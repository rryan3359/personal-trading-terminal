'use client';

import { useCallback, useEffect, useState } from 'react';
import { STORAGE_KEYS, loadJSON, saveJSON } from '@/lib/store';
import type { StockQuote } from '@/lib/stock-tickers';

export const TICKER_POLL_MS = 5000;
export const STOCK_QUOTE_POLL_MS = 30_000;

export interface TickerPrice { price: number; change: number }

export interface WatchlistQuotes {
  prices: Record<string, TickerPrice>;
  stockQuotes: Record<string, StockQuote>;
  okxPrices: Record<string, TickerPrice>;
  refreshStockQuote: (ticker: string) => void;
}

function validStockQuotes(value: unknown): Record<string, StockQuote> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const valid: Record<string, StockQuote> = {};
  for (const [ticker, item] of Object.entries(value)) {
    if (item === null || typeof item !== 'object') continue;
    const quote = item as Record<string, unknown>;
    const changeValid = (v: unknown) => v === null || typeof v === 'number';
    if (typeof quote.price !== 'number' || !Number.isFinite(quote.price) ||
      !changeValid(quote.change) || !changeValid(quote.changePct)) continue;
    valid[ticker] = {
      price: quote.price,
      change: quote.change as number | null,
      changePct: quote.changePct as number | null,
    };
  }
  return valid;
}

export function useWatchlistQuotes(
  symbols: string[],
  stockSymbols: string[],
  okxSymbols: string[] = [],
): WatchlistQuotes {
  const [prices, setPrices] = useState<Record<string, TickerPrice>>({});
  const [stockQuotes, setStockQuotes] = useState<Record<string, StockQuote>>(() =>
    typeof window === 'undefined'
      ? {}
      : validStockQuotes(loadJSON<unknown>(STORAGE_KEYS.lastStockQuotes, {})),
  );
  const [okxPrices, setOkxPrices] = useState<Record<string, TickerPrice>>({});

  useEffect(() => {
    if (symbols.length === 0) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/tickers?symbols=${symbols.join(',')}`);
        if (!res.ok) return;
        const json = (await res.json()) as { tickers?: Array<{ symbol: string; lastPrice: number; priceChangePercent: number }> };
        if (cancelled || !Array.isArray(json.tickers)) return;
        setPrices((prev) => {
          const next: Record<string, TickerPrice> = {};
          for (const symbol of symbols) if (prev[symbol]) next[symbol] = prev[symbol];
          for (const ticker of json.tickers ?? []) next[ticker.symbol] = { price: ticker.lastPrice, change: ticker.priceChangePercent };
          return next;
        });
      } catch { /* Keep the last-known prices; the next poll retries. */ }
    };
    void load();
    const id = setInterval(load, TICKER_POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [symbols]);

  useEffect(() => {
    if (okxSymbols.length === 0) {
      queueMicrotask(() => setOkxPrices({}));
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/quotes?source=okx&symbols=${encodeURIComponent(okxSymbols.join(','))}`);
        if (!res.ok) return;
        const json = (await res.json()) as { quotes?: Array<{ symbol: string; price: number; changePct: number | null }> };
        if (cancelled || !Array.isArray(json.quotes)) return;
        setOkxPrices((prev) => {
          const next: Record<string, TickerPrice> = {};
          for (const symbol of okxSymbols) if (prev[symbol]) next[symbol] = prev[symbol];
          for (const quote of json.quotes ?? []) if (quote.changePct !== null) next[quote.symbol] = { price: quote.price, change: quote.changePct };
          return next;
        });
      } catch { /* Keep the last-known prices; the next poll retries. */ }
    };
    void load();
    const id = setInterval(load, STOCK_QUOTE_POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [okxSymbols]);

  const refreshStockQuote = useCallback((ticker: string) => {
    const clean = ticker.trim().toUpperCase();
    if (!clean) return;
    void fetch(`/api/quotes?source=yahoo&symbols=${encodeURIComponent(clean)}`)
      .then(async (res) => res.ok ? res.json() as Promise<{ quotes?: Array<StockQuote & { symbol: string }> }> : null)
      .then((json) => {
        const quote = json?.quotes?.find((item) => item.symbol === clean);
        if (!quote) return;
        setStockQuotes((prev) => {
          const next = { ...prev, [clean]: { price: quote.price, change: quote.change, changePct: quote.changePct } };
          saveJSON(STORAGE_KEYS.lastStockQuotes, next);
          return next;
        });
      })
      .catch(() => { /* Keep the last-known quote. */ });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const cached = validStockQuotes(loadJSON<unknown>(STORAGE_KEYS.lastStockQuotes, {}));
    queueMicrotask(() => {
      if (!cancelled) setStockQuotes((prev) => ({ ...cached, ...prev }));
    });
    const fillMissing = async () => {
      const missing = stockSymbols.filter((ticker) => cached[ticker] === undefined);
      if (missing.length === 0) return;
      try {
        const res = await fetch(`/api/quotes?source=yahoo&symbols=${encodeURIComponent(missing.join(','))}`);
        if (!res.ok) return;
        const json = (await res.json()) as { quotes?: Array<StockQuote & { symbol: string }> };
        if (cancelled || !Array.isArray(json.quotes)) return;
        setStockQuotes((prev) => {
          const next = { ...prev };
          for (const quote of json.quotes ?? []) next[quote.symbol] = { price: quote.price, change: quote.change, changePct: quote.changePct };
          return next;
        });
      } catch { /* Cached quotes remain available; a row tap refreshes. */ }
    };
    void fillMissing();
    return () => { cancelled = true; };
  }, [stockSymbols]);

  useEffect(() => {
    queueMicrotask(() => setStockQuotes((prev) => {
      const next: Record<string, StockQuote> = {};
      for (const ticker of stockSymbols) if (prev[ticker] !== undefined) next[ticker] = prev[ticker];
      return next;
    }));
  }, [stockSymbols]);

  useEffect(() => {
    if (Object.keys(stockQuotes).length === 0) return;
    saveJSON(STORAGE_KEYS.lastStockQuotes, stockQuotes);
  }, [stockQuotes]);

  return { prices, stockQuotes, okxPrices, refreshStockQuote };
}
