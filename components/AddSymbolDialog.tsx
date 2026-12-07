'use client';

/**
 * AddSymbolDialog.tsx — 新增商品對話框 (fig 2 of Ryan's reference).
 *
 * Opened by the `+` button in the watchlist header. Search input +
 * category chips (全部 / 現貨 / 台股 / 美股 / 指數 — NO perps in v1)
 * + exchange chips (全部交易所 / Binance / 上市 / 上櫃） + a scrollable
 * result list (symbol, name, category, exchange, ✓ if already in the
 * list / ＋ if not).
 *
 * Catalog sources (see design.md): Binance spot list via /api/symbols
 * (client-cached fetchSymbolList), Yahoo search via /api/search-symbols,
 * and the local curated lists (Batch 1 + indices) as the always-available
 * fallback / empty-query browse state. Tapping ＋ adds the symbol AND
 * switches the chart to it (same as the old submitStock/pick behaviour);
 * tapping ✓ removes it. The dialog stays open after add/remove so
 * several symbols can be added in one go; Esc / × / backdrop closes.
 * Free-text add ("直接加入 {query}") validates through a real Yahoo
 * klines fetch — an invalid ticker shows an inline error, never a
 * silent add. When the Binance list failed to load, a crypto-shaped
 * free-text ticker falls back to the old format-only add.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  searchSymbols,
  type SymbolInfo,
} from '@/lib/symbols';
import { searchCurated } from '@/lib/curated-symbols';
import {
  classifyTicker,
  isStockTickerFormat,
  normalizeStockTicker,
  quoteWindowStart,
  STOCK_GROUP_LABELS,
  type StockGroup,
} from '@/lib/stock-tickers';
import type { SearchResult } from '@/lib/yahoo-search';
import CryptoIcon from '@/components/CryptoIcon';
import { baseAssetOf } from '@/lib/crypto-icons';
import { iconColorFor } from '@/lib/watchlist-ui';

export interface AddSymbolDialogProps {
  open: boolean;
  onClose: () => void;
  /** Binance spot list (null while loading, [] when the load failed). */
  symbolList: SymbolInfo[] | null;
  /** Current Binance watchlist (✓ state). */
  cryptoSymbols: string[];
  /** Current OKX watchlist (✓ state for OKX rows). */
  okxSymbols: string[];
  /** Current stock/index watchlist (✓ state). */
  stockSymbols: string[];
  onAddCrypto: (symbol: string) => void;
  onRemoveCrypto: (symbol: string) => void;
  /** Add / remove an OKX symbol (same symbol format as Binance;
   *  the OKX adapter maps BTCUSDT -> BTC-USDT). */
  onAddOkx: (symbol: string) => void;
  onRemoveOkx: (symbol: string) => void;
  onAddStock: (ticker: string) => void;
  onRemoveStock: (ticker: string) => void;
  /** Switch the chart to a stock/index (Yahoo). */
  onSelectStock: (ticker: string) => void;
}

type CategoryFilter = 'all' | 'spot' | StockGroup;
type ExchangeFilter = 'all' | 'Binance' | 'OKX' | '上市' | '上櫃';

interface DialogRow {
  key: string;
  kind: 'spot' | 'yahoo';
  /** Display symbol: 'BTCUSDT' or bare ticker '2330' / 'AAPL' / '^TWII'. */
  symbol: string;
  name: string;
  category: 'spot' | StockGroup;
  exchange: 'Binance' | 'OKX' | '上市' | '上櫃' | null;
  inList: boolean;
}

const CATEGORY_CHIPS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'spot', label: '現貨' },
  { id: 'tw', label: '台股' },
  { id: 'us', label: '美股' },
  { id: 'index', label: '指數' },
];

const EXCHANGE_CHIPS: Array<{ id: ExchangeFilter; label: string }> = [
  { id: 'all', label: '全部交易所' },
  { id: 'Binance', label: 'Binance' },
  { id: 'OKX', label: 'OKX' },
  { id: '上市', label: '上市' },
  { id: '上櫃', label: '上櫃' },
];

const SEARCH_DEBOUNCE_MS = 300;
const MAX_CRYPTO_RESULTS = 30;
const MAX_ROWS = 60;

function categoryLabel(category: 'spot' | StockGroup): string {
  return category === 'spot' ? '現貨' : STOCK_GROUP_LABELS[category];
}

