/**
 * Yahoo Finance datasource (provider adapter).
 *
 * REST base: https://query1.finance.yahoo.com/v8/finance/chart/{symbol}
 * Unofficial, keyless chart endpoint: a browser User-Agent is sent and
 * the call runs server-side only (this module must never be imported
 * by a client component — the route handler is the only caller, via
 * the dispatcher). Yahoo's terms prohibit automated collection and
 * redistribution; this terminal is a private single-user deployment
 * and Ryan explicitly accepted the residual risk (2026-12-03, Yahoo
 * ban lifted). This is NOT a licensed feed — do not present it as one.
 *
 * Symbol mapping (heuristic, documented because it guesses):
 * - A symbol containing '.' is used as-is (e.g. "2330.TW" typed in
 *   full). The UI normally stores bare tickers, so this is defensive.
 * - An all-digits symbol is a TW ticker: try `.TW` (listed) first,
 *   and if Yahoo answers no-data, try `.TWO` (OTC / Taipei Exchange).
 *   Example: 6488 has no .TW listing; 6488.TWO serves it.
 * - Anything else (letters) is a US ticker, used as-is (AAPL, TSLA).
 *
 * Interval mapping: 5m -> 5m, 15m -> 15m, 1h -> 60m, 1d -> 1d, 1w -> 1wk.
 * 4h is NOT a Yahoo interval: 60m bars are fetched and grouped into
 * consecutive groups of 4. Groups are consecutive by index, NOT by
 * calendar day: US 60m bars are 7 per day (09:30-15:30), so a group
 * regularly spans the day boundary (3 bars from one day + 1 from the
 * next); TW 60m bars are 5 per day, same effect. That is the specified
 * behaviour, not a bug — a calendar-day grouping would need a
 * different (exchange-session-aware) implementation.
 *
 * Yahoo range limits (observed): 5m ~60 days, 15m ~60 days, 60m ~730 days. A
 * request outside the available range answers with no bars; that is
 * returned as an empty array here (never an error at this level) and
 * the provider wrapper turns it into ProviderError kind 'empty', so
 * the route answers 502 kind 'empty' like every other provider.
 * NOTE: a request whose period1 sits exactly ON the limit is
 * rejected outright (HTTP 422 "data not available ... must be
 * within the last 730 day"), so the default lookbacks below keep a
 * safety margin inside the limit (55d for 5m and 15m, 720d for 60m) —
 * verified live 2026-12-03: 730d/60d -> 422, 720d/55d -> 200.
 *
 * Bars with a null open/high/low/close are dropped (never
 * zero-filled); a null volume becomes 0. Timestamps arrive in
 * seconds and are converted to milliseconds. `closed` is derived
 * from the nominal interval end (open + interval <= now).
 */

import type { Interval, Kline, Market } from '../types';
import { normalizeKlines } from './normalize';
import { ProviderError, type FetchKlinesRequest, type MarketDataProvider } from './provider';
import { toProviderError } from './resilience';

export const YAHOO_CHART_BASE = 'https://query1.finance.yahoo.com/v8/finance/chart';

/** Browser User-Agent: Yahoo answers datacentre curl with 429/403 far more often than a browser UA. Shared with the search-symbols route. */
export const YAHOO_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** Upstream fetch timeout (same 10s guard as Binance). */
export const YAHOO_FETCH_TIMEOUT_MS = 10_000;

const DAY_MS = 86_400_000;

/** Nominal interval length (ms), used to derive `closed`. */
const INTERVAL_MS: Record<'5m' | '15m' | '60m' | '1d' | '1wk' | '4h', number> = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '60m': 60 * 60_000,
  '1d': DAY_MS,
  '1wk': 7 * DAY_MS,
  '4h': 4 * 60 * 60_000,
};

/** Default lookback when the caller gives no startTime (ms).
 *  Intraday lookbacks keep a margin INSIDE Yahoo's range limit:
 *  a period1 exactly on the limit (60d for 15m, 730d for 60m) is
 *  rejected with HTTP 422 (verified live 2026-12-03). */
const LOOKBACK_MS: Record<'5m' | '15m' | '60m' | '1d' | '1wk', number> = {
  '5m': 55 * DAY_MS,
  '15m': 55 * DAY_MS,
  '60m': 720 * DAY_MS,
  '1d': 5 * 365 * DAY_MS,
  '1wk': 10 * 365 * DAY_MS,
};

type YahooInterval = '5m' | '15m' | '60m' | '1d' | '1wk';

export type YahooIntervalSpec =
  | { kind: 'direct'; yahoo: YahooInterval }
  | { kind: 'aggregate4h' };

/**
 * Map one of our intervals to Yahoo. Returns null for intervals Yahoo
 * cannot serve in this adapter (1m/3m/5m/30m/2h/6h/12h/3d/1M — Yahoo
 * does serve 1m/2m/5m/30m/90m/1mo natively, but the brief defines
 * only the five mappings below; extending is a one-line addition).
 */
