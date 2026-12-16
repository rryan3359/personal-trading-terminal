'use client';

/**
 * watchlist-quotes.ts — watchlist quote feeds (Binance tickers, OKX
 * tickers, Yahoo stock quotes) behind an external store.
 *
 * 2026-12-12 drawing-lag round 2: the quotes used to be React state
 * in app/page.tsx, so every Binance ticker frame (24 symbols, each
 * ~1/s, delivered separately) re-rendered the whole page tree —
 * Chart included — and collided with drag frames (measured body
 * drag 16.5 FPS ticks-on vs 48.3 FPS ticks-off, 6x CPU throttle,
 * one rectangle). Now the page only owns the stable store object;
 * Watchlist / MobileWatchlistPage subscribe directly, and ticker
 * updates are batched into one store flush per 500ms (each symbol
 * ticks ~1/s, so no per-symbol update is dropped, display lag is
 * at most 500ms; the chart's own candle/price-line feed is a
 * separate socket and stays real-time).
 *
 * 2026-12-17 polling diet (Ryan): both REST fallbacks (Binance
 * /api/tickers, OKX /api/quotes) pause while the document is
 * hidden and refetch immediately on visible; tickers fallback
 * cadence 5s -> 15s. Sockets and the chart feed are untouched.
 * (Chart REST polling was already visibility-gated in Chart.tsx /
 * chart-engine setChartVisible.)
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { STORAGE_KEYS, loadJSON, saveJSON } from '@/lib/store';
import type { StockQuote } from '@/lib/stock-tickers';
import { BinanceTickerSocket } from '@/lib/ws/binance-tickers';
import { OkxPublicSocket } from '@/lib/ws/okx';
import { toOkxInstId } from '@/lib/datasources/okx';

/**
 * REST fallback poll cadence for /api/tickers (only runs while the
 * Binance ticker socket has produced no tick). 15s since 2026-12-17
 * (Ryan): 5s fallback across open tabs burned the Vercel Hobby
 * function-invocation quota; the socket is the real-time path and
 * the chart feed is unaffected.
 */
export const TICKER_POLL_MS = 15_000;
export const STOCK_QUOTE_POLL_MS = 30_000;
/** Ticker display batching window (see header). */
const TICKER_FLUSH_MS = 500;

export interface TickerPrice { price: number; change: number }

export interface WatchlistQuotes {
  prices: Record<string, TickerPrice>;
  stockQuotes: Record<string, StockQuote>;
  okxPrices: Record<string, TickerPrice>;
}

export interface WatchlistQuotesStore {
  subscribe: (fn: () => void) => () => void;
  getSnapshot: () => WatchlistQuotes;
  getServerSnapshot: () => WatchlistQuotes;
}

const EMPTY_SNAPSHOT: WatchlistQuotes = {
  prices: {},
  stockQuotes: {},
  okxPrices: {},
};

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

interface QuotesStoreInternal extends WatchlistQuotesStore {
  update: (fn: (prev: WatchlistQuotes) => WatchlistQuotes) => void;
  queuePrices: (ticks: Array<{ symbol: string; price: number; change: number }>) => void;
  queueOkxPrice: (symbol: string, price: number, change: number) => void;
}

