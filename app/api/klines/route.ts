/**
 * GET /api/klines
 *
 * Query params:
 *   source    — data source id, "binance", "okx" or "yahoo" (OKX: spot
 *     klines via the public /api/v5/market/candles endpoints, no key;
 *     Yahoo: US/TW equities via the query1 chart endpoint, server-side
 *     only)
 *   symbol    — e.g. "BTCUSDT"
 *   interval  — one of 1m | 3m | 5m | 15m | 30m | 1h | 2h | 4h | 6h | 12h | 1d | 3d | 1w | 1M
 *   limit     — 1..1000, default 500
 *   startTime — optional, ms timestamp (inclusive lower bound, for newer bars)
 *   endTime   — optional, ms timestamp (inclusive upper bound, for history)
 *
 * Returns: { source, symbol, interval, klines: Kline[], stale: boolean }
 *   stale is true only when the payload was served from cache after an
 *   upstream failure (last good snapshot, not live). The frontend does not
 *   display it yet (Phase 3+); getBars ignores it.
 * Errors: 400 on bad params, 502 when the upstream source fails
 *   ({ error: 'upstream_error', kind, message }) or returns no usable bars
 *   ({ error: 'no_data', kind: 'empty' }) — upstream failure and no-data
 *   are distinct so the caller can tell them apart.
 */

import { NextRequest, NextResponse } from 'next/server';
import { fetchKlinesWithMeta } from '@/lib/datasources';
import { isProviderError } from '@/lib/datasources/provider';
import { isInterval, type DataSourceId, type Interval } from '@/lib/types';

// No `dynamic` export: with `cacheComponents` enabled (next.config.ts),
// a handler that reads request search params runs at request time by
// default. The klines endpoint must never be statically cached.

const SUPPORTED_SOURCES: DataSourceId[] = ['binance', 'okx', 'yahoo'];

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;

  const source = (params.get('source') ?? '').toLowerCase();
  const symbol = (params.get('symbol') ?? '').trim().toUpperCase();
  const interval = params.get('interval') ?? '';
  const limitRaw = params.get('limit');
  const startTimeRaw = params.get('startTime');
  const endTimeRaw = params.get('endTime');

  if (!source) {
    return NextResponse.json({ error: 'missing param: source' }, { status: 400 });
  }
  if (!SUPPORTED_SOURCES.includes(source as DataSourceId)) {
    return NextResponse.json(
      { error: `unsupported source: ${source}`, supported: SUPPORTED_SOURCES },
      { status: 400 },
    );
  }
  if (!symbol) {
    return NextResponse.json({ error: 'missing param: symbol' }, { status: 400 });
  }
  // `^`-prefixed index symbols (^TWII, ^GSPC) are Yahoo symbols too;
  // the route accepts them and the Yahoo adapter passes them through
  // as-is (resolveYahooCandidates). Binance has no such symbols, so a
  // `^` symbol with source=binance simply fails upstream (502).
  if (!/^\^?[A-Z0-9]{2,20}$/.test(symbol)) {
    return NextResponse.json({ error: `invalid symbol: ${symbol}` }, { status: 400 });
  }
  if (!isInterval(interval)) {
    return NextResponse.json(
      {
        error: `invalid interval: ${interval}`,
        supported: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '3d', '1w', '1M'],
      },
      { status: 400 },
    );
  }

  let limit = 500;
  if (limitRaw !== null) {
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      return NextResponse.json(
        { error: `invalid limit: ${limitRaw} (must be an integer 1..1000)` },
        { status: 400 },
      );
    }
  }

  let startTime: number | undefined;
  if (startTimeRaw !== null) {
    startTime = Number(startTimeRaw);
    if (!Number.isFinite(startTime) || startTime < 0) {
      return NextResponse.json(
        { error: `invalid startTime: ${startTimeRaw}` },
        { status: 400 },
      );
    }
  }

  let endTime: number | undefined;
  if (endTimeRaw !== null) {
    endTime = Number(endTimeRaw);
    if (!Number.isFinite(endTime) || endTime < 0) {
      return NextResponse.json(
        { error: `invalid endTime: ${endTimeRaw}` },
        { status: 400 },
      );
    }
  }

  try {
    const { klines, stale } = await fetchKlinesWithMeta({
      source: source as DataSourceId,
      symbol,
      interval: interval as Interval,
      limit,
      startTime,
      endTime,
    });
    if (klines.length === 0) {
      // The provider contract forbids empty results, so this is a
      // defence-in-depth path; it must never be read as "no data".
      return NextResponse.json(
        { error: 'no_data', kind: 'empty', message: `no usable bars for ${symbol} ${interval}` },
        { status: 502 },
      );
    }
    return NextResponse.json({ source, symbol, interval, klines, stale });
  } catch (err) {
    if (isProviderError(err)) {
      return NextResponse.json(
        { error: 'upstream_error', kind: err.kind, message: err.message.slice(0, 300) },
        { status: 502 },
      );
    }
    const message = err instanceof Error ? err.message : 'upstream request failed';
    return NextResponse.json(
      { error: 'upstream_error', kind: 'unknown', message: message.slice(0, 300) },
      { status: 502 },
    );
  }
}