export default function AddSymbolDialog({
  open,
  onClose,
  symbolList,
  cryptoSymbols,
  okxSymbols,
  stockSymbols,
  onAddCrypto,
  onRemoveCrypto,
  onAddOkx,
  onRemoveOkx,
  onAddStock,
  onRemoveStock,
  onSelectStock,
}: AddSymbolDialogProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [exchange, setExchange] = useState<ExchangeFilter>('all');
  const [yahooResults, setYahooResults] = useState<SearchResult[]>([]);
  const [yahooFailed, setYahooFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [freeTextError, setFreeTextError] = useState('');
  const [validating, setValidating] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Reset the dialog state when it opens, and drop the previous
  // query's results when the query changes. This uses the
  // render-adjustment pattern (setState during render, before the
  // commit) — the React-documented alternative to resetting state
  // inside an effect, which would cascade renders.
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setQuery('');
      setCategory('all');
      setExchange('all');
      setYahooResults([]);
      setYahooFailed(false);
      setFreeTextError('');
      setSearching(false);
    }
  }
  const [prevQuery, setPrevQuery] = useState(query);
  if (prevQuery !== query) {
    setPrevQuery(query);
    setYahooResults([]);
    setYahooFailed(false);
    setSearching(query.trim() !== '');
  }

  // Focus the search box when the dialog opens (DOM sync only — no
  // setState, so no cascading renders).
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Escape closes (window listener, same pattern as the other dialogs).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Debounced Yahoo search. An in-flight request is aborted when the
  // query changes again; a failure leaves the curated lists standing
  // (yahooFailed only shows a note, the dialog stays usable).
  // All setState calls here happen in async callbacks, never
  // synchronously in the effect body.
  useEffect(() => {
    const q = query.trim();
    if (!open || !q) return;
    let cancelled = false;
    const controller = new AbortController();
    const id = setTimeout(() => {
      fetch(`/api/search-symbols?q=${encodeURIComponent(q)}`, {
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`search ${res.status}`);
          const json = (await res.json()) as { results?: SearchResult[] };
          if (cancelled) return;
          setYahooResults(Array.isArray(json.results) ? json.results : []);
          setYahooFailed(false);
        })
        .catch((err) => {
          if (cancelled) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setYahooResults([]);
          setYahooFailed(true);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(id);
      controller.abort();
    };
  }, [query, open]);

  const normalizedQuery = normalizeStockTicker(query);
  const queryGroup = query.trim()
    ? classifyTicker(normalizedQuery)
    : null;

  const rows = useMemo<DialogRow[]>(() => {
    const q = query.trim();
    const out: DialogRow[] = [];
    const seen = new Set<string>();
    // Crypto: only for a typed query (the Binance list is ~400 symbols;
    // there is no browse-all state for it). The exchange chip picks
    // the source: OKX rows use the same symbol list (OKX spot pairs
    // share the BTCUSDT format; the adapter maps to BTC-USDT) and
    // are checked against the OKX watchlist instead of Binance's.
    const cryptoExchange: 'Binance' | 'OKX' =
      exchange === 'OKX' ? 'OKX' : 'Binance';
    const cryptoInList = (s: string) =>
      cryptoExchange === 'OKX'
        ? okxSymbols.includes(s)
        : cryptoSymbols.includes(s);
    if (q && symbolList !== null && symbolList.length > 0) {
      for (const info of searchSymbols(symbolList, q, MAX_CRYPTO_RESULTS)) {
        seen.add(`spot:${info.symbol}`);
        out.push({
          key:
            cryptoExchange === 'OKX'
              ? `spot-okx:${info.symbol}`
              : `spot:${info.symbol}`,
          kind: 'spot',
          symbol: info.symbol,
          name: `${info.baseAsset} / ${info.quoteAsset}`,
          category: 'spot',
          exchange: cryptoExchange,
          inList: cryptoInList(info.symbol),
        });
      }
    }
    // Yahoo search results (live).
    for (const r of yahooResults) {
      const key = `yahoo:${r.ticker}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        kind: 'yahoo',
        symbol: r.ticker,
        name: r.name,
        category: r.category,
        exchange: r.exchange,
        inList: stockSymbols.some(
          (t) => normalizeStockTicker(t) === r.ticker,
        ),
      });
    }
    // Curated lists: the empty-query browse state, and a local match
    // for typed queries (covers names Yahoo search misses, e.g. typing
    // "TAIEX" finds ^TWII). Deduped against the live Yahoo results.
    for (const entry of searchCurated(q)) {
      const key = `yahoo:${entry.ticker}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        kind: 'yahoo',
        symbol: entry.ticker,
        name: entry.name,
        category: entry.category,
        exchange: entry.exchange,
        inList: stockSymbols.some(
          (t) => normalizeStockTicker(t) === entry.ticker,
        ),
      });
    }
    return out;
  }, [query, symbolList, yahooResults, cryptoSymbols, okxSymbols, stockSymbols, exchange]);

  const visibleRows = useMemo(() => {
    const filtered = rows.filter((row) => {
      if (category !== 'all' && row.category !== category) return false;
      if (exchange !== 'all' && row.exchange !== exchange) return false;
      return true;
    });
    return filtered.slice(0, MAX_ROWS);
  }, [rows, category, exchange]);

  // Free-text add: a Yahoo-shaped ticker with no exact result row.
  // (Crypto-shaped queries are covered by the Binance search above
  // when the list loaded; see the validation fallback below.)
  const showFreeText =
    query.trim() !== '' &&
    isStockTickerFormat(normalizedQuery) &&
    queryGroup !== null &&
    !rows.some((row) => row.symbol === normalizedQuery);

  const handleRowClick = (row: DialogRow) => {
    setFreeTextError('');
    if (row.kind === 'spot') {
      const isOkx = row.exchange === 'OKX';
      if (row.inList) {
        if (isOkx) onRemoveOkx(row.symbol);
        else onRemoveCrypto(row.symbol);
      } else {
        if (isOkx) onAddOkx(row.symbol);
        else onAddCrypto(row.symbol);
      }
      return;
    }
    if (row.inList) {
      onRemoveStock(row.symbol);
      return;
    }
    onAddStock(row.symbol);
    onSelectStock(row.symbol);
  };

  /** Free-text add: validate through a real Yahoo klines fetch first.
   *  200 → add + switch. 502 → inline error, nothing is added. When
   *  the Binance list failed to load (symbolList is []), a crypto-shaped
   *  ticker that Yahoo rejects falls back to the old format-only add. */
  const handleFreeText = async () => {
    const ticker = normalizedQuery;
    if (!ticker || validating) return;
    setFreeTextError('');
    setValidating(true);
    try {
      const res = await fetch(
        `/api/klines?source=yahoo&symbol=${encodeURIComponent(ticker)}&interval=1d&limit=1&startTime=${quoteWindowStart()}`,
      );
      if (res.ok) {
        onAddStock(ticker);
        onSelectStock(ticker);
        return;
      }
      if (
        symbolList !== null &&
        symbolList.length === 0 &&
        /^[A-Z0-9]{2,20}$/.test(ticker)
      ) {
        // Binance list unavailable: old format-only behaviour.
        onAddCrypto(ticker);
        return;
      }
      setFreeTextError(`找不到 ${ticker} 的行情`);
    } catch {
      setFreeTextError(`找不到 ${ticker} 的行情`);
    } finally {
      setValidating(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
      data-testid="add-symbol-dialog"
    >
      <div
        role="dialog"
        aria-label="新增商品"
        className="flex max-h-[85dvh] w-full max-w-[560px] flex-col overflow-hidden rounded-lg border border-tv-border bg-tv-workspace shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Typing / Delete / Backspace / Ctrl+Z inside the dialog
          // must never reach the chart's global shortcuts.
          e.stopPropagation();
        }}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-tv-border px-4 py-3">
          <h2 className="text-sm font-semibold text-tv-text-strong">
            新增商品
          </h2>
          <button
            type="button"
            aria-label="關閉"
            data-testid="add-symbol-close"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded text-lg leading-none text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
          >
            ×
          </button>
        </div>
        <div className="shrink-0 border-b border-tv-border p-3">
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setFreeTextError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && showFreeText) {
                e.preventDefault();
                void handleFreeText();
              }
            }}
            placeholder="搜尋，如 BTC、2330、AAPL、TAIEX"
            autoComplete="off"
            className="w-full rounded bg-tv-panel px-3 py-2 text-base text-tv-text outline-none placeholder:text-tv-dim focus:ring-1 focus:ring-tv-accent"
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {CATEGORY_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                data-testid={`add-symbol-cat-${chip.id}`}
                onClick={() => setCategory(chip.id)}
                className={`rounded-full px-3 py-1 text-xs font-medium ${
                  category === chip.id
                    ? 'bg-tv-accent text-tv-text-strong'
                    : 'bg-tv-panel text-tv-text-2 hover:bg-tv-hover'
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {EXCHANGE_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                data-testid={`add-symbol-ex-${chip.id}`}
                onClick={() => setExchange(chip.id)}
                className={`rounded-full px-3 py-1 text-xs font-medium ${
                  exchange === chip.id
                    ? 'bg-tv-accent text-tv-text-strong'
                    : 'bg-tv-panel text-tv-text-2 hover:bg-tv-hover'
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {symbolList === null && query.trim() !== '' && (
            <p className="px-4 py-2 text-xs text-tv-muted">載入標的中…</p>
          )}
          {searching && visibleRows.length === 0 && (
            <p className="px-4 py-2 text-xs text-tv-muted">搜尋中…</p>
          )}
          {yahooFailed && (
            <p className="border-b border-tv-border px-4 py-2 text-[11px] text-tv-dim">
              Yahoo 搜尋暫時無法使用，僅顯示精選清單
            </p>
          )}
          {visibleRows.length === 0 && !searching && (
            <p className="px-4 py-3 text-xs leading-relaxed text-tv-muted">
              {query.trim() === ''
                ? '輸入代號或名稱搜尋，如 BTC、2330、AAPL、TAIEX。'
                : '找不到相關標的'}
            </p>
          )}
          {visibleRows.map((row) => (
            <div
              key={row.key}
              data-testid={`add-symbol-row-${row.symbol}`}
              onClick={() => handleRowClick(row)}
              className="flex cursor-pointer items-center gap-3 border-b border-tv-border/50 px-4 py-2.5 hover:bg-tv-hover"
            >
              {row.kind === 'spot' ? (
                <CryptoIcon
                  baseAsset={baseAssetOf(row.symbol)}
                  letter={row.symbol[0] ?? '?'}
                  sizeClass="h-8 w-8"
                  textClass="text-xs"
                  bgColor={iconColorFor(row.symbol)}
                />
              ) : (
                <span
                  aria-hidden
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold text-tv-text-strong"
                  style={{ backgroundColor: iconColorFor(row.symbol) }}
                >
                  {row.symbol[0] ?? '?'}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-bold text-tv-text-strong">
                    {row.symbol}
                  </span>
                  <span className="shrink-0 rounded bg-tv-active px-1 py-px text-[10px] font-medium text-tv-text-2">
                    {categoryLabel(row.category)}
                  </span>
                </span>
                <span className="block truncate text-xs text-tv-muted">
                  {row.name}
                  {row.exchange ? ` · ${row.exchange}` : ''}
                </span>
              </span>
              <span
                aria-label={row.inList ? '已加入，點按移除' : '點按加入'}
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-base leading-none ${
                  row.inList
                    ? 'bg-tv-accent/20 text-tv-accent'
                    : 'bg-tv-panel text-tv-text-2 hover:bg-tv-hover'
                }`}
              >
                {row.inList ? '✓' : '＋'}
              </span>
            </div>
          ))}
          {showFreeText && (
            <div
              data-testid="add-symbol-freetext"
              onClick={() => void handleFreeText()}
              className="flex cursor-pointer items-center gap-3 border-b border-tv-border/50 px-4 py-2.5 hover:bg-tv-hover"
            >
              <span
                aria-hidden
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-tv-panel text-xs font-bold text-tv-text-2"
              >
                {normalizedQuery[0] ?? '?'}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-bold text-tv-text-strong">
                  直接加入 {normalizedQuery}
                </span>
                <span className="block truncate text-xs text-tv-muted">
                  {queryGroup !== null
                    ? STOCK_GROUP_LABELS[queryGroup]
                    : ''}
                  {validating ? ' · 驗證中…' : ''}
                </span>
              </span>
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-tv-panel text-base leading-none text-tv-text-2">
                ＋
              </span>
            </div>
          )}
          {freeTextError && (
            <p className="px-4 py-2 text-[11px] text-tv-down">
              {freeTextError}
            </p>
          )}
        </div>
        <p className="shrink-0 border-t border-tv-border px-4 py-2 text-[11px] leading-relaxed text-tv-dim">
          資料來源：Binance（現貨）· OKX（現貨）· Yahoo Finance（台股／美股／指數）
        </p>
      </div>
    </div>
  );
}
