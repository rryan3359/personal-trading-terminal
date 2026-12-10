/**
 * OKX datasource (provider adapter).
 *
 * REST base: https://www.okx.com
 * Public market-data endpoints (no API key — rate limit rule is IP,
 * not User ID, and plain unauthenticated requests succeed):
 *   GET /api/v5/market/candles         — latest candles (40 req/2s/IP)
 *   GET /api/v5/market/history-candles — history candles (20 req/2s/IP)
 * Verified live 2026-12-07 against the official docs
 * (https://www.okx.com/docs-v5/en/#rest-api-market-data-get-candlesticks)
 * and by curl: both endpoints answer HTTP 200 with
 *   { "code": "0", "msg": "", "data": [[ts, o, h, l, c, vol, volCcy,
 *     volCcyQuote, confirm], ...] }
 * Rows are newest-first. ts is the candle OPEN time in ms (string).
 * vol is the base-currency quantity for spot (e.g. BTC for BTC-USDT).
 * confirm "1" = completed bar, "0" = forming bar.
 * Errors answer HTTP 200 with a non-zero code — the code field MUST be
 * checked: 51001 = unknown instrument, 51000 = parameter error.
 *
 * Pagination: `after` returns records EARLIER than the ts (exclusive),
 * `before` returns records NEWER than the ts (exclusive) — both
 * verified live. Each request returns at most 300 bars (max 300,
 * default 100). The plain candles endpoint only holds the latest
 * 1,440 bars; the history endpoint reaches back years.
 *
 * Two verified quirks (do not "fix" without re-testing live):
 * 1. history-candles REJECTS daily+ bars without a pagination param
 *    (bar=1D, no after/before -> code 51000 "Parameter bar error"),
 *    while intraday bars work without one. Windowed requests therefore
 *    always pass after/before.
 * 2. Bars 6H and above come in two alignments: plain (6H/12H/1D/3D/
 *    1W/1M) open on UTC+8 boundaries, the `utc` variants (6Hutc/...)
 *    on UTC+0. This adapter uses the utc variants so OKX bars align
 *    with Binance bars (the terminal's other crypto source, UTC).
 *
 * Symbol mapping: the terminal stores Binance-style symbols (BTCUSDT);
 * OKX instruments are dash-separated spot pairs (BTC-USDT). The quote
 * suffix is split off a known-quote list (longest first).
 *
 * Terms: persistence is 'unverified' — no OKX terms check has
 * confirmed storage permission, so the history store must refuse.
 * This is a public market-data feed, not a licensed feed — do not
 * present it as one.
 */

import type { Interval, Kline, Market } from '../types';
import { SWIPE_INTERVALS } from '../types';
import { normalizeKlines } from './normalize';
import { ProviderError, type FetchKlinesRequest, type MarketDataProvider } from './provider';
import { toProviderError } from './resilience';

export const OKX_REST_BASE = 'https://www.okx.com';

/** Upstream fetch timeout (same 10s guard as Binance/Yahoo). */
export const OKX_FETCH_TIMEOUT_MS = 10_000;

/** OKX returns at most 300 candles per request (docs: max 300). */
const OKX_MAX_LIMIT = 300;
/** The route caps limit at 1000; 4 pages of 300 cover it. */
const OKX_MAX_PAGES = 4;

/**
 * Terminal interval -> OKX bar. All 14 terminal intervals map
 * natively (OKX has 3D; the terminal's 1M is OKX 1Mutc). 6h and above
 * use the UTC+0 variants so bars align with Binance (see header).
 */
export const OKX_BAR: Record<Interval, string> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '2h': '2H',
  '4h': '4H',
  '6h': '6Hutc',
  '12h': '12Hutc',
  '1d': '1Dutc',
  '3d': '3Dutc',
  '1w': '1Wutc',
  '1M': '1Mutc',
};

/** Quote currencies recognised when splitting a terminal symbol. Longest first. */
const OKX_QUOTE_SUFFIXES = [
  'FDUSD',
  'PYUSD',
  'USDT',
  'USDC',
  'USDD',
  'TUSD',
  'DAI',
  'USD',
  'EUR',
  'GBP',
  'AUD',
  'BTC',
  'ETH',
];

/**
 * Map a terminal symbol (BTCUSDT) to an OKX spot instrument (BTC-USDT).
 * Returns null when no known quote suffix matches — the caller turns
 * that into ProviderError kind 'unknown'.
 */
export function toOkxInstId(symbol: string): string | null {
  const s = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(s)) return null;
  for (const quote of OKX_QUOTE_SUFFIXES) {
    if (s.length > quote.length && s.endsWith(quote)) {
      return `${s.slice(0, s.length - quote.length)}-${quote}`;
    }
  }
  return null;
}

interface OkxCandlesResponse {
  code?: string;
  msg?: string;
  data?: unknown;
}

export interface FetchOkxKlinesParams {
  /** e.g. "BTCUSDT" (mapped to BTC-USDT). */
  symbol: string;
  interval: Interval;
  /** 1..1000. Applied via paged requests (OKX max 300/request). */
  limit?: number;
  /** Inclusive lower bound (ms). */
  startTime?: number;
  /** Inclusive upper bound (ms). */
  endTime?: number;
}

/**
 * Fetch klines from OKX and return them in unified format, oldest
 * first. Windowed requests (startTime/endTime given) use the history
 * endpoint, which reaches back years; fresh loads use the latest
 * endpoint. Pages backward with `after` until the limit is met, the
 * upstream is exhausted, or the window edge is reached. Never throws
 * for an empty result here — the provider wrapper turns [] into
 * ProviderError kind 'empty'.
 */
