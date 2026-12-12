/**
 * components/MobileWatchlistPage.tsx — mobile-only full-page watchlist.
 *
 * Top bar (⋯ menu + search opening AddSymbolDialog; no centre chip —
 * the category pill row below filters the active list), category
 * pills (加密貨幣 / 台股 / 美股, + 指數 when the list has index
 * entries), 3-column list reusing the Watchlist rows/quotes,
 * 「＋ 增加商品」 list-end button opening the same dialog, footer
 * source line. ⋯ menu: 編輯 / 所有觀察清單 / ＋ 建立新清單.
 * List switching lives in the ⋯ sheet (所有觀察清單 — tap a list
 * to activate it); the sheet also has inline rename + two-tap
 * delete (default list undeletable). Edit mode: pointer-event drag
 * handles (Pointer Events + setPointerCapture + touch-action:none —
 * NEVER HTML5 drag-and-drop, it fails on touch). Reorder within the
 * display group only.
 *
 * Row tap → select symbol/stock AND switch back to the chart tab.
 * Dialog add/remove acts on the ACTIVE list and stays on this page
 * (no tab switch, so several symbols can be added in one go).
 * No × close button — the bottom nav is the way out.
 */

'use client';

import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { SymbolInfo } from '@/lib/symbols';
import type { DataSourceId } from '@/lib/types';
import type { WatchlistQuotesStore } from '@/lib/watchlist-quotes';
import {
  GROUP_LABELS,
  isStockRowActive,
  WatchlistColumnHeader,
  WatchlistCryptoRow,
  WatchlistStockRow,
  type GroupId,
} from '@/components/WatchlistRows';
import AddSymbolDialog from '@/components/AddSymbolDialog';
import {
  groupOfEntry,
  nextListName,
  splitEntries,
  type WatchlistGroup,
  type WatchlistList,
} from '@/lib/watchlists';

export interface MobileWatchlistPageProps {
  /** Quote store (lib/watchlist-quotes.ts): subscribed here so tick
   *  updates re-render only this page, never the chart tree. */
  quotesStore: WatchlistQuotesStore;
  lists: WatchlistList[];
  activeList: WatchlistList;
  activeSymbol: string;
  activeSource: DataSourceId;
  symbolList: SymbolInfo[] | null;
  /** Row tap: select + switch back to the chart tab. The source
   *  defaults to Binance; OKX rows pass 'okx'. */
  onSelectSymbol: (symbol: string, source?: 'binance' | 'okx') => void;
  onSelectStock: (ticker: string) => void;
  /** Dialog add: select, stay on this page. */
  onPickSymbol: (symbol: string, source?: 'binance' | 'okx') => void;
  onPickStock: (ticker: string) => void;
  onAddCrypto: (
    listId: string,
    symbol: string,
    source?: 'binance' | 'okx',
  ) => void;
  onRemoveCrypto: (
    listId: string,
    symbol: string,
    source?: 'binance' | 'okx',
  ) => void;
  onAddStock: (listId: string, ticker: string) => void;
  onRemoveStock: (listId: string, ticker: string) => void;
  onActivateList: (id: string) => void;
  onCreateList: (name: string) => void;
  onRenameList: (id: string, name: string) => void;
  onDeleteList: (id: string) => void;
  onReorder: (
    listId: string,
    group: WatchlistGroup,
    from: number,
    to: number,
  ) => void;
  /** Category filter, owned by page.tsx (2026-12-05): the capsule
   *  swipe scopes to this category, so the page cannot own it
   *  alone. NOT persisted — resets to 加密貨幣 on load. */
  category: GroupId;
  onCategoryChange: (group: GroupId) => void;
  /** Collapse transition (2026-12-05): true while the page is
   *  animating out before an expand back to the chart — the root
   *  plays tab-out and stops taking taps. Otherwise the root plays
   *  the tab-in mount animation. */
  leaving?: boolean;
}

type SheetKind = 'menu' | 'lists' | null;

interface DragState {
  group: WatchlistGroup;
  from: number;
  target: number;
  dy: number;
  rowH: number;
}

