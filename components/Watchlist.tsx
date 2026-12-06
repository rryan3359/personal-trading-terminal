'use client';

/**
 * Watchlist.tsx — right watchlist panel (redesigned 2026-12-03, fig 1;
 * restyled 2026-12-05 to match the mobile page, Ryan).
 *
 * One list with a category pill row (加密貨幣 / 台股 / 美股 / 指數）
 * filtering it in place — a filter, not separate lists — and the
 * three columns 商品 / 最新價 / 漲跌% for every row. Click a row to
 * switch the chart; × removes it (always visible, like mobile). The
 * `+` button in the header opens the add-symbol dialog
 * (AddSymbolDialog); the stock quick-add input at the bottom stays
 * as the typed-entry fallback.
 *
 * The category filter is owned by page.tsx (`watchlistCategory`) and
 * SHARED with the mobile full page — one state, both surfaces — so
 * the pill selected on mobile is the pill selected here, and the
 * chart capsule swipe scopes to the same category. NOT persisted —
 * resets to 加密貨幣 on load. 指數 pill appears only when the list
 * has index entries; if the current category's pill is gone (last
 * index entry removed), the panel falls back to 加密貨幣.
 * Adding a symbol (dialog or quick-add) switches the filter to that
 * symbol's category, so the added row is never hidden by the filter
 * (same as the mobile page).
 *
 * Crypto rows: live Binance 24h ticker (GET /api/tickers, 5s poll),
 * unchanged. Stock/index rows: Yahoo daily quotes (GET /api/klines
 * interval=1d limit=2, 30s poll — the last bar's close is the current
 * price, the previous close gives 漲跌%); "—" until the first
 * quote lands, last-known kept on failure. Quotes are display-only.
 * The polling lives in lib/watchlist-quotes.ts and the row rendering
 * in components/WatchlistRows.tsx, shared with the mobile full page;
 * this component only keeps the panel chrome (header / pill row /
 * drawer / collapse / quick-add / dialog).
 *
 * Mobile (<md): a slide-over drawer from the right, opened from the
 * toolbar (☰ 自選）. The same component serves desktop + mobile, so
 * the restyle covers both.
 */

import { useMemo, useState } from 'react';
import type { SymbolInfo } from '@/lib/symbols';
import {
  classifyTicker,
  isStockTickerFormat,
  normalizeStockTicker,
  type StockGroup,
} from '@/lib/stock-tickers';
import { useWatchlistQuotes } from '@/lib/watchlist-quotes';
import {
  GROUP_LABELS,
  isStockRowActive,
  WatchlistColumnHeader,
  WatchlistCryptoRow,
  WatchlistStockRow,
  type GroupId,
} from '@/components/WatchlistRows';
import AddSymbolDialog from '@/components/AddSymbolDialog';
import type { DataSourceId } from '@/lib/types';

export { normalizeStockTicker } from '@/lib/stock-tickers';