function createQuotesStore(): QuotesStoreInternal {
  let snapshot: WatchlistQuotes = {
    prices: {},
    stockQuotes:
      typeof window === 'undefined'
        ? {}
        : validStockQuotes(loadJSON<unknown>(STORAGE_KEYS.lastStockQuotes, {})),
    okxPrices: {},
  };
  const listeners = new Set<() => void>();
  const pendingPrices = new Map<string, TickerPrice>();
  const pendingOkx = new Map<string, TickerPrice>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const emit = () => {
    for (const fn of listeners) fn();
  };

  const update = (fn: (prev: WatchlistQuotes) => WatchlistQuotes) => {
    const next = fn(snapshot);
    if (next === snapshot) return;
    const stockChanged = next.stockQuotes !== snapshot.stockQuotes;
    snapshot = next;
    if (stockChanged && Object.keys(next.stockQuotes).length > 0) {
      saveJSON(STORAGE_KEYS.lastStockQuotes, next.stockQuotes);
    }
    emit();
  };

  const flush = () => {
    flushTimer = null;
    if (pendingPrices.size === 0 && pendingOkx.size === 0) return;
    const prices = pendingPrices.size
      ? { ...snapshot.prices, ...Object.fromEntries(pendingPrices) }
      : snapshot.prices;
    const okxPrices = pendingOkx.size
      ? { ...snapshot.okxPrices, ...Object.fromEntries(pendingOkx) }
      : snapshot.okxPrices;
    pendingPrices.clear();
    pendingOkx.clear();
    snapshot = { ...snapshot, prices, okxPrices };
    emit();
  };

  const scheduleFlush = () => {
    if (flushTimer === null) flushTimer = setTimeout(flush, TICKER_FLUSH_MS);
  };

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => EMPTY_SNAPSHOT,
    update,
    queuePrices(ticks) {
      for (const tick of ticks) {
        pendingPrices.set(tick.symbol, { price: tick.price, change: tick.change });
      }
      scheduleFlush();
    },
    queueOkxPrice(symbol, price, change) {
      pendingOkx.set(symbol, { price, change });
      scheduleFlush();
    },
  };
}