export function yahooIntervalSpec(interval: Interval): YahooIntervalSpec | null {
  switch (interval) {
    case '5m':
      return { kind: 'direct', yahoo: '5m' };
    case '15m':
      return { kind: 'direct', yahoo: '15m' };
    case '1h':
      return { kind: 'direct', yahoo: '60m' };
    case '4h':
      return { kind: 'aggregate4h' };
    case '1d':
      return { kind: 'direct', yahoo: '1d' };
    case '1w':
      return { kind: 'direct', yahoo: '1wk' };
    default:
      return null;
  }
}

/**
 * Yahoo symbols to try, in order. Dotted symbols pass through;
 * all-digits (TW) tries listed (.TW) then OTC (.TWO); letters pass
 * through as US tickers.
 */
export function resolveYahooCandidates(symbol: string): string[] {
  const s = symbol.trim().toUpperCase();
  if (s.includes('.')) return [s];
  if (/^\d+$/.test(s)) return [`${s}.TW`, `${s}.TWO`];
  // `^`-prefixed index symbols (^TWII, ^GSPC) and US letters pass
  // through as-is — the chart endpoint serves them under their own
  // symbol, no suffix is ever derived for them.
  return [s];
}

/** period1/period2 (unix seconds) for one Yahoo request. */
export function computeYahooPeriod(
  yahooInterval: YahooInterval,
  startTime?: number,
  endTime?: number,
): { period1: number; period2: number } {
  const nowSec = Math.floor(Date.now() / 1000);
  const period1 =
    startTime !== undefined
      ? Math.floor(startTime / 1000)
      : Math.floor((Date.now() - LOOKBACK_MS[yahooInterval]) / 1000);
  const period2 = endTime !== undefined ? Math.ceil(endTime / 1000) : nowSec;
  return { period1, period2 };
}

interface YahooChartResult {
  timestamp?: number[] | null;
  indicators?: {
    quote?: Array<{
      open?: Array<number | null>;
      high?: Array<number | null>;
      low?: Array<number | null>;
      close?: Array<number | null>;
      volume?: Array<number | null>;
    }>;
  };
}

/**
 * Parse one Yahoo chart result into unified Klines: seconds -> ms,
 * null-OHLC rows dropped, null volume -> 0, `closed` from the
 * nominal interval end. Returns [] when the result carries no bars.
 */
export function parseYahooChartResult(
  result: YahooChartResult | null | undefined,
  intervalMs: number,
): Kline[] {
  const timestamps = result?.timestamp;
  const quote = result?.indicators?.quote?.[0];
  if (!Array.isArray(timestamps) || timestamps.length === 0 || !quote) {
    return [];
  }
  const now = Date.now();
  const rows: unknown[] = [];
  for (let i = 0; i < timestamps.length; i += 1) {
    const ts = timestamps[i];
    const open = quote.open?.[i] ?? null;
    const high = quote.high?.[i] ?? null;
    const low = quote.low?.[i] ?? null;
    const close = quote.close?.[i] ?? null;
    const volume = quote.volume?.[i] ?? null;
    if (
      typeof ts !== 'number' ||
      open === null ||
      high === null ||
      low === null ||
      close === null
    ) {
      continue;
    }
    rows.push({
      timestamp: ts * 1000,
      open,
      high,
      low,
      close,
      volume: volume === null ? 0 : volume,
      closed: ts * 1000 + intervalMs <= now,
    });
  }
  return normalizeKlines(rows).klines;
}

/**
 * Aggregate 60m bars into consecutive groups of 4 (one 4h bar each):
 * open = first open, high = max, low = min, close = last close,
 * volume = sum, timestamp = first bar's open. Groups are consecutive
 * by index and cross day boundaries (see the header note). A trailing
 * partial group is still emitted as the forming bar.
 */
export function aggregate60mTo4h(bars: Kline[]): Kline[] {
  if (bars.length === 0) return [];
  const now = Date.now();
  const rows: unknown[] = [];
  for (let i = 0; i < bars.length; i += 4) {
    const group = bars.slice(i, i + 4);
    const first = group[0];
    const last = group[group.length - 1];
    rows.push({
      timestamp: first.timestamp,
      open: first.open,
      high: Math.max(...group.map((b) => b.high)),
      low: Math.min(...group.map((b) => b.low)),
      close: last.close,
      volume: group.reduce((sum, b) => sum + b.volume, 0),
      closed: first.timestamp + INTERVAL_MS['4h'] <= now,
    });
  }
  return normalizeKlines(rows).klines;
}

export interface FetchYahooKlinesParams {
  /** e.g. "2330" (TW, resolved to 2330.TW/.TWO) or "AAPL" (US). */
  symbol: string;
  interval: Interval;
  /** 1..1000. Applied after fetch (Yahoo takes no limit param). */
  limit?: number;
  /** Inclusive lower bound (ms). Maps to period1 (seconds). */
  startTime?: number;
  /** Inclusive upper bound (ms). Maps to period2 (seconds). */
  endTime?: number;
}

