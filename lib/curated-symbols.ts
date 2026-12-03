/**
 * Curated symbol lists for the add-symbol dialog (local fallback).
 *
 * Shown for an empty search query and merged with live Yahoo search
 * results (deduped by ticker). These are NOT a preload of the
 * watchlist — Ryan declined preloading the Batch 1 20 on 2026-12-03
 * ("不用，我自己加"); the curated lists only exist inside the dialog.
 *
 * Exchange is claimed only where a source establishes it: the TW
 * exchange of every Batch 1 TW symbol was verified live 2026-12-03
 * against the Yahoo chart endpoint (7-day window) — 2330/2454/2303/
 * 3711/3034/2379/2317 return bars on `.TW` and none on `.TWO` (上市）.
 * 6488 (not in this list, found via Yahoo search) returns bars on
 * `.TWO` only — that is what establishes the `.TWO` → 上櫃 mapping
 * the search route uses. US stocks and indices carry no 上市/上櫃
 * claim (null).
 */

import type { StockGroup } from './stock-tickers';

export interface CuratedEntry {
  /** Bare ticker as stored in the watchlist ('2330', 'AAPL', '^TWII'). */
  ticker: string;
  /** Display name (Chinese common name). */
  name: string;
  /** Extra match text (English names / codes, e.g. 'TAIEX', 'TSMC'). */
  aliases: string[];
  category: StockGroup;
  /** '上市' / '上櫃' for TW listings; null when not established. */
  exchange: '上市' | '上櫃' | null;
}

/** US 13 + TW 7 locked by Ryan 2026-11-13 (Phase D Batch 1 list). */
export const CURATED_STOCKS: CuratedEntry[] = [
  // 台股 — all 上市 except 6488 (上櫃）, verified live 2026-12-03.
  { ticker: '2330', name: '台積電', aliases: ['TSMC'], category: 'tw', exchange: '上市' },
  { ticker: '2454', name: '聯發科', aliases: ['MEDIATEK', 'MTK'], category: 'tw', exchange: '上市' },
  { ticker: '2303', name: '聯電', aliases: ['UMC'], category: 'tw', exchange: '上市' },
  { ticker: '3711', name: '日月光投控', aliases: ['ASE'], category: 'tw', exchange: '上市' },
  { ticker: '3034', name: '聯詠', aliases: ['NOVATEK'], category: 'tw', exchange: '上市' },
  { ticker: '2379', name: '瑞昱', aliases: ['REALTEK'], category: 'tw', exchange: '上市' },
  { ticker: '2317', name: '鴻海', aliases: ['HON HAI', 'FOXCONN'], category: 'tw', exchange: '上市' },
  // 美股
  { ticker: 'AMD', name: '超微', aliases: ['ADVANCED MICRO DEVICES'], category: 'us', exchange: null },
  { ticker: 'NVDA', name: '輝達', aliases: ['NVIDIA'], category: 'us', exchange: null },
  { ticker: 'AVGO', name: '博通', aliases: ['BROADCOM'], category: 'us', exchange: null },
  { ticker: 'MU', name: '美光', aliases: ['MICRON'], category: 'us', exchange: null },
  { ticker: 'AMAT', name: '應材', aliases: ['APPLIED MATERIALS'], category: 'us', exchange: null },
  { ticker: 'TXN', name: '德儀', aliases: ['TEXAS INSTRUMENTS'], category: 'us', exchange: null },
  { ticker: 'QCOM', name: '高通', aliases: ['QUALCOMM'], category: 'us', exchange: null },
  { ticker: 'AAPL', name: '蘋果', aliases: ['APPLE'], category: 'us', exchange: null },
  { ticker: 'MSFT', name: '微軟', aliases: ['MICROSOFT'], category: 'us', exchange: null },
  { ticker: 'GOOGL', name: 'Alphabet', aliases: ['GOOGLE'], category: 'us', exchange: null },
  { ticker: 'JPM', name: '摩根大通', aliases: ['JPMORGAN'], category: 'us', exchange: null },
  { ticker: 'XOM', name: '艾克森美孚', aliases: ['EXXON'], category: 'us', exchange: null },
  { ticker: 'JNJ', name: '嬌生', aliases: ['JOHNSON'], category: 'us', exchange: null },
];

/** Indices — all return Yahoo bars (verified live 2026-12-03). */
export const CURATED_INDICES: CuratedEntry[] = [
  { ticker: '^TWII', name: '加權指數', aliases: ['TAIEX', 'TSEC'], category: 'index', exchange: null },
  { ticker: '^GSPC', name: 'S&P 500', aliases: ['SP500', '標普'], category: 'index', exchange: null },
  { ticker: '^IXIC', name: '納斯達克', aliases: ['NASDAQ'], category: 'index', exchange: null },
  { ticker: '^DJI', name: '道瓊工業', aliases: ['DOW'], category: 'index', exchange: null },
  { ticker: '^N225', name: '日經 225', aliases: ['NIKKEI'], category: 'index', exchange: null },
  { ticker: '^HSI', name: '恆生指數', aliases: ['HANG SENG'], category: 'index', exchange: null },
];

export const CURATED_ALL: CuratedEntry[] = [...CURATED_STOCKS, ...CURATED_INDICES];

/**
 * Match curated entries against a typed query (symbol, name or alias,
 * case-insensitive substring). Exact ticker first, then starts-with,
 * then contains — the same ranking idea as searchSymbols.
 */
export function searchCurated(query: string, limit = 30): CuratedEntry[] {
  const q = query.trim().toUpperCase();
  if (!q) return CURATED_ALL.slice(0, limit);
  const scored: Array<{ entry: CuratedEntry; score: number }> = [];
  for (const entry of CURATED_ALL) {
    const hay = [entry.ticker, entry.name, ...entry.aliases].join(' ').toUpperCase();
    let score = -1;
    if (entry.ticker === q) score = 0;
    else if (entry.ticker.startsWith(q)) score = 1;
    else if (hay.includes(q)) score = 2;
    if (score < 0) continue;
    scored.push({ entry, score });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return a.entry.ticker.localeCompare(b.entry.ticker);
  });
  return scored.slice(0, limit).map((s) => s.entry);
}
