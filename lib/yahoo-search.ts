/**
 * Yahoo search-result filtering (pure — no fetch here, so it is unit
 * testable). The route fetches query1 /v1/finance/search and passes
 * the raw `quotes` array through this.
 *
 * Kept results must be servable through our Yahoo chart path:
 *   - quoteType ∈ {EQUITY, ETF, INDEX} (options, warrants, bonds,
 *     crypto, mutual funds … are dropped);
 *   - symbol shape: `.TW` / `.TWO` (TW), bare letters (US), or
 *     `^`-prefixed (index). Foreign listings (`.SR`, `.HK`, `.TO` …)
 *     and dotted US tickers (`BRK.B`) are dropped — our chart path
 *     cannot serve them (the klines route only accepts the shapes
 *     below, and the adapter only knows .TW/.TWO).
 * Exchange is claimed only from the symbol/exchange the source gives:
 * `.TW` / exchange TAI → 上市， `.TWO` / exchange TWO → 上櫃.
 * US stocks and indices carry no 上市/上櫃 claim (null).
 */

import { normalizeStockTicker, type StockGroup } from './stock-tickers';

export interface SearchResult {
  /** Yahoo symbol, e.g. '2330.TW' (used only for dedupe/display). */
  symbol: string;
  /** Bare ticker as stored in the watchlist ('2330', 'AAPL', '^TWII'). */
  ticker: string;
  name: string;
  category: StockGroup;
  exchange: '上市' | '上櫃' | null;
}

interface RawQuote {
  symbol?: unknown;
  exchange?: unknown;
  quoteType?: unknown;
  shortname?: unknown;
  longname?: unknown;
}

export function filterSearchQuotes(raw: unknown): SearchResult[] {
  if (!Array.isArray(raw)) return [];
  const out: SearchResult[] = [];
  const seen = new Set<string>();
  for (const q of raw as RawQuote[]) {
    if (typeof q !== 'object' || q === null) continue;
    const quoteType = q.quoteType;
    if (quoteType !== 'EQUITY' && quoteType !== 'ETF' && quoteType !== 'INDEX') continue;
    if (typeof q.symbol !== 'string') continue;
    const symbol = q.symbol.trim().toUpperCase();
    if (!symbol) continue;
    let ticker: string;
    let category: StockGroup;
    let exchange: '上市' | '上櫃' | null = null;
    if (symbol.endsWith('.TW')) {
      ticker = symbol.slice(0, -3);
      category = 'tw';
      exchange = '上市';
    } else if (symbol.endsWith('.TWO')) {
      ticker = symbol.slice(0, -4);
      category = 'tw';
      exchange = '上櫃';
    } else if (symbol.startsWith('^')) {
      ticker = symbol;
      category = 'index';
    } else if (/^[A-Z]{1,5}$/.test(symbol)) {
      ticker = symbol;
      category = 'us';
    } else {
      continue;
    }
    // The bare ticker must survive our own normalization (e.g. a
    // dotted symbol that is not .TW/.TWO never gets here, but guard
    // anyway so the stored form always agrees with the chart symbol).
    if (normalizeStockTicker(ticker) !== ticker) continue;
    if (seen.has(ticker)) continue;
    seen.add(ticker);
    const name =
      (typeof q.shortname === 'string' && q.shortname.trim()) ||
      (typeof q.longname === 'string' && q.longname.trim()) ||
      ticker;
    out.push({ symbol, ticker, name, category, exchange });
  }
  return out;
}