/**
 * Fetch klines from Yahoo and return them in unified format, oldest
 * first. Returns [] when Yahoo has no bars for the symbol/range
 * (unknown symbol, delisted, or out of the interval's range) — never
 * throws for that case; the provider wrapper turns [] into
 * ProviderError kind 'empty'.
 */
export async function fetchYahooKlines({
  symbol,
  interval,
  limit = 500,
  startTime,
  endTime,
}: FetchYahooKlinesParams): Promise<Kline[]> {
  const spec = yahooIntervalSpec(interval);
  if (spec === null) {
    throw new ProviderError(
      `interval '${interval}' is not supported by Yahoo (supported: 5m, 15m, 1h, 4h, 1d, 1w)`,
      'unknown',
      'yahoo',
    );
  }
  const yahooInterval: YahooInterval = spec.kind === 'aggregate4h' ? '60m' : spec.yahoo;
  const { period1, period2 } = computeYahooPeriod(yahooInterval, startTime, endTime);

  const candidates = resolveYahooCandidates(symbol);
  let bars: Kline[] = [];
  let lastError: unknown = null;
  for (const candidate of candidates) {
    const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(candidate)}`);
    url.searchParams.set('period1', String(period1));
    url.searchParams.set('period2', String(period2));
    url.searchParams.set('interval', yahooInterval);
    url.searchParams.set('includePrePost', 'false');
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        cache: 'no-store',
        signal: AbortSignal.timeout(YAHOO_FETCH_TIMEOUT_MS),
        headers: { 'User-Agent': YAHOO_USER_AGENT },
      });
    } catch (err) {
      lastError = err;
      continue;
    }
    if (!res.ok) {
      // 404 / "Not Found" is Yahoo's no-data answer (unknown symbol,
      // delisted, or the .TW leg of a .TWO stock): try the next
      // candidate instead of failing. Other statuses are real errors.
      if (res.status === 404) continue;
      const body = await res.text().catch(() => '');
      const err = new Error(
        `Yahoo chart request failed (${res.status}): ${body.slice(0, 200)}`,
      ) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    const json = (await res.json()) as {
      chart?: { result?: YahooChartResult[] | null; error?: unknown };
    };
    const result = json.chart?.result?.[0] ?? null;
    bars = parseYahooChartResult(result, INTERVAL_MS[yahooInterval]);
    if (bars.length > 0) break;
    // No bars for this candidate (unknown / out of range): try next.
  }
  if (bars.length === 0) {
    if (lastError !== undefined && lastError !== null) throw lastError;
    return [];
  }

  // Window filter (defence against Yahoo's inclusive/exclusive
  // period edges, and the 4h containing-group rule: a 4h bar whose
  // open predates startTime is the bar already loaded, not a new one).
  if (startTime !== undefined) bars = bars.filter((b) => b.timestamp >= startTime);
  if (endTime !== undefined) bars = bars.filter((b) => b.timestamp <= endTime);
  if (bars.length === 0) return [];

  if (spec.kind === 'aggregate4h') {
    bars = aggregate60mTo4h(bars);
    if (bars.length === 0) return [];
  }

  // Yahoo takes no limit: keep the most recent `limit` bars.
  if (bars.length > limit) bars = bars.slice(bars.length - limit);
  return bars;
}

export const yahooProvider: MarketDataProvider = {
  id: 'yahoo',
  capabilities: {
    markets: ['US', 'TW'] as Market[],
    intervals: ['5m', '15m', '1h', '4h', '1d', '1w'],
    adjusted: false, // raw prices only; Yahoo's adjclose series is not used
    intraday: true,
    websocket: false, // no Yahoo WS: the engine polls the last bar (5s)
    persistence: 'unverified', // no terms check confirms storage; history-store must refuse
  },

  async fetchKlines(req: FetchKlinesRequest): Promise<Kline[]> {
    if (req.market !== 'US' && req.market !== 'TW') {
      throw new ProviderError(
        `Yahoo serves US/TW only, got market '${req.market}'`,
        'unknown',
        'yahoo',
      );
    }
    if (req.adjusted) {
      throw new ProviderError(
        'Yahoo adapter serves raw prices only (no adjusted series)',
        'unknown',
        'yahoo',
      );
    }
    let klines: Kline[];
    try {
      klines = await fetchYahooKlines({
        symbol: req.symbol,
        interval: req.interval,
        limit: req.limit,
        startTime: req.startTime,
        endTime: req.endTime,
      });
    } catch (err) {
      throw toProviderError(err, 'yahoo');
    }
    if (klines.length === 0) {
      throw new ProviderError(
        `Yahoo returned no bars for ${req.symbol} ${req.interval}`,
        'empty',
        'yahoo',
      );
    }
    return klines;
  },
};
