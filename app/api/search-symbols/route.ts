/**
 * GET /api/search-symbols?q=...
 *
 * Proxies Yahoo Finance's search API (query1 /v1/finance/search) and
 * returns compact, servable matches for the add-symbol dialog:
 *   { results: [{ symbol, ticker, name, category, exchange }] }
 * where category is 'tw' | 'us' | 'index' and exchange is '上市' |
 * '上櫃' | null (see lib/yahoo-search.ts for the filter rules).
 *
 * Server-side only (same rule as the chart endpoint: browser
 * User-Agent, no key, unofficial endpoint — Yahoo's terms prohibit
 * automated collection/redistribution; this terminal is a private
 * single-user deployment and Ryan explicitly accepted the residual
 * risk for Yahoo. This is NOT a licensed feed). Results are cached
 * in memory for 5 minutes per query; nothing is persisted.
 * Errors: 400 on a missing/empty q, 502 when the upstream fails
 * (the dialog falls back to the curated lists on 502).
 */

// No `dynamic` export: with `cacheComponents` enabled (next.config.ts),
// a handler that reads request search params runs at request time by
// default (same as the klines route). `force-dynamic` is incompatible
// with cacheComponents and fails the build.

import { NextRequest, NextResponse } from 'next/server';
import { YAHOO_FETCH_TIMEOUT_MS, YAHOO_USER_AGENT } from '@/lib/datasources/yahoo';
import { filterSearchQuotes, type SearchResult } from '@/lib/yahoo-search';

const YAHOO_SEARCH_BASE = 'https://query1.finance.yahoo.com/v1/finance/search';

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_QUERY_LEN = 50;

const cached = new Map<string, { at: number; results: SearchResult[] }>();

export async function GET(request: NextRequest) {
  // Reading search params keeps this handler dynamic under
  // cacheComponents.
  const q = (request.nextUrl.searchParams.get('q') ?? '').trim();
  if (!q) {
    return NextResponse.json({ error: 'missing param: q' }, { status: 400 });
  }
  if (q.length > MAX_QUERY_LEN) {
    return NextResponse.json({ error: 'query too long' }, { status: 400 });
  }
  const key = q.toUpperCase();
  const now = Date.now();
  const hit = cached.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) {
    return NextResponse.json({ results: hit.results });
  }
  const url = new URL(YAHOO_SEARCH_BASE);
  url.searchParams.set('q', q);
  url.searchParams.set('quotesCount', '12');
  url.searchParams.set('newsCount', '0');
  try {
    const res = await fetch(url.toString(), {
      cache: 'no-store',
      signal: AbortSignal.timeout(YAHOO_FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': YAHOO_USER_AGENT },
    });
    if (!res.ok) {
      throw new Error(`Yahoo search request failed (${res.status})`);
    }
    const json = (await res.json()) as { quotes?: unknown };
    const results = filterSearchQuotes(json.quotes);
    cached.set(key, { at: now, results });
    return NextResponse.json({ results });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'upstream request failed';
    return NextResponse.json(
      { error: 'upstream error', message: message.slice(0, 300) },
      { status: 502 },
    );
  }
}
