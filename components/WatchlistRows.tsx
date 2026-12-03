/**
 * components/WatchlistRows.tsx — shared watchlist row + group rendering.
 *
 * Extracted verbatim from Watchlist.tsx (2026-12-03 redesign) so the
 * desktop panel and the mobile full page render identical rows. The
 * desktop path passes no extras, so its output is unchanged; the
 * mobile page passes `leading` (edit-mode drag handle), `rowStyle`
 * (drag translate) and `removeAlwaysVisible` (edit-mode ×).
 */

'use client';

import type { CSSProperties, ReactNode, Ref } from 'react';
import type { SymbolInfo } from '@/lib/symbols';
import { formatPrice } from '@/lib/format';
import CryptoIcon from '@/components/CryptoIcon';
import { baseAssetOf } from '@/lib/crypto-icons';
import { iconColorFor } from '@/lib/watchlist-ui';
import {
  classifyTicker,
  normalizeStockTicker,
  STOCK_GROUP_LABELS,
  type StockGroup,
  type StockQuote,
} from '@/lib/stock-tickers';
import type { TickerPrice } from '@/lib/watchlist-quotes';

/** Numeric column widths (mobile / desktop). The panel is 92vw on
 *  mobile and 360px on desktop; 11px mono numbers need 64px for a
 *  9-digit price, 10px on mobile fits the same in 56px. */
export const COL_PRICE = 'w-[56px] shrink-0 text-right tabular-nums md:w-[64px]';
export const COL_CHANGE = 'w-[56px] shrink-0 text-right tabular-nums md:w-[64px]';
export const COL_PCT = 'w-[44px] shrink-0 text-right tabular-nums md:w-[52px]';
export const NUM_TEXT = 'text-[10px] md:text-[11px]';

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

export type GroupId = 'crypto' | StockGroup;

export const GROUP_ORDER: GroupId[] = ['crypto', 'tw', 'us', 'index'];

export const GROUP_LABELS: Record<GroupId, string> = {
  crypto: '加密貨幣',
  tw: STOCK_GROUP_LABELS.tw,
  us: STOCK_GROUP_LABELS.us,
  index: STOCK_GROUP_LABELS.index,
};

interface RowExtras {
  /** Extra node before the icon (mobile edit-mode drag handle). */
  leading?: ReactNode;
  /** × remove button always visible (mobile edit mode). */
  removeAlwaysVisible?: boolean;
  /** Drag translate / highlight while a row is being dragged. */
  rowStyle?: CSSProperties;
  rowRef?: Ref<HTMLDivElement>;
}

export function WatchlistCryptoRow({
  symbol,
  active,
  tick,
  symbolList,
  onSelect,
  onRemove,
  leading,
  removeAlwaysVisible = false,
  rowStyle,
  rowRef,
}: {
  symbol: string;
  active: boolean;
  tick: TickerPrice | undefined;
  symbolList: SymbolInfo[] | null;
  onSelect: (symbol: string) => void;
  onRemove: (symbol: string) => void;
} & RowExtras) {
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
      ref={rowRef}
      style={rowStyle}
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
      {leading}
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
        className={`w-4 shrink-0 rounded px-1 text-tv-dim hover:bg-tv-elevated hover:text-tv-text-strong group-hover:opacity-100 max-md:opacity-70 ${removeAlwaysVisible ? 'opacity-100' : 'opacity-0'}`}
      >
        ×
      </button>
    </div>
  );
}

export function WatchlistStockRow({
  ticker,
  active,
  quote,
  onSelect,
  onRemove,
  leading,
  removeAlwaysVisible = false,
  rowStyle,
  rowRef,
}: {
  ticker: string;
  active: boolean;
  quote: StockQuote | undefined;
  onSelect: (ticker: string) => void;
  onRemove: (ticker: string) => void;
} & RowExtras) {
  const group = classifyTicker(ticker);
  const up = (quote?.change ?? 0) >= 0;
  const changeColor = quote
    ? up
      ? 'text-tv-up'
      : 'text-tv-down'
    : 'text-tv-muted';
  return (
    <div
      ref={rowRef}
      style={rowStyle}
      data-testid={`watchlist-row-${ticker}`}
      onClick={() => onSelect(ticker)}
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
      {leading}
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
          onRemove(ticker);
        }}
        className={`w-4 shrink-0 rounded px-1 text-tv-dim hover:bg-tv-elevated hover:text-tv-text-strong group-hover:opacity-100 max-md:opacity-70 ${removeAlwaysVisible ? 'opacity-100' : 'opacity-0'}`}
      >
        ×
      </button>
    </div>
  );
}

export function WatchlistGroupHeader({
  group,
  count,
  collapsed,
  onToggle,
}: {
  group: GroupId;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-[11px] font-medium text-tv-text-2 hover:bg-tv-hover"
    >
      <span
        aria-hidden
        className={`inline-block text-[10px] transition-transform ${collapsed ? '' : 'rotate-90'}`}
      >
        ›
      </span>
      {GROUP_LABELS[group]}
      <span className="text-tv-dim">({count})</span>
    </button>
  );
}

/** Column headers (fig 1): 商品 / 最新價 / 漲跌 / 漲跌%. */
export function WatchlistColumnHeader() {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-tv-border px-2 py-1 text-[10px] text-tv-dim md:text-[11px]">
      <span className="min-w-0 flex-1">商品</span>
      <span className={COL_PRICE}>最新價</span>
      <span className={COL_CHANGE}>漲跌</span>
      <span className={COL_PCT}>漲跌%</span>
      <span className="w-4 shrink-0" aria-hidden />
    </div>
  );
}

/** Stock-row active check shared by the panel and the mobile page:
 *  the row is active when the chart is on Yahoo and the bare ticker
 *  matches the chart symbol. */
export function isStockRowActive(
  ticker: string,
  activeSource: string | undefined,
  activeSymbol: string,
): boolean {
  return (
    activeSource === 'yahoo' &&
    normalizeStockTicker(ticker) === activeSymbol
  );
}