export function useWatchlistQuotes(
  symbols: string[],
  stockSymbols: string[],
  okxSymbols: string[] = [],
): { store: WatchlistQuotesStore; refreshStockQuote: (ticker: string) => void } {
  const [store] = useState<QuotesStoreInternal>(createQuotesStore);
  const [okxWsStatus, setOkxWsStatus] = useState<'connecting' | 'live' | 'reconnecting' | 'closed'>('connecting');
  const [okxHasTick, setOkxHasTick] = useState(false);
  const okxHasTickRef = useRef(false);
  const markOkxTick = useCallback(() => {
    if (!okxHasTickRef.current) {
      okxHasTickRef.current = true;
      setOkxHasTick(true);
    }
  }, []);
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
        store.update((prev) => {
          const prices: Record<string, TickerPrice> = {};
          for (const symbol of symbols) if (prev.prices[symbol]) prices[symbol] = prev.prices[symbol];
          for (const ticker of json.tickers ?? []) prices[ticker.symbol] = { price: ticker.lastPrice, change: ticker.priceChangePercent };
          return { ...prev, prices };
        });
      } catch { /* Keep last-known values and retry on the next fallback poll. */ }
    };
    const startFallback = () => {
      // No REST polling while the tab is hidden (2026-12-17): a
      // background tab must not burn server invocations. Becoming
      // visible restarts the fallback with an immediate refetch.
      if (timer === null && !gotTick && symbols.length && !document.hidden) { void load(); timer = setInterval(() => { if (!gotTick) void load(); }, TICKER_POLL_MS); }
    };
    const stopFallback = () => { if (timer !== null) clearInterval(timer); timer = null; };
    const onVisibilityChange = () => {
      if (document.hidden) stopFallback();
      else startFallback();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (symbols.length) {
      startFallback();
      socket.connect((ticks) => {
        gotTick = true; stopFallback();
        store.queuePrices(ticks);
      }, (status) => { if (cancelled) return; if (status === 'reconnecting' || status === 'closed') { gotTick = false; startFallback(); } });
      socket.setSymbols(symbols);
    }
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisibilityChange); stopFallback(); socket.disconnect(); binanceSocket.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols.join(',')]);

  useEffect(() => {
    const socket = new OkxPublicSocket();
    okxSocket.current = socket;
    let cancelled = false;
    socket.connect((status) => {
      if (cancelled) return;
      setOkxWsStatus(status);
      if (status === 'reconnecting' || status === 'closed') {
        okxHasTickRef.current = false;
        setOkxHasTick(false);
      }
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
      markOkxTick();
      const symbol = okxSymbols.find((s) => toOkxInstId(s) === tick.instId);
      if (symbol) store.queueOkxPrice(symbol, tick.price, tick.changePct);
    });
    okxSubscriptions.current = next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [okxSymbols.join(',')]);

  useEffect(() => {
    if (!okxSymbols.length) {
      queueMicrotask(() => store.update((prev) => ({ ...prev, okxPrices: {} })));
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const load = async () => {
      try {
        const res = await fetch(`/api/quotes?source=okx&symbols=${encodeURIComponent(okxSymbols.join(','))}`);
        if (!res.ok) return;
        const json = (await res.json()) as { quotes?: Array<{ symbol: string; price: number; changePct: number | null }> };
        if (cancelled || !Array.isArray(json.quotes)) return;
        store.update((prev) => {
          const okxPrices: Record<string, TickerPrice> = {};
          for (const symbol of okxSymbols) if (prev.okxPrices[symbol]) okxPrices[symbol] = prev.okxPrices[symbol];
          for (const quote of json.quotes ?? []) if (quote.changePct !== null) okxPrices[quote.symbol] = { price: quote.price, change: quote.changePct };
          return { ...prev, okxPrices };
        });
      } catch { /* REST fallback retries; current quotes remain available. */ }
    };
    const shouldFallback = okxWsStatus !== 'live' || !okxHasTick;
    const stop = () => { if (timer !== null) clearInterval(timer); timer = null; };
    // Same hidden-tab rule as the Binance fallback: no REST polling
    // while hidden; visible restarts with an immediate refetch.
    const start = () => { if (shouldFallback && timer === null && !document.hidden) { void load(); timer = setInterval(() => { if (shouldFallback) void load(); }, STOCK_QUOTE_POLL_MS); } };
    const onVisibilityChange = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    start();
    // Reconnect status is observed by the socket; a successful ticker frame
    // proves the feed is flowing and stops fallback polling for this set.
    const instIds = okxSymbols.map(toOkxInstId).filter((v): v is string => v !== null);
    okxSocket.current?.subscribeTickers(instIds, (tick) => {
      markOkxTick();
      stop();
      const symbol = okxSymbols.find((s) => toOkxInstId(s) === tick.instId);
      if (symbol) store.queueOkxPrice(symbol, tick.price, tick.changePct);
    });
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisibilityChange); stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [okxSymbols.join(','), okxWsStatus, okxHasTick]);

  const refreshStockQuote = useCallback((ticker: string) => {
    const clean = ticker.trim().toUpperCase();
    if (!clean) return;
    void fetch(`/api/quotes?source=yahoo&symbols=${encodeURIComponent(clean)}`)
      .then(async (res) => res.ok ? res.json() as Promise<{ quotes?: Array<StockQuote & { symbol: string }> }> : null)
      .then((json) => {
        const quote = json?.quotes?.find((item) => item.symbol === clean);
        if (!quote) return;
        store.update((prev) => ({
          ...prev,
          stockQuotes: {
            ...prev.stockQuotes,
            [clean]: { price: quote.price, change: quote.change, changePct: quote.changePct },
          },
        }));
      })
      .catch(() => { /* Keep the last-known quote. */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    const cached = validStockQuotes(loadJSON<unknown>(STORAGE_KEYS.lastStockQuotes, {}));
    queueMicrotask(() => {
      if (!cancelled) {
        store.update((prev) => ({
          ...prev,
          stockQuotes: { ...cached, ...prev.stockQuotes },
        }));
      }
    });
    const fillMissing = async () => {
      const missing = stockSymbols.filter((ticker) => cached[ticker] === undefined);
      if (missing.length === 0) return;
      try {
        const res = await fetch(`/api/quotes?source=yahoo&symbols=${encodeURIComponent(missing.join(','))}`);
        if (!res.ok) return;
        const json = (await res.json()) as { quotes?: Array<StockQuote & { symbol: string }> };
        if (cancelled || !Array.isArray(json.quotes)) return;
        store.update((prev) => {
          const stockQuotes = { ...prev.stockQuotes };
          for (const quote of json.quotes ?? []) stockQuotes[quote.symbol] = { price: quote.price, change: quote.change, changePct: quote.changePct };
          return { ...prev, stockQuotes };
        });
      } catch { /* Cached quotes remain available; a row tap refreshes. */ }
    };
    void fillMissing();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stockSymbols]);

  useEffect(() => {
    queueMicrotask(() => store.update((prev) => {
      const stockQuotes: Record<string, StockQuote> = {};
      for (const ticker of stockSymbols) if (prev.stockQuotes[ticker] !== undefined) stockQuotes[ticker] = prev.stockQuotes[ticker];
      return { ...prev, stockQuotes };
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stockSymbols]);

  return { store, refreshStockQuote };
}
