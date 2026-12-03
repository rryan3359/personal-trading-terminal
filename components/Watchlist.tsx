'use client';

/**
 * Watchlist.tsx — right watchlist panel (redesigned 2026-12-03, fig 1).
 *
 * One grouped list instead of the old crypto/stock tabs, with group
 * headers (加密貨幣 / 台股 / 美股 / 指數） and the four columns
 * 商品 / 最新價 / 漲跌 / 漲跌% for every row. Click a row to switch
 * the chart; × removes it. The `+` button in the header opens the
 * add-symbol dialog (AddSymbolDialog); the stock quick-add input at
 * the bottom stays as the typed-entry fallback.
 *
 * Crypto rows: live Binance 24h ticker (GET /api/tickers, 5s poll),
 * unchanged. Stock/index rows: Yahoo daily quotes (GET /api/klines
 * interval=1d limit=2, 30s poll — the last bar's close is the current
 * price, the previous close gives 漲跌/漲跌%); "—" until the first
 * quote lands, last-known kept on failure. Quotes are display-only.
 *
 * Mobile (<md): a slide-over drawer from the right, opened from the
 * toolbar (☰ 自選）. The same component serves desktop + mobile, so
 * the redesign covers both.
 */

import { useEffect, useMemo, useState } from 'react';
import type { SymbolInfo } from '@/lib/symbols';
import { formatPrice } from '@/lib/format';
import CryptoIcon from '@/components/CryptoIcon';
import { baseAssetOf } from '@/lib/crypto-icons';
import { iconColorFor } from '@/lib/watchlist-ui';
import {
  classifyTicker,
  isStockTickerFormat,
  normalizeStockTicker,
  quoteFromDailyBars,
  quoteWindowStart,
  STOCK_GROUP_LABELS,
  type StockGroup,
  type StockQuote,
} from '@/lib/stock-tickers';
import AddSymbolDialog from '@/components/AddSymbolDialog';
import type { DataSourceId } from '@/lib/types';

export { normalizeStockTicker } from '@/lib/stock-tickers';

export interface WatchlistProps {
  symbols: string[];
  activeSymbol: string;
  onSelect: (symbol: string) => void;
  onAdd: (symbol: string) => void;
  onRemove: (symbol: string) => void;
  /** TW/US/index tickers on the stock watchlist (Yahoo Finance source). */
  stockSymbols: string[];
  onAddStock: (ticker: string) => void;
  onRemoveStock: (ticker: string) => void;
  /** Click a stock row: switch the chart to that ticker (Yahoo). */
  onSelectStock: (ticker: string) => void;
  /** Current data source, for the stock rows' active highlight. */
  activeSource?: DataSourceId;
  /** Binance spot symbols, or null while still loading. */
  symbolList?: SymbolInfo[] | null;
  /** Mobile only: whether the slide-over drawer is open. */
  mobileOpen?: boolean;
  /** Mobile only: close the drawer. */
  onCloseMobile?: () => void;
  /** Desktop only (md+): the right panel is collapsed to a narrow
   *  rail. Mobile is unaffected — the drawer always opens expanded. */
  collapsed?: boolean;
  /** Desktop only: toggle the collapsed rail. */
  onToggleCollapse?: () => void;
}

/** 24h ticker refresh interval for the crypto price / change columns. */
const TICKER_POLL_MS = 5000;
/** Yahoo daily-quote refresh interval for the stock/index columns.
 *  The server-side 1d cache TTL is 5 min, so a 30s cadence costs at
 *  most one upstream Yahoo call per ticker per 5 min (see design.md). */
const STOCK_QUOTE_POLL_MS = 30_000;

/** Numeric column widths (mobile / desktop). The panel is 92vw on
 *  mobile and 360px on desktop; 11px mono numbers need 64px for a
 *  9-digit price, 10px on mobile fits the same in 56px. */
const COL_PRICE = 'w-[56px] shrink-0 text-right tabular-nums md:w-[64px]';
const COL_CHANGE = 'w-[56px] shrink-0 text-right tabular-nums md:w-[64px]';
const COL_PCT = 'w-[44px] shrink-0 text-right tabular-nums md:w-[52px]';
const NUM_TEXT = 'text-[10px] md:text-[11px]';

/** Quote assets a Binance spot symbol can end in (fallback when the
 *  symbol list has not loaded yet — derived from the symbol itself). */
const QUOTE_SUFFIXES = ['USDT', 'USDC', 'FDUSD', 'TUSD', 'BTC', 'ETH', 'BNB'];