export interface WatchlistProps {
  symbols: string[];
  activeSymbol: string;
  onSelect: (symbol: string) => void;
  onAdd: (symbol: string) => void;
  onRemove: (symbol: string) => void;
  /** TW/US tickers on the stock watchlist (Yahoo Finance source). */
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
  /** Category filter, owned by page.tsx and shared with the mobile
   *  full page (see the header comment) — one state, both surfaces.
   *  Required: the panel has no category state of its own. */
  category: GroupId;
  onCategoryChange: (group: GroupId) => void;
}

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
  category,
  onCategoryChange,
}: WatchlistProps) {
  const [stockInput, setStockInput] = useState('');
  const [stockError, setStockError] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const { prices, stockQuotes } = useWatchlistQuotes(
    symbols,
    stockSymbols,
  );

  /** Quick-add fallback (the old stock-tab text input): normalize
   *  first (so 2330.TW is accepted, as before), then validate the
   *  canonical form. The ticker is stored canonical (bare,
   *  uppercased) and selected immediately, like the dialog's add flow.
   *  Also switches the filter to the added ticker's category, so the
   *  new row is never hidden behind the current pill (mobile does
   *  the same on dialog add). */
  const submitStock = () => {
    const ticker = normalizeStockTicker(stockInput);
    if (!ticker) return;
    const group = classifyTicker(ticker);
    if (!isStockTickerFormat(ticker) || group === null) {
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
    onCategoryChange(group);
    onSelectStock(ticker);
  };

  /** Dialog add: switch the filter to the added symbol's category,
   *  same reason as submitStock (mobile page does the same). */
  const handleAddCrypto = (s: string) => {
    onAdd(s);
    onCategoryChange('crypto');
  };
  const handleAddStock = (t: string) => {
    onAddStock(t);
    const group = classifyTicker(t);
    if (group !== null) onCategoryChange(group);
  };

  const stockByGroup = useMemo(() => {
    const out: Record<StockGroup, string[]> = { tw: [], us: [], index: [] };
    for (const t of stockSymbols) {
      const g = classifyTicker(t);
      if (g !== null) out[g].push(t);
    }
    return out;
  }, [stockSymbols]);

  /** Pills shown: the three fixed categories, plus 指數 only when
   *  the list has index entries (same rule as the mobile page). If
   *  the current category's pill is gone (last index entry removed),
   *  fall back to 加密貨幣 so the panel never renders nothing. Any
   *  other category is kept even when empty — the user explicitly
   *  chose it. */
  const hasIndex = stockByGroup.index.length > 0;
  const visibleCategories: GroupId[] = hasIndex
    ? ['crypto', 'tw', 'us', 'index']
    : ['crypto', 'tw', 'us'];
  const effectiveCategory: GroupId = visibleCategories.includes(category)
    ? category
    : 'crypto';
  /** The one category on screen, in list order. */
  const groupItems =
    effectiveCategory === 'crypto'
      ? symbols
      : stockByGroup[effectiveCategory];

  const isEmpty = symbols.length === 0 && stockSymbols.length === 0;

  /** Rows for the effective category, without a group header — the
   *  pill row already names the category (same as the mobile page).
   *  × is always visible, like mobile (the shared row hides it until
   *  hover unless removeAlwaysVisible is set). */
  const renderCategoryRows = () =>
    effectiveCategory === 'crypto'
      ? groupItems.map((s) => (
          <WatchlistCryptoRow
            key={s}
            symbol={s}
            active={s === activeSymbol}
            tick={prices[s]}
            symbolList={symbolList}
            onSelect={onSelect}
            onRemove={onRemove}
            removeAlwaysVisible
          />
        ))
      : groupItems.map((t) => (
          <WatchlistStockRow
            key={t}
            ticker={t}
            active={isStockRowActive(t, activeSource, activeSymbol)}
            quote={stockQuotes[t]}
            onSelect={onSelectStock}
            onRemove={onRemoveStock}
            removeAlwaysVisible
          />
        ));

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
        className={`flex h-full w-[92vw] shrink-0 flex-col border-l border-tv-border bg-tv-workspace transition-transform duration-200 max-md:bg-[#000000]/80 max-md:backdrop-blur-xl ${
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
      {/* Category pill row (2026-12-05, Ryan: desktop like mobile):
          tap a pill to show only that category of the list — a
          filter, not separate lists. Active = white pill. 指數
          appears only when the list has index entries. */}
      <div
        data-testid="watchlist-category-pills"
        className="flex shrink-0 gap-2 overflow-x-auto border-b border-tv-border px-3 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {visibleCategories.map((group) => {
          const isActive = group === effectiveCategory;
          return (
            <button
              key={group}
              type="button"
              data-testid={`watchlist-cat-${group}`}
              aria-current={isActive ? 'true' : undefined}
              onClick={() => onCategoryChange(group)}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium ${
                isActive
                  ? 'bg-white text-black'
                  : 'bg-tv-panel text-tv-text-2 hover:text-tv-text-strong'
              }`}
            >
              {GROUP_LABELS[group]}
            </button>
          );
        })}
      </div>
      {/* Column headers (fig 1): 商品 / 最新價 / 漲跌%. */}
      <WatchlistColumnHeader />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isEmpty && (
          <p className="p-3 text-xs leading-relaxed text-tv-muted">
            自選清單是空的。點右上角 ＋ 新增商品，或在下方快速加入股票代號。
          </p>
        )}
        {!isEmpty && groupItems.length === 0 && (
          <p className="p-3 text-xs leading-relaxed text-tv-muted">
            {GROUP_LABELS[effectiveCategory]}還沒有商品。
          </p>
        )}
        {renderCategoryRows()}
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
            className="min-w-0 flex-1 rounded bg-tv-panel px-2 py-1.5 text-base text-tv-text outline-none placeholder:text-tv-dim focus:ring-1 focus:ring-tv-accent"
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
        onAddCrypto={handleAddCrypto}
        onRemoveCrypto={onRemove}
        onAddStock={handleAddStock}
        onRemoveStock={onRemoveStock}
        onSelectStock={onSelectStock}
      />
    </>
  );
}