export default function MobileWatchlistPage({
  quotesStore,
  lists,
  activeList,
  activeSymbol,
  activeSource,
  symbolList,
  onSelectSymbol,
  onSelectStock,
  onPickSymbol,
  onPickStock,
  onAddCrypto,
  onRemoveCrypto,
  onAddStock,
  onRemoveStock,
  onActivateList,
  onCreateList,
  onRenameList,
  onDeleteList,
  onReorder,
  category,
  onCategoryChange,
  leaving = false,
}: MobileWatchlistPageProps) {
  const { prices, stockQuotes, okxPrices } = useSyncExternalStore(
    quotesStore.subscribe,
    quotesStore.getSnapshot,
    quotesStore.getServerSnapshot,
  );
  const split = useMemo(
    () => splitEntries(activeList.entries),
    [activeList.entries],
  );
  const binanceSymbols = useMemo(() => split.crypto.filter((entry) => entry.source === 'binance').map((entry) => entry.symbol), [split.crypto]);
  const okxSymbols = useMemo(() => split.crypto.filter((entry) => entry.source === 'okx').map((entry) => entry.symbol), [split.crypto]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [editMode, setEditMode] = useState(false);
  /** Category filter: owned by page.tsx (see the props comment) —
   *  always one category on screen. */
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(
    null,
  );
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState('');
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragStartRef = useRef<{ startY: number; groupLen: number } | null>(
    null,
  );

  const isEmpty = split.crypto.length === 0 && split.stocks.length === 0;

  /** Display buckets: entries in list order, grouped for display. */
  const buckets = useMemo(() => {
    const out: Record<GroupId, WatchlistList['entries']> = {
      crypto: [],
      tw: [],
      us: [],
      index: [],
    };
    for (const e of activeList.entries) {
      out[groupOfEntry(e)].push(e);
    }
    return out;
  }, [activeList.entries]);

  /** Pills shown: the three fixed categories, plus 指數 only when
   *  the active list has index entries (otherwise an added ^TWII
   *  would vanish from every page). */
  const hasIndex = buckets.index.length > 0;
  const visibleCategories: GroupId[] = hasIndex
    ? ['crypto', 'tw', 'us', 'index']
    : ['crypto', 'tw', 'us'];
  /** If the current category's pill is gone (last index entry
   *  removed), fall back to 加密貨幣 so the page never renders
   *  nothing. Any other category is kept even when empty — the user
   *  explicitly chose it. */
  const effectiveCategory: GroupId = visibleCategories.includes(category)
    ? category
    : 'crypto';
  const groupItems = buckets[effectiveCategory];

  const closeSheet = () => {
    setSheet(null);
    setRenameId(null);
    setDeleteConfirmId(null);
    setCreating(false);
  };

  const commitRename = () => {
    if (renameId === null) return;
    const name = renameValue.trim();
    if (name !== '') onRenameList(renameId, name);
    setRenameId(null);
  };

  const commitCreate = () => {
    const name = createName.trim();
    if (name === '') {
      setCreating(false);
      return;
    }
    onCreateList(name);
    setCreating(false);
    closeSheet();
  };

  // ---- Edit-mode drag (Pointer Events, same technique as the
  // capsule swipe). The dragged row follows the finger (translateY);
  // rows between the start and target slots shift by one row height.
  // Reorder commits on release; a tap without movement is a no-op.
  const startDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    group: WatchlistGroup,
    from: number,
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const rowEl = e.currentTarget.closest<HTMLElement>(
      '[data-testid^="watchlist-row-"]',
    );
    const rowH = rowEl?.getBoundingClientRect().height ?? 52;
    dragStartRef.current = {
      startY: e.clientY,
      groupLen: buckets[group].length,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // setPointerCapture can throw for a released pointer; the
      // move/up handlers still run on the handle while pressed.
    }
    setDrag({ group, from, target: from, dy: 0, rowH });
  };

  const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (start === null) return;
    const dy = e.clientY - start.startY;
    setDrag((prev) => {
      if (prev === null) return prev;
      const target = Math.max(
        0,
        Math.min(
          start.groupLen - 1,
          prev.from + Math.round(dy / prev.rowH),
        ),
      );
      return { ...prev, dy, target };
    });
  };

  const endDrag = () => {
    dragStartRef.current = null;
    setDrag((prev) => {
      if (prev !== null && prev.target !== prev.from) {
        onReorder(activeList.id, prev.group, prev.from, prev.target);
      }
      return null;
    });
  };

  const dragHandle = (group: WatchlistGroup, from: number, key: string) => (
    <div
      role="button"
      aria-label={`拖曳排序 ${key}`}
      data-testid={`watchlist-drag-${key}`}
      style={{ touchAction: 'none' }}
      onPointerDown={(e) => startDrag(e, group, from)}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className="flex w-5 shrink-0 cursor-grab touch-none select-none items-center justify-center text-base leading-none text-tv-accent active:cursor-grabbing"
    >
      ⋮⋮
    </div>
  );

  const rowStyleFor = (
    group: WatchlistGroup,
    index: number,
  ): React.CSSProperties | undefined => {
    if (drag === null || drag.group !== group) return undefined;
    if (index === drag.from) {
      return {
        transform: `translateY(${drag.dy}px)`,
        position: 'relative',
        zIndex: 20,
        backgroundColor: 'var(--color-tv-hover)',
        boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
      };
    }
    let shift = 0;
    if (drag.from < drag.target && index > drag.from && index <= drag.target) {
      shift = -drag.rowH;
    } else if (
      drag.from > drag.target &&
      index >= drag.target &&
      index < drag.from
    ) {
      shift = drag.rowH;
    }
    if (shift === 0) return undefined;
    return {
      transform: `translateY(${shift}px)`,
      transition: 'transform 120ms ease',
    };
  };

  /** Rows for one category, without a group header — the pill row
   *  already names the category, so the header (label + count +
   *  collapse) is redundant on this page. The desktop panel works
   *  the same way since 2026-12-05. */
  const renderGroupRows = (group: GroupId) => {
    const items = buckets[group];
    return (
      <div key={group}>
        {items.map((entry, i) => {
            const key = `${entry.source}:${entry.symbol}`;
            const rowStyle = editMode
              ? rowStyleFor(group, i)
              : undefined;
            const leading = editMode
              ? dragHandle(group, i, key)
              : undefined;
            const noop = () => {};
            if (entry.source === 'binance' || entry.source === 'okx') {
              return (
                <WatchlistCryptoRow
                  key={key}
                  symbol={entry.symbol}
                  source={entry.source}
                  active={
                    entry.symbol === activeSymbol &&
                    (activeSource === undefined ||
                      activeSource === entry.source)
                  }
                  tick={
                    entry.source === 'okx'
                      ? okxPrices[entry.symbol]
                      : prices[entry.symbol]
                  }
                  symbolList={symbolList}
                  onSelect={editMode ? noop : onSelectSymbol}
                  onRemove={(s, src) =>
                    onRemoveCrypto(activeList.id, s, src)
                  }
                  leading={leading}
                  removeAlwaysVisible={editMode}
                  rowStyle={rowStyle}
                />
              );
            }
            return (
              <WatchlistStockRow
                key={key}
                ticker={entry.symbol}
                active={isStockRowActive(
                  entry.symbol,
                  activeSource,
                  activeSymbol,
                )}
                quote={stockQuotes[entry.symbol]}
                onSelect={editMode ? noop : onSelectStock}
                onRemove={(t) => onRemoveStock(activeList.id, t)}
                leading={leading}
                removeAlwaysVisible={editMode}
                rowStyle={rowStyle}
              />
            );
          })}
      </div>
    );
  };

  return (
    <div
      data-testid="mobile-watchlist-page"
      className={`flex h-full min-h-0 min-w-0 flex-1 flex-col bg-tv-app text-tv-text md:hidden ${
        leaving
          ? 'pointer-events-none animate-[tab-out_200ms_ease-in_forwards]'
          : 'animate-[tab-in_200ms_ease-out]'
      }`}
    >
      {/* Top bar: ⋯ menu (circular, TV) + search (circular, opens the
          add dialog). No centre chip — the pill row below carries the
          active list name. No × close — the bottom nav is the way out. */}
      <div className="flex shrink-0 items-center gap-2 border-b border-tv-border px-2 py-2">
        <button
          type="button"
          aria-label="觀察清單選單"
          data-testid="mobile-watchlist-menu-btn"
          onClick={() => setSheet('menu')}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-lg leading-none text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
        >
          ⋯
        </button>
        <span className="min-w-0 flex-1" aria-hidden />
        {editMode ? (
          <button
            type="button"
            data-testid="mobile-watchlist-edit-done"
            onClick={() => setEditMode(false)}
            className="shrink-0 rounded bg-tv-accent px-3 py-1.5 text-xs font-medium text-tv-text-strong hover:bg-tv-accent-hover"
          >
            完成
          </button>
        ) : (
          <button
            type="button"
            aria-label="搜尋新增商品"
            data-testid="mobile-watchlist-search"
            onClick={() => setDialogOpen(true)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <circle cx="9" cy="9" r="6" />
              <path d="M13.5 13.5 18 18" />
            </svg>
          </button>
        )}
      </div>
      {/* Category pill row (2026-12-05, Ryan: 預設 pill → 加密貨幣 /
          台股 / 美股）: tap a pill to show only that category of the
          ACTIVE list — a filter, not separate lists. Active = white
          pill. 指數 appears only when the active list has index
          entries. List switching moved to the ⋯ sheet
          (所有觀察清單). The default list itself stays named 預設
          in the store; only the pill row changed. */}
      <div
        data-testid="mobile-watchlist-category-pills"
        className="flex shrink-0 gap-2 overflow-x-auto px-3 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {visibleCategories.map((group) => {
          const isActive = group === effectiveCategory;
          return (
            <button
              key={group}
              type="button"
              data-testid={`mobile-watchlist-cat-${group}`}
              aria-current={isActive ? 'true' : undefined}
              onClick={() => onCategoryChange(group)}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium ${
                isActive
                  ? 'bg-tv-inverted text-tv-on-inverted'
                  : 'bg-tv-panel text-tv-text-2 hover:text-tv-text-strong'
              }`}
            >
              {GROUP_LABELS[group]}
            </button>
          );
        })}
      </div>
      <WatchlistColumnHeader />
      <div className="min-h-0 flex-1 overflow-y-auto pb-16">
        {groupItems.length === 0 && (
          <p className="p-3 text-xs leading-relaxed text-tv-muted">
            {isEmpty
              ? '自選清單是空的。'
              : `${GROUP_LABELS[effectiveCategory]}還沒有商品。`}
            點下方「＋ 增加商品」新增商品。
          </p>
        )}
        {renderGroupRows(effectiveCategory)}
        {/* List-end add row (TV home page): opens the SAME dialog
            as 🔍; adds to the active list, stays on this page.
            Inside the scroll container so it sits at the list end. */}
        <button
          type="button"
          data-testid="mobile-watchlist-add-symbol"
          onClick={() => setDialogOpen(true)}
          className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-tv-border px-3 py-3 text-sm text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
        >
          <span aria-hidden>＋</span>增加商品
        </button>
        {/* Source footer: inside the scroll container (2026-12-05,
            the mini bar floats over the content's bottom edge) so it
            scrolls with the list and stays above the capsule when
            scrolled to the bottom, instead of being pinned under it. */}
        <p className="mt-2 border-t border-tv-border px-3 py-2 text-[11px] leading-relaxed text-tv-dim">
          資料來源：Binance（現貨）· Yahoo Finance（台股／美股／指數）
        </p>
      </div>

      {/* ⋯ menu sheet */}
      {sheet === 'menu' && (
        <div
          data-testid="mobile-watchlist-menu"
          className="fixed inset-0 z-50 md:hidden"
        >
          <div
            className="absolute inset-0 bg-black/60"
            onClick={closeSheet}
          />
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-tv-border bg-tv-workspace p-2 shadow-2xl">
            <button
              type="button"
              data-testid="mobile-watchlist-edit"
              onClick={() => {
                setEditMode(true);
                closeSheet();
              }}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
            >
              <span aria-hidden>✎</span>編輯
            </button>
            <button
              type="button"
              data-testid="mobile-watchlist-lists-btn"
              onClick={() => {
                setSheet('lists');
                setRenameId(null);
                setDeleteConfirmId(null);
                setCreating(false);
              }}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
            >
              <span aria-hidden>☰</span>所有觀察清單
            </button>
            <button
              type="button"
              data-testid="mobile-watchlist-create"
              onClick={() => {
                setSheet('lists');
                setCreateName(nextListName({ version: 1, lists, activeId: activeList.id }));
                setCreating(true);
              }}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
            >
              <span aria-hidden>＋</span>建立新清單
            </button>
          </div>
        </div>
      )}

      {/* List switcher sheet */}
      {sheet === 'lists' && (
        <div
          data-testid="mobile-watchlist-lists"
          className="fixed inset-0 z-50 md:hidden"
        >
          <div
            className="absolute inset-0 bg-black/60"
            onClick={closeSheet}
          />
          <div className="absolute inset-x-0 bottom-0 max-h-[70dvh] overflow-y-auto rounded-t-2xl border-t border-tv-border bg-tv-workspace p-2 shadow-2xl">
            <p className="px-3 pb-1 pt-2 text-xs font-semibold text-tv-text-2">
              所有觀察清單
            </p>
            {lists.map((list, idx) => {
              const isDefault = idx === 0;
              const isActive = list.id === activeList.id;
              const confirmingDelete = deleteConfirmId === list.id;
              return (
                <div
                  key={list.id}
                  data-testid={`mobile-watchlist-list-${list.id}`}
                  className={`flex items-center gap-2 rounded-xl px-3 py-2.5 ${
                    isActive ? 'bg-tv-active' : 'hover:bg-tv-hover'
                  }`}
                >
                  {renameId === list.id ? (
                    <input
                      autoFocus
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename();
                        if (e.key === 'Escape') setRenameId(null);
                      }}
                      onBlur={commitRename}
                      onClick={(e) => e.stopPropagation()}
                      aria-label="重新命名清單"
                      className="min-w-0 flex-1 rounded bg-tv-panel px-2 py-1.5 text-base text-tv-text outline-none focus:ring-1 focus:ring-tv-accent"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        onActivateList(list.id);
                        closeSheet();
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="block truncate text-sm font-medium text-tv-text-strong">
                        {list.name}
                        {isActive ? ' ✓' : ''}
                      </span>
                      <span className="block text-[11px] text-tv-muted">
                        {list.entries.length} 個商品
                      </span>
                    </button>
                  )}
                  {confirmingDelete ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteList(list.id);
                          setDeleteConfirmId(null);
                        }}
                        className="shrink-0 rounded bg-tv-down px-2 py-1.5 text-xs font-medium text-white"
                      >
                        確認刪除？
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirmId(null)}
                        className="shrink-0 rounded bg-tv-panel px-2 py-1.5 text-xs text-tv-text-2"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        aria-label={`重新命名 ${list.name}`}
                        onClick={() => {
                          setRenameId(list.id);
                          setRenameValue(list.name);
                          setDeleteConfirmId(null);
                        }}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
                      >
                        ✎
                      </button>
                      {!isDefault && (
                        <button
                          type="button"
                          aria-label={`刪除 ${list.name}`}
                          onClick={() => setDeleteConfirmId(list.id)}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-tv-text-2 hover:bg-tv-hover hover:text-tv-down"
                        >
                          🗑
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            {creating ? (
              <div className="flex items-center gap-2 rounded-xl px-3 py-2.5">
                <input
                  autoFocus
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitCreate();
                    if (e.key === 'Escape') setCreating(false);
                  }}
                  onBlur={commitCreate}
                  aria-label="新清單名稱"
                  placeholder="清單名稱"
                  className="min-w-0 flex-1 rounded bg-tv-panel px-2 py-1.5 text-base text-tv-text outline-none placeholder:text-tv-dim focus:ring-1 focus:ring-tv-accent"
                />
                <button
                  type="button"
                  onClick={commitCreate}
                  className="shrink-0 rounded bg-tv-accent px-3 py-1.5 text-xs font-medium text-tv-text-strong"
                >
                  建立
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="mobile-watchlist-create-row"
                onClick={() => {
                  setCreateName(nextListName({ version: 1, lists, activeId: activeList.id }));
                  setCreating(true);
                }}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-tv-text-strong hover:bg-tv-hover"
              >
                <span aria-hidden>＋</span>建立新清單
              </button>
            )}
          </div>
        </div>
      )}

      <AddSymbolDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        symbolList={symbolList ?? null}
        cryptoSymbols={binanceSymbols}
        okxSymbols={okxSymbols}
        stockSymbols={split.stocks}
        onAddCrypto={(s) => {
          onAddCrypto(activeList.id, s, 'binance');
          // Show the added symbol: switch the filter to its category
          // so it isn't filtered out of the current page.
          onCategoryChange(groupOfEntry({ source: 'binance', symbol: s }));
          onPickSymbol(s, 'binance');
        }}
        onRemoveCrypto={(s) => onRemoveCrypto(activeList.id, s, 'binance')}
        onAddOkx={(s) => {
          onAddCrypto(activeList.id, s, 'okx');
          onCategoryChange(groupOfEntry({ source: 'okx', symbol: s }));
          onPickSymbol(s, 'okx');
        }}
        onRemoveOkx={(s) => onRemoveCrypto(activeList.id, s, 'okx')}
        onAddStock={(t) => {
          onAddStock(activeList.id, t);
          onCategoryChange(groupOfEntry({ source: 'yahoo', symbol: t }));
        }}
        onRemoveStock={(t) => onRemoveStock(activeList.id, t)}
        onSelectStock={onPickStock}
      />
    </div>
  );
}
