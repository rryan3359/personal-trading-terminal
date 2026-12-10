'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { STORAGE_KEYS, loadJSON, saveJSON } from '@/lib/store';
import type { StockQuote } from '@/lib/stock-tickers';
import { BinanceTickerSocket } from '@/lib/ws/binance-tickers';
import { OkxPublicSocket } from '@/lib/ws/okx';
import { toOkxInstId } from '@/lib/datasources/okx';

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
  const [okxWsStatus, setOkxWsStatus] = useState<'connecting' | 'live' | 'reconnecting' | 'closed'>('connecting');
  const [okxHasTick, setOkxHasTick] = useState(false);
  const binanceSocket = useRef<BinanceTickerSocket | null>(null);
  const okxSocket = useRef<OkxPublicSocket | null>(null);
  const okxSubscriptions = useRef<string[]>([]);

  useEffect(() => {
    const socket = new BinanceTickerSocket();
    binanceSocket.current = socket;
    let cancelled = false;
    let gotTick = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const load = async () => {
      try {
        const res = await fetch(`/api/tickers?symbols=${encodeURIComponent(symbols.join(','))}`);
        if (!res.ok) return;
        const json = (await res.json()) as { tickers?: Array<{ symbol: string; lastPrice: number; priceChangePercent: number }> };
        if (cancelled || !Array.isArray(json.tickers)) return;
        setPrices((prev) => {
          const next: Record<string, TickerPrice> = {};
          for (const symbol of symbols) if (prev[symbol]) next[symbol] = prev[symbol];
          for (const ticker of json.tickers ?? []) next[ticker.symbol] = { price: ticker.lastPrice, change: ticker.priceChangePercent };
          return next;
        });
      } catch { /* Keep last-known values and retry on the next fallback poll. */ }
    };
    const startFallback = () => {
      if (timer === null && !gotTick && symbols.length) { void load(); timer = setInterval(() => { if (!gotTick) void load(); }, TICKER_POLL_MS); }
    };
    const stopFallback = () => { if (timer !== null) clearInterval(timer); timer = null; };
    if (symbols.length) {
      startFallback();
      socket.connect((ticks) => {
        gotTick = true; stopFallback();
        setPrices((prev) => {
          const next = { ...prev };
          for (const tick of ticks) next[tick.symbol] = { price: tick.price, change: tick.change };
          return next;
        });
      }, (status) => { if (cancelled) return; if (status === 'reconnecting' || status === 'closed') { gotTick = false; startFallback(); } });
      socket.setSymbols(symbols);
    }
    return () => { cancelled = true; stopFallback(); socket.disconnect(); binanceSocket.current = null; };
  }, [symbols.join(',')]);

  useEffect(() => {
    const socket = new OkxPublicSocket();
    okxSocket.current = socket;
    let cancelled = false;
    socket.connect((status) => {
      if (cancelled) return;
      setOkxWsStatus(status);
      if (status === 'reconnecting' || status === 'closed') setOkxHasTick(false);
    });
    return () => { cancelled = true; socket.disconnect(); okxSocket.current = null; okxSubscriptions.current = []; };
  }, []);

  useEffect(() => {
    const next = [...new Set(okxSymbols.map(toOkxInstId).filter((v): v is string => v !== null))];
    const previous = okxSubscriptions.current;
    const removed = previous.filter((id) => !next.includes(id));
    const added = next.filter((id) => !previous.includes(id));
    if (removed.length) okxSocket.current?.unsubscribeTickers(removed);
    if (added.length) okxSocket.current?.subscribeTickers(added, (tick) => {
      setOkxHasTick(true);
      const symbol = okxSymbols.find((s) => toOkxInstId(s) === tick.instId);
      if (symbol) setOkxPrices((prev) => ({ ...prev, [symbol]: { price: tick.price, change: tick.changePct } }));
    });
    okxSubscriptions.current = next;
  }, [okxSymbols.join(',')]);

  useEffect(() => {
    if (!okxSymbols.length) { queueMicrotask(() => setOkxPrices({})); return; }
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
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
      } catch { /* REST fallback retries; current quotes remain available. */ }
    };
    const shouldFallback = okxWsStatus !== 'live' || !okxHasTick;
    const start = () => { if (shouldFallback && timer === null) { void load(); timer = setInterval(() => { if (shouldFallback) void load(); }, STOCK_QUOTE_POLL_MS); } };
    start();
    // Reconnect status is observed by the socket; a successful ticker frame
    // proves the feed is flowing and stops fallback polling for this set.
    const instIds = okxSymbols.map(toOkxInstId).filter((v): v is string => v !== null);
    okxSocket.current?.subscribeTickers(instIds, (tick) => {
      setOkxHasTick(true);
      if (timer !== null) clearInterval(timer);
      timer = null;
      const symbol = okxSymbols.find((s) => toOkxInstId(s) === tick.instId);
      if (symbol) setOkxPrices((prev) => ({ ...prev, [symbol]: { price: tick.price, change: tick.changePct } }));
    });
    return () => { cancelled = true; if (timer !== null) clearInterval(timer); };
  }, [okxSymbols.join(','), okxWsStatus, okxHasTick]);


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