export async function fetchOkxKlines({
  symbol,
  interval,
  limit = 500,
  startTime,
  endTime,
}: FetchOkxKlinesParams): Promise<Kline[]> {
  const instId = toOkxInstId(symbol);
  if (instId === null) {
    throw new ProviderError(
      `symbol '${symbol}' cannot be mapped to an OKX instrument (expected e.g. BTCUSDT -> BTC-USDT)`,
      'unknown',
      'okx',
    );
  }
  const bar = OKX_BAR[interval];

  // Windowed requests go to history-candles (reaches back years; the
  // plain candles endpoint only holds the latest 1,440 bars). A
  // windowed request always passes a pagination param — history-candles
  // rejects daily+ bars without one (verified live, code 51000).
  const windowed = startTime !== undefined || endTime !== undefined;
  const endpoint = windowed
    ? '/api/v5/market/history-candles'
    : '/api/v5/market/candles';

  const rawRows: unknown[] = [];
  // `after` pages backward (records earlier than the ts, exclusive).
  // `before` pages forward (records newer than the ts, exclusive) and
  // is only used on the first page of a forward load.
  let after: number | undefined = endTime;
  let before: number | undefined = endTime === undefined ? startTime : undefined;
  let pages = 0;
  while (rawRows.length < limit && pages < OKX_MAX_PAGES) {
    const pageLimit = Math.min(OKX_MAX_LIMIT, limit - rawRows.length);
    const url = new URL(`${OKX_REST_BASE}${endpoint}`);
    url.searchParams.set('instId', instId);
    url.searchParams.set('bar', bar);
    url.searchParams.set('limit', String(pageLimit));
    if (before !== undefined) url.searchParams.set('before', String(before));
    if (after !== undefined) url.searchParams.set('after', String(after));

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        cache: 'no-store',
        signal: AbortSignal.timeout(OKX_FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      throw toProviderError(err, 'okx');
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(
        `OKX candles request failed (${res.status}): ${body.slice(0, 200)}`,
      ) as Error & { status: number };
      err.status = res.status;
      throw toProviderError(err, 'okx');
    }
    const json = (await res.json()) as OkxCandlesResponse;
    // OKX answers errors with HTTP 200 + a non-zero code — checking
    // res.ok is NOT enough. 51001 = unknown instrument (no data).
    if (json.code !== '0') {
      const msg =
        typeof json.msg === 'string' && json.msg !== ''
          ? json.msg
          : `OKX error code ${json.code ?? 'unknown'}`;
      if (json.code === '51001') {
        throw new ProviderError(
          `OKX: unknown instrument ${instId} (${msg})`,
          'empty',
          'okx',
        );
      }
      throw new ProviderError(
        `OKX candles request failed (${msg})`,
        'unknown',
        'okx',
      );
    }
    const page = Array.isArray(json.data) ? json.data : [];
    if (page.length === 0) break;
    rawRows.push(...page);
    if (page.length < pageLimit) break; // upstream exhausted
    // Next page: older than the oldest bar just fetched (OKX returns
    // newest-first; `after` is exclusive, so no overlap). Stop paging
    // a forward load once we reach the startTime window edge.
    const lastRow = page[page.length - 1];
    const oldestTs = Array.isArray(lastRow) ? Number(lastRow[0]) : NaN;
    if (!Number.isFinite(oldestTs)) break;
    if (startTime !== undefined && oldestTs <= startTime) break;
    after = oldestTs;
    before = undefined;
    pages += 1;
  }

  // Map OKX rows [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
  // to objects for normalizeKlines (invalid rows dropped, never
  // zero-filled). vol is the base-currency quantity for spot.
  // confirm "1" = completed bar, "0" = forming bar.
  const rows: unknown[] = [];
  for (const r of rawRows) {
    if (!Array.isArray(r) || r.length < 9) continue;
    rows.push({
      timestamp: Number(r[0]),
      open: r[1],
      high: r[2],
      low: r[3],
      close: r[4],
      volume: r[5],
      closed: r[8] === '1' || r[8] === 1,
    });
  }
  let klines = normalizeKlines(rows).klines;

  // Window filter (defence against inclusive/exclusive pagination edges).
  if (startTime !== undefined) klines = klines.filter((b) => b.timestamp >= startTime);
  if (endTime !== undefined) klines = klines.filter((b) => b.timestamp <= endTime);
  if (klines.length === 0) return [];

  // Keep the most recent `limit` bars.
  if (klines.length > limit) klines = klines.slice(klines.length - limit);
  return klines;
}

export const okxProvider: MarketDataProvider = {
  id: 'okx',
  capabilities: {
    markets: ['CRYPTO'] as Market[],
    intervals: [...SWIPE_INTERVALS],
    adjusted: false, // crypto has no splits/dividends — no adjusted series
    intraday: true,
    websocket: false, // REST adapter; browser sockets live in lib/ws/okx.ts
    persistence: 'unverified', // no terms check confirms storage; history-store must refuse
  },

  async fetchKlines(req: FetchKlinesRequest): Promise<Kline[]> {
    if (req.market !== 'CRYPTO') {
      throw new ProviderError(
        `OKX serves CRYPTO only, got market '${req.market}'`,
        'unknown',
        'okx',
      );
    }
    if (req.adjusted) {
      throw new ProviderError(
        'OKX has no adjusted price series (crypto has no splits/dividends)',
        'unknown',
        'okx',
      );
    }
    let klines: Kline[];
    try {
      klines = await fetchOkxKlines({
        symbol: req.symbol,
        interval: req.interval,
        limit: req.limit,
        startTime: req.startTime,
        endTime: req.endTime,
      });
    } catch (err) {
      throw toProviderError(err, 'okx');
    }
    if (klines.length === 0) {
      throw new ProviderError(
        `OKX returned no bars for ${req.symbol} ${req.interval}`,
        'empty',
        'okx',
      );
    }
    return klines;
  },
};
