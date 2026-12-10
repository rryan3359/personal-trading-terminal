/**
 * Binance datasource (Phase 2 — provider adapter).
 *
 * REST base: https://data-api.binance.vision
 * This is Binance's official public market-data host. It serves the exact
 * same /api/v3 endpoints as api.binance.com, needs no API key, and — unlike
 * api.binance.com — is reachable from regions where api.binance.com returns
 * HTTP 451 "Service unavailable from a restricted location".
 *
 * WebSocket base lives in lib/ws/binance.ts
 * (wss://data-stream.binance.vision:9443) — the market-data-only WS
 * host, same 451 reason as the REST base above.
 *
 * Phase 2 change: the fetch logic is unchanged (same URL, same params,
 * same values), but it now runs through the provider contract —
 * `binanceProvider` implements `MarketDataProvider`, rows are normalised
 * with `normalizeBinanceRows` (invalid rows dropped, never zero-filled),
 * failures surface as `ProviderError`, and the forming bar is marked
 * `closed: false` from its closeTime. A 10s fetch timeout is applied so
 * a hung socket cannot stall the route (research §7.2 pattern).
 */

import type { Interval, Kline, Market } from '../types';
import { SWIPE_INTERVALS } from '../types';
import { normalizeBinanceRows } from './normalize';
import { ProviderError, type FetchKlinesRequest, type MarketDataProvider } from './provider';
import { toProviderError } from './resilience';

export const BINANCE_REST_BASE = 'https://data-api.binance.vision';

/** Binance interval strings are identical to our Interval type. */
const BINANCE_INTERVAL: Record<Interval, string> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '2h': '2h',
  '4h': '4h',
  '6h': '6h',
  '12h': '12h',
  '1d': '1d',
  '3d': '3d',
  '1w': '1w',
  '1M': '1M',
};

/** Upstream fetch timeout (research §7.2: never let a socket hang the page). */
export const BINANCE_FETCH_TIMEOUT_MS = 10_000;

export interface FetchBinanceKlinesParams {
  /** e.g. "BTCUSDT" (case-insensitive, normalised to upper case). */
  symbol: string;
  interval: Interval;
  /** 1..1000. Binance default is 500. */
  limit?: number;
  /** Inclusive lower bound (ms). Used for loading newer bars. */
  startTime?: number;
  /** Inclusive upper bound (ms). Used for loading older history. */
  endTime?: number;
}

/**
 * Fetch historical klines from Binance and return them in unified format.
 * Binance returns an array of arrays:
 * [ openTime, open, high, low, close, volume, closeTime,
 *   quoteAssetVolume, trades, takerBuyBase, takerBuyQuote, ignore ]
 */
export async function fetchBinanceKlines({
  symbol,
  interval,
  limit = 500,
  startTime,
  endTime,
}: FetchBinanceKlinesParams): Promise<Kline[]> {
  const normalizedSymbol = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(normalizedSymbol)) {
    throw new Error(`invalid symbol: ${symbol}`);
  }

  const url = new URL(`${BINANCE_REST_BASE}/api/v3/klines`);
  url.searchParams.set('symbol', normalizedSymbol);
  url.searchParams.set('interval', BINANCE_INTERVAL[interval]);
  url.searchParams.set('limit', String(limit));
  if (startTime !== undefined) {
    url.searchParams.set('startTime', String(startTime));
  }
  if (endTime !== undefined) {
    url.searchParams.set('endTime', String(endTime));
  }

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      cache: 'no-store',
      signal: AbortSignal.timeout(BINANCE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw toProviderError(err, 'binance');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(
      `Binance klines request failed (${res.status}): ${body.slice(0, 200)}`,
    ) as Error & { status: number };
    err.status = res.status;
    throw toProviderError(err, 'binance');
  }

  const raw: unknown = await res.json();
  if (!Array.isArray(raw)) {
    throw new ProviderError('Binance klines response was not an array', 'empty', 'binance');
  }

  const { klines } = normalizeBinanceRows(raw);
  return klines;
}

export const binanceProvider: MarketDataProvider = {
  id: 'binance',
  capabilities: {
    markets: ['CRYPTO'] as Market[],
    intervals: [...SWIPE_INTERVALS],
    adjusted: false, // crypto has no splits/dividends — no adjusted series
    intraday: true,
    websocket: true,
    persistence: 'allowed',
  },

  async fetchKlines(req: FetchKlinesRequest): Promise<Kline[]> {
    if (req.market !== 'CRYPTO') {
      throw new ProviderError(
        `Binance serves CRYPTO only, got market '${req.market}'`,
        'unknown',
        'binance',
      );
    }
    if (req.adjusted) {
      throw new ProviderError(
        'Binance has no adjusted price series (crypto has no splits/dividends)',
        'unknown',
        'binance',
      );
    }
    const klines = await fetchBinanceKlines({
      symbol: req.symbol,
      interval: req.interval,
      limit: req.limit,
      startTime: req.startTime,
      endTime: req.endTime,
    });
    if (klines.length === 0) {
      throw new ProviderError(
        `Binance returned no bars for ${req.symbol} ${req.interval}`,
        'empty',
        'binance',
      );
    }
    return klines;
  },
};