function quoteFor(symbol: string, info?: SymbolInfo): string | null {
  if (info) return info.quoteAsset;
  for (const q of QUOTE_SUFFIXES) {
    if (symbol.endsWith(q) && symbol.length > q.length) return q;
  }
  return null;
}

interface TickerPrice {
  price: number;
  change: number;
}

type GroupId = 'crypto' | StockGroup;

const GROUP_ORDER: GroupId[] = ['crypto', 'tw', 'us', 'index'];

const GROUP_LABELS: Record<GroupId, string> = {
  crypto: '加密貨幣',
  tw: STOCK_GROUP_LABELS.tw,
  us: STOCK_GROUP_LABELS.us,
  index: STOCK_GROUP_LABELS.index,
};

export default function Watchlist({
  symbols,
  activeSymbol,
  onSelect,
  onAdd,
  onRemove,
  stockSymbols,
  onAddStock,
  onRemoveStock,
  onSelectStock,
  activeSource,
  symbolList = null,
  mobileOpen = false,
  onCloseMobile,
  collapsed = false,
  onToggleCollapse,
}: WatchlistProps) {
  const [stockInput, setStockInput] = useState('');
  const [stockError, setStockError] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  /** Collapsed group sections (default: all expanded). */
  const [collapsedGroups, setCollapsedGroups] = useState<
    Partial<Record<GroupId, boolean>>
  >({});
  /** Last-known 24h ticker per symbol (kept on fetch failure). */
  const [prices, setPrices] = useState<Record<string, TickerPrice>>({});
  /** Last-known daily quote per stock/index ticker (kept on failure). */
  const [stockQuotes, setStockQuotes] = useState<
    Record<string, StockQuote>
  >({});

  // Poll the 24h ticker for the listed symbols so the price / change
  // columns stay live (same Binance public host as /api/klines).
  useEffect(() => {
    if (symbols.length === 0) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(
          `/api/tickers?symbols=${symbols.join(',')}`,
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          tickers?: Array<{
            symbol: string;
            lastPrice: number;
            priceChangePercent: number;
          }>;
        };
        if (cancelled || !Array.isArray(json.tickers)) return;
        setPrices((prev) => {
          const next = { ...prev };
          for (const t of json.tickers ?? []) {
            next[t.symbol] = {
              price: t.lastPrice,
              change: t.priceChangePercent,
            };
          }
          return next;
        });
      } catch {
        // Keep the last-known prices; the next poll retries.
      }
    };
    load();
    const id = setInterval(load, TICKER_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [symbols]);

  // Poll daily quotes for the stock/index rows (Yahoo, 30s). One
  // /api/klines call per ticker (interval=1d limit=2, narrow
  // day-quantized window — never the 5-year default range). The
  // dispatcher cache (1d TTL 5 min) keeps upstream Yahoo calls to at
  // most one per ticker per 5 min; the budget arithmetic is in
  // design.md §2.
  useEffect(() => {
    if (stockSymbols.length === 0) return;
    let cancelled = false;
    const load = async () => {
      const startTime = quoteWindowStart();
      const settled = await Promise.allSettled(
        stockSymbols.map(async (ticker) => {
          const res = await fetch(
            `/api/klines?source=yahoo&symbol=${encodeURIComponent(ticker)}&interval=1d&limit=2&startTime=${startTime}`,
          );
          if (!res.ok) return null;
          const json = (await res.json()) as {
            klines?: Array<{
              timestamp: number;
              open: number;
              high: number;
              low: number;
              close: number;
              volume: number;
            }>;
          };
          if (!Array.isArray(json.klines)) return null;
          return { ticker, quote: quoteFromDailyBars(json.klines) };
        }),
      );
      if (cancelled) return;
      setStockQuotes((prev) => {
        const next: Record<string, StockQuote> = {};
        // Prune tickers that left the list.
        for (const t of stockSymbols) {
          if (prev[t] !== undefined) next[t] = prev[t];
        }
        for (const r of settled) {
          if (r.status !== 'fulfilled' || r.value === null) continue;
          if (r.value.quote !== null) next[r.value.ticker] = r.value.quote;
        }
        return next;
      });
    };
    load();
    const id = setInterval(load, STOCK_QUOTE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [stockSymbols]);

  /** Quick-add fallback (the old stock-tab text input): normalize
   *  first (so 2330.TW is accepted, as before), then validate the
   *  canonical form. The ticker is stored canonical (bare,
   *  uppercased) and selected immediately, like the dialog's add flow. */
  const submitStock = () => {
    const ticker = normalizeStockTicker(stockInput);
    if (!ticker) return;
    if (!isStockTickerFormat(ticker) || classifyTicker(ticker) === null) {
      setStockError('代號格式不正確（例：NVDA、2330、^TWII）');
      return;
    }
    if (
      stockSymbols.some((t) => normalizeStockTicker(t) === ticker)
    ) {
      setStockError(`${ticker} 已經在清單裡`);
      return;
    }
    setStockError('');
    setStockInput('');
    onAddStock(ticker);
    onSelectStock(ticker);
  };

  const toggleGroup = (group: GroupId) => {
    setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }));
  };

  const stockByGroup = useMemo(() => {
    const out: Record<StockGroup, string[]> = { tw: [], us: [], index: [] };
    for (const t of stockSymbols) {
      const g = classifyTicker(t);
      if (g !== null) out[g].push(t);
    }
    return out;
  }, [stockSymbols]);

  const isEmpty = symbols.length === 0 && stockSymbols.length === 0;

  const renderCryptoRow = (symbol: string) => {
    const active = symbol === activeSymbol;
    const tick = prices[symbol];
    const up = (tick?.change ?? 0) >= 0;
    const changeColor = tick
      ? up
        ? 'text-tv-up'
        : 'text-tv-down'
      : 'text-tv-muted';
    // Absolute 24h change, derived from the real last price and
    // the real 24h percent change (the tickers API returns no
    // absolute-change field): prevClose = price / (1 + pct/100).
    const absChange = tick
      ? tick.price - tick.price / (1 + tick.change / 100)
      : 0;
    const info = symbolList?.find((i) => i.symbol === symbol);
    const quote = quoteFor(symbol, info);
    const letter = info?.baseAsset?.[0] ?? symbol[0] ?? '?';
    return (
      <div
        key={symbol}
        data-testid={`watchlist-row-${symbol}`}
        onClick={() => onSelect(symbol)}
        className={`group relative flex cursor-pointer items-center gap-2 px-2 py-2 ${
          active
            ? 'bg-[#1e222d] md:bg-tv-active'
            : 'hover:bg-[#1a1e29] md:hover:bg-tv-hover'
        }`}
      >
        {active && (
          <span
            className="absolute left-0 top-1.5 bottom-1.5 hidden w-[2px] rounded-full bg-tv-accent md:block"
            aria-hidden="true"
          />
        )}
        <CryptoIcon
          baseAsset={info?.baseAsset ?? baseAssetOf(symbol)}
          letter={letter}
          sizeClass="h-7 w-7"
          textClass="text-xs"
          bgColor={iconColorFor(symbol)}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-xs font-bold text-tv-text-strong">
              {symbol}
            </span>
            {quote && (
              <span className="shrink-0 rounded bg-tv-active px-1 py-px text-[10px] font-medium text-tv-text-2">
                {quote}
              </span>
            )}
          </span>
          <span className="block truncate text-[11px] text-tv-muted">
            Binance 現貨
          </span>
        </span>
        <span className={`${COL_PRICE} ${NUM_TEXT} font-medium tabular-nums ${tick ? 'text-tv-text-strong' : 'text-tv-muted'}`}>
          {tick ? formatPrice(tick.price) : '—'}
        </span>
        <span className={`${COL_CHANGE} ${NUM_TEXT} ${changeColor}`}>
          {tick
            ? `${up ? '+' : '-'}${formatPrice(Math.abs(absChange))}`
            : '—'}
        </span>
        <span className={`${COL_PCT} ${NUM_TEXT} ${changeColor}`}>
          {tick ? `${up ? '+' : ''}${tick.change.toFixed(2)}%` : '—'}
        </span>
        <button
          aria-label={`移除 ${symbol}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(symbol);
          }}
          className="w-4 shrink-0 rounded px-1 text-tv-dim opacity-0 hover:bg-tv-elevated hover:text-tv-text-strong group-hover:opacity-100 max-md:opacity-70"
        >
          ×
        </button>
      </div>
    );
  };

  const renderStockRow = (ticker: string) => {
    const group = classifyTicker(ticker);
    const active =
      activeSource === 'yahoo' &&
      normalizeStockTicker(ticker) === activeSymbol;
    const quote = stockQuotes[ticker];
    const up = (quote?.change ?? 0) >= 0;
    const changeColor = quote
      ? up
        ? 'text-tv-up'
        : 'text-tv-down'
      : 'text-tv-muted';
    return (
      <div
        key={ticker}
        data-testid={`watchlist-row-${ticker}`}
        onClick={() => onSelectStock(ticker)}
        className={`group relative flex cursor-pointer items-center gap-2 px-2 py-2 ${
          active
            ? 'bg-[#1e222d] md:bg-tv-active'
            : 'hover:bg-[#1a1e29] md:hover:bg-tv-hover'
        }`}
      >
        {active && (
          <span
            className="absolute left-0 top-1.5 bottom-1.5 hidden w-[2px] rounded-full bg-tv-accent md:block"
            aria-hidden="true"
          />
        )}
        <span
          aria-hidden
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-tv-text-strong"
          style={{ backgroundColor: iconColorFor(ticker) }}
        >
          {ticker[0] ?? '?'}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-xs font-bold text-tv-text-strong">
              {ticker}
            </span>
            {group && (
              <span className="shrink-0 rounded bg-tv-active px-1 py-px text-[10px] font-medium text-tv-text-2">
                {STOCK_GROUP_LABELS[group]}
              </span>
            )}
          </span>
          <span className="block truncate text-[11px] text-tv-muted">
            Yahoo Finance
          </span>
        </span>
        <span className={`${COL_PRICE} ${NUM_TEXT} font-medium tabular-nums ${quote ? 'text-tv-text-strong' : 'text-tv-muted'}`}>
          {quote ? formatPrice(quote.price) : '—'}
        </span>
        <span className={`${COL_CHANGE} ${NUM_TEXT} ${changeColor}`}>
          {quote?.change !== null && quote?.change !== undefined
            ? `${up ? '+' : '-'}${formatPrice(Math.abs(quote.change))}`
            : '—'}
        </span>
        <span className={`${COL_PCT} ${NUM_TEXT} ${changeColor}`}>
          {quote?.changePct !== null && quote?.changePct !== undefined
            ? `${up ? '+' : ''}${quote.changePct.toFixed(2)}%`
            : '—'}
        </span>
        <button
          aria-label={`移除 ${ticker}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemoveStock(ticker);
          }}
          className="w-4 shrink-0 rounded px-1 text-tv-dim opacity-0 hover:bg-tv-elevated hover:text-tv-text-strong group-hover:opacity-100 max-md:opacity-70"
        >
          ×
        </button>
      </div>
    );
  };

  const renderGroup = (group: GroupId, items: string[]) => {
    if (items.length === 0) return null;
    const collapsedGroup = collapsedGroups[group] === true;
    return (
      <div key={group}>
        <button
          type="button"
          onClick={() => toggleGroup(group)}
          className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-[11px] font-medium text-tv-text-2 hover:bg-tv-hover"
        >
          <span
            aria-hidden
            className={`inline-block text-[10px] transition-transform ${collapsedGroup ? '' : 'rotate-90'}`}
          >
            ›
          </span>
          {GROUP_LABELS[group]}
          <span className="text-tv-dim">({items.length})</span>
        </button>
        {!collapsedGroup && (
          <>
            {group === 'crypto'
              ? items.map(renderCryptoRow)
              : items.map(renderStockRow)}
          </>
        )}
      </div>
    );
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 md:hidden"
          onClick={onCloseMobile}
        />
      )}
      <aside
        data-testid="watchlist-panel"
        className={`flex h-full w-[92vw] shrink-0 flex-col border-l border-tv-border bg-tv-workspace transition-transform duration-200 max-md:bg-[#131722]/80 max-md:backdrop-blur-xl ${
          collapsed ? 'md:w-10' : 'md:w-[360px]'
        } ${
          mobileOpen
            ? 'max-md:translate-x-0'
            : 'max-md:translate-x-full'
        } max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-50 max-md:shadow-2xl`}
      >
      {/* Desktop collapsed rail (md+ only): a narrow strip with an
          expand button, so the panel is never lost once collapsed. */}
      {collapsed && (
        <button
          type="button"
          data-testid="watchlist-expand"
          aria-label="展開自選清單"
          title="展開自選清單"
          onClick={onToggleCollapse}
          className="hidden w-full flex-1 flex-col items-center gap-2 pt-3 text-tv-muted hover:bg-tv-hover hover:text-tv-text-strong md:flex"
        >
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M13 5l-5 5 5 5" />
            <path d="M8 5l-5 5 5 5" />
          </svg>
          <span className="text-[11px] font-medium [writing-mode:vertical-rl]">
            自選清單
          </span>
        </button>
      )}
      {/* Panel content. Hidden on desktop while collapsed (md:hidden);
          the mobile drawer always shows it. The component stays
          mounted while collapsed, so tab / search text / scroll
          position are kept. */}
      <div
        className={`${
          collapsed ? 'max-md:flex md:hidden' : 'flex'
        } min-h-0 flex-1 flex-col`}
      >
      <div className="flex shrink-0 items-center gap-1 border-b border-tv-border px-2 py-2">
        <span className="flex-1 px-1 text-xs font-semibold text-tv-text-strong">
          自選清單
        </span>
        <button
          type="button"
          data-testid="watchlist-add-open"
          aria-label="新增商品"
          title="新增商品"
          onClick={() => setDialogOpen(true)}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-lg leading-none text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
        >
          ＋
        </button>
        {/* Desktop: collapse the panel to the narrow rail. */}
        <button
          type="button"
          data-testid="watchlist-collapse"
          aria-label="收合自選清單"
          title="收合自選清單"
          onClick={onToggleCollapse}
          className="hidden h-7 w-7 shrink-0 items-center justify-center text-tv-muted hover:bg-tv-hover hover:text-tv-text-strong md:flex"
        >
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 5l5 5-5 5" />
            <path d="M12 5l5 5-5 5" />
          </svg>
        </button>
        {/* Mobile: close the drawer. */}
        <button
          type="button"
          data-testid="watchlist-close-mobile"
          aria-label="關閉自選清單"
          title="關閉自選清單"
          onClick={onCloseMobile}
          className="flex h-7 w-7 shrink-0 items-center justify-center text-base leading-none text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong md:hidden"
        >
          ×
        </button>
      </div>
      {/* Column headers (fig 1): 商品 / 最新價 / 漲跌 / 漲跌%. */}
      <div className="flex shrink-0 items-center gap-2 border-b border-tv-border px-2 py-1 text-[10px] text-tv-dim md:text-[11px]">
        <span className="min-w-0 flex-1">商品</span>
        <span className={COL_PRICE}>最新價</span>
        <span className={COL_CHANGE}>漲跌</span>
        <span className={COL_PCT}>漲跌%</span>
        <span className="w-4 shrink-0" aria-hidden />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isEmpty && (
          <p className="p-3 text-xs leading-relaxed text-tv-muted">
            自選清單是空的。點右上角 ＋ 新增商品，或在下方快速加入股票代號。
          </p>
        )}
        {GROUP_ORDER.map((group) =>
          renderGroup(
            group,
            group === 'crypto' ? symbols : stockByGroup[group],
          ),
        )}
      </div>
      {/* Stock quick-add fallback (the old stock-tab text input):
          typed entry stays available without opening the dialog. */}
      <div className="shrink-0 border-t border-tv-border p-2">
        <div className="flex gap-1.5">
          <input
            value={stockInput}
            onChange={(e) => {
              setStockInput(e.target.value);
              setStockError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitStock();
            }}
            placeholder="快速加入股票代號，如 2330、^TWII"
            autoComplete="off"
            className="min-w-0 flex-1 rounded bg-tv-panel px-2 py-1.5 text-xs text-tv-text outline-none placeholder:text-tv-dim focus:ring-1 focus:ring-tv-accent"
          />
          <button
            onClick={submitStock}
            className="shrink-0 rounded bg-tv-accent px-2.5 text-xs font-medium text-tv-text-strong hover:bg-tv-accent-hover"
          >
            新增
          </button>
        </div>
        {stockError && (
          <p className="mt-1 text-[11px] text-tv-down">{stockError}</p>
        )}
      </div>
      <p className="shrink-0 border-t border-tv-border px-3 py-2 text-[11px] leading-relaxed text-tv-dim">
        資料來源：Binance（現貨）· Yahoo Finance（台股／美股／指數）
        <br />
        點選切換圖表
      </p>
      </div>
      </aside>
      {/* Rendered outside the aside: the aside's transform (mobile
          drawer slide) would break fixed positioning of the dialog. */}
      <AddSymbolDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        symbolList={symbolList ?? null}
        cryptoSymbols={symbols}
        stockSymbols={stockSymbols}
        onAddCrypto={onAdd}
        onRemoveCrypto={onRemove}
        onAddStock={onAddStock}
        onRemoveStock={onRemoveStock}
        onSelectStock={onSelectStock}
      />
    </>
  );
}
