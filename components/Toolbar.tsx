'use client';

/**
 * Toolbar.tsx — top bar (TradingView-style, h-10).
 *
 * Left: symbol button (opens a symbol search dropdown, same ranking as
 * the watchlist search), timeframe buttons as plain text (active =
 * text #2962ff, no pill container), chart-type dropdown (K線／線形圖),
 * checkmarks, undo / redo (TradingView puts them in the top bar).
 * Right: connection status dot, and a mobile-only "自選" button that
 * opens the watchlist drawer.
 *
 * The bar scrolls horizontally on narrow screens instead of wrapping.
 * The three dropdown menus are fixed-positioned and anchored to their
 * buttons: the header's overflow-x-auto would clip absolutely positioned
 * menus that extend below the 40px bar (they opened in state but painted
 * zero pixels, so chart-type / indicators looked unclickable).
 * Magnet and clear live in the left vertical DrawingBar.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import AccountMenu from '@/components/AccountMenu';
import { INTERVALS, INTERVAL_LABELS, type Interval } from '@/lib/types';
import {
  CHART_TYPES,
  INDICATOR_OPTIONS,
  type ChartType,
} from '@/lib/chart-config';
import { searchSymbols, type SymbolInfo } from '@/lib/symbols';
import type { BinanceSocketStatus } from '@/lib/ws/binance';
import { MoonIcon, SunIcon } from '@/components/ThemeIcons';
import type { ResolvedTheme } from '@/lib/theme';

export interface ToolbarProps {
  symbol: string;
  interval: Interval;
  onIntervalChange: (interval: Interval) => void;
  indicators: string[];
  onToggleIndicator: (name: string) => void;
  connectionStatus: BinanceSocketStatus;
  /** Mobile only: open the watchlist drawer. */
  onOpenWatchlist: () => void;
  /** Binance spot symbols, or null while still loading. */
  symbolList?: SymbolInfo[] | null;
  /** Switch chart symbol (from the symbol search dropdown). */
  onSelectSymbol: (symbol: string) => void;
  chartType: ChartType;
  onChartTypeChange: (type: ChartType) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** K-line replay entry (2026-12-05 replay-music-player): TV puts
   *  `◀◀ 重播` in the top bar, after 快訊 and before undo/redo;
   *  our bar has no 快訊， so the button sits right before
   *  undo/redo. Toggle: idle → enter picking; picking → cancel;
   *  active → exit replay. */
  onReplayToggle: () => void;
  /** Replay mode, for the button's active (blue) state. */
  replayMode: 'idle' | 'picking' | 'active';
  /** Resolved theme (dark | light): the toggle shows the sun while
   *  dark (tap → light) and the moon while light (tap → dark).
   *  Ryan 2026-12-10: the button sits next to 登出. */
  theme: ResolvedTheme;
  /** Quick toggle dark ↔ light. It does NOT touch the 'system'
   *  preference — returning to 跟隨系統 lives in the appearance
   *  dialog (版面 tab). */
  onToggleTheme: () => void;
  /** Log out: clear the session cookie and return to /login. */
  onLogout: () => void;
  /**
   * Slot for the chart's settings-gear + object-list buttons,
   * portaled in by Chart so they keep Chart-local state
   * (object-list count / open). Rendered immediately left of 登出;
   * the theme toggle goes between this slot and 登出. Moved from
   * the chart's top-right corner 2026-12-11 (Ryan). */
  chartActionsSlotRef?: RefObject<HTMLDivElement | null>;
}

/** Shared with the ChartLegend so both show the same dot + label. */
export const STATUS_META: Record<BinanceSocketStatus, { dot: string; text: string }> = {
  connecting: { dot: 'bg-yellow-400', text: '連線中' },
  live: { dot: 'bg-tv-up', text: '即時' },
  reconnecting: { dot: 'bg-yellow-400', text: '重連中' },
  closed: { dot: 'bg-[#5d606b]', text: '未連線' },
};

const MAX_SUGGESTIONS = 8;

/** Chart-type icons (TV-style: the top-bar button shows the current
 *  type's icon, the dropdown shows icon + label per row). K線 = three
 *  outlined candles; 線形圖 = a line over a faint area fill. Only the
 *  two existing types — no ohlc / Heikin Ashi (see chart-config.ts). */
function ChartTypeIcon({ type }: { type: ChartType }) {
  if (type === 'area') {
    return (
      <svg
        width={16}
        height={16}
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path
          d="M2.5 14.5 7 9.5l3.5 3 4-6 3 3V17.5H2.5Z"
          fill="currentColor"
          stroke="none"
          opacity={0.15}
        />
        <path d="M2.5 14.5 7 9.5l3.5 3 4-6 3 3" />
      </svg>
    );
  }
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 2.5v2M5 12.5v5" />
      <rect x="3" y="4.5" width="4" height="8" rx="0.5" />
      <path d="M10 2.5v2M10 13.5v4" />
      <rect x="8" y="4.5" width="4" height="9" rx="0.5" />
      <path d="M15 5.5v2M15 14.5v2" />
      <rect x="13" y="7.5" width="4" height="7" rx="0.5" />
    </svg>
  );
}

function UndoIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 5L3 10l5 5" />
      <path d="M3 10h10a4 4 0 0 1 0 8h-3" />
    </svg>
  );
}

function RedoIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 5l5 5-5 5" />
      <path d="M17 10H7a4 4 0 0 0 0 8h3" />
    </svg>
  );
}

/** Rewind-to-start (`◀◀`), TV's replay entry icon: two outlined
 *  left-pointing triangles, no bar (TV frame-001; the old icon was
 *  `|◀`, a bar + one filled triangle). */
function RewindIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.5 4.5v11L3.5 10Z" />
      <path d="M17.5 4.5v11L11.5 10Z" />
    </svg>
  );
}

export default function Toolbar({
  symbol,
  interval,
  onIntervalChange,
  indicators,
  onToggleIndicator,
  connectionStatus,
  onOpenWatchlist,
  symbolList = null,
  onSelectSymbol,
  chartType,
  onChartTypeChange,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  onReplayToggle,
  replayMode,
  theme,
  onToggleTheme,
  onLogout,
  chartActionsSlotRef,
}: ToolbarProps) {
  const status = STATUS_META[connectionStatus];
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [chartTypeOpen, setChartTypeOpen] = useState(false);
  const [symbolOpen, setSymbolOpen] = useState(false);
  // Fixed menu anchor: viewport position of the button that opened the
  // menu (clamped so the menu stays inside the viewport). Set together
  // with the open flag, cleared together with it.
  const symbolBtnRef = useRef<HTMLButtonElement | null>(null);
  const chartTypeBtnRef = useRef<HTMLButtonElement | null>(null);
  const indicatorsBtnRef = useRef<HTMLButtonElement | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{ left: number; top: number } | null>(null);
  const closeAllMenus = useCallback(() => {
    setSymbolOpen(false);
    setChartTypeOpen(false);
    setIndicatorsOpen(false);
    setMenuAnchor(null);
  }, []);
  const openMenuAt = (btn: HTMLButtonElement | null, width: number) => {
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setMenuAnchor({ left, top: r.bottom + 4 });
  };
  useEffect(() => {
    if (!symbolOpen && !chartTypeOpen && !indicatorsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAllMenus();
    };
    const onResize = () => closeAllMenus();
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [symbolOpen, chartTypeOpen, indicatorsOpen, closeAllMenus]);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const listReady = symbolList !== null && symbolList.length > 0;
  const results = useMemo(() => {
    if (!listReady || !query.trim()) return [];
    return searchSymbols(symbolList, query, MAX_SUGGESTIONS);
  }, [listReady, symbolList, query]);

  const pickSymbol = (next: string) => {
    setSymbolOpen(false);
    setMenuAnchor(null);
    setQuery('');
    setHighlight(0);
    onSelectSymbol(next);
  };

  const onSymbolKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && results.length > 0) {
      e.preventDefault();
      setHighlight((h) => (h + 1) % results.length);
    } else if (e.key === 'ArrowUp' && results.length > 0) {
      e.preventDefault();
      setHighlight((h) => (h - 1 + results.length) % results.length);
    } else if (e.key === 'Enter') {
      if (results.length > 0 && highlight < results.length) {
        e.preventDefault();
        pickSymbol(results[highlight].symbol);
      }
    } else if (e.key === 'Escape') {
      closeAllMenus();
    }
  };

  const chartTypeLabel =
    CHART_TYPES.find((t) => t.id === chartType)?.label ?? 'K線';

  return (
    <header onScroll={closeAllMenus} className="flex h-10 shrink-0 items-center gap-3 overflow-x-auto whitespace-nowrap border-b border-tv-border bg-tv-workspace px-3">
      {/* Account avatar, far left (TV-style, 2026-12-11): opens the
          account menu (Google account / 首頁 / 語言 / 登出). */}
      <AccountMenu onLogout={onLogout} />

      <button
        onClick={onOpenWatchlist}
        className="shrink-0 rounded px-2 py-1 text-xs text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong md:hidden"
      >
        ☰ 自選
      </button>

      <div className="relative shrink-0">
        <button
          ref={symbolBtnRef}
          onClick={() => {
            if (symbolOpen) {
              closeAllMenus();
            } else {
              setChartTypeOpen(false);
              setIndicatorsOpen(false);
              openMenuAt(symbolBtnRef.current, 256);
              setSymbolOpen(true);
            }
            setQuery('');
            setHighlight(0);
            if (!symbolOpen) {
              setTimeout(() => inputRef.current?.focus(), 0);
            }
          }}
          className="text-sm font-semibold tracking-wide text-tv-text-strong hover:text-tv-accent"
          title="切換商品"
        >
          {symbol} ▾
        </button>
        {symbolOpen && menuAnchor && (
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={closeAllMenus}
            />
            <div className="fixed z-50 w-64 rounded-md border border-tv-border bg-tv-panel/80 py-1 shadow-tv-menu backdrop-blur-xl" style={{ left: menuAnchor.left, top: menuAnchor.top }}>
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setHighlight(0);
                }}
                onKeyDown={onSymbolKeyDown}
                placeholder="搜尋標的，如 BTC 或 SOLUSDT"
                autoComplete="off"
                className="mx-2 mb-1 w-[calc(100%-16px)] rounded bg-tv-workspace px-2 py-1.5 text-xs text-tv-text outline-none placeholder:text-tv-dim focus:ring-1 focus:ring-tv-accent"
              />
              {symbolList === null && (
                <p className="px-3 py-2 text-xs text-tv-muted">載入標的中…</p>
              )}
              {listReady && query.trim() !== '' && results.length === 0 && (
                <p className="px-3 py-2 text-xs text-tv-muted">
                  找不到相關標的
                </p>
              )}
              {results.map((info, i) => (
                <div
                  key={info.symbol}
                  role="option"
                  aria-selected={i === highlight}
                  onMouseDown={(e) => {
                    // Fires before the input blur closes the dropdown.
                    e.preventDefault();
                    pickSymbol(info.symbol);
                  }}
                  onMouseEnter={() => setHighlight(i)}
                  className={`flex cursor-pointer items-center justify-between px-3 py-2 text-xs ${
                    i === highlight
                      ? 'bg-tv-elevated text-tv-text-strong'
                      : 'text-tv-text-2'
                  }`}
                >
                  <span className="font-medium">{info.symbol}</span>
                  <span className="text-tv-muted">
                    {info.baseAsset} / {info.quoteAsset}
                  </span>
                </div>
              ))}
              {query.trim() === '' && (
                <p className="px-3 py-2 text-[11px] text-tv-dim">
                  輸入代號或幣名搜尋 Binance 標的
                </p>
              )}
            </div>
          </>
        )}
      </div>

      <span className="h-5 w-px shrink-0 bg-tv-border" aria-hidden="true" />

      <div className="flex shrink-0 items-center gap-0.5">
        {INTERVALS.map((tf) => (
          <button
            key={tf}
            onClick={() => onIntervalChange(tf)}
            className={`rounded px-2 py-1 text-xs ${
              tf === interval
                ? 'bg-tv-accent-soft font-medium text-tv-accent'
                : 'text-tv-text-2 hover:text-tv-text-strong'
            }`}
          >
            {INTERVAL_LABELS[tf]}
          </button>
        ))}
      </div>

      <span className="h-5 w-px shrink-0 bg-tv-border" aria-hidden="true" />

      <div className="relative shrink-0">
        <button
          ref={chartTypeBtnRef}
          onClick={() => {
            if (chartTypeOpen) {
              closeAllMenus();
            } else {
              setSymbolOpen(false);
              setIndicatorsOpen(false);
              openMenuAt(chartTypeBtnRef.current, 112);
              setChartTypeOpen(true);
            }
          }}
          className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-tv-text-2 hover:text-tv-text-strong"
          aria-label={`圖表類型：${chartTypeLabel}`}
          data-testid="toolbar-chart-type"
        >
          <ChartTypeIcon type={chartType} />
          {chartTypeLabel} ▾
        </button>
        {chartTypeOpen && menuAnchor && (
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={closeAllMenus}
            />
            <div className="fixed z-50 w-36 rounded-md border border-tv-border bg-tv-panel/80 py-1 shadow-tv-menu backdrop-blur-xl" style={{ left: menuAnchor.left, top: menuAnchor.top }}>
              {CHART_TYPES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => {
                    onChartTypeChange(t.id);
                    closeAllMenus();
                  }}
                  className="flex h-8 w-full items-center gap-2 px-3 text-left text-xs text-tv-text hover:bg-tv-elevated"
                >
                  <span className="w-3 shrink-0 text-tv-accent">
                    {t.id === chartType ? '✓' : ''}
                  </span>
                  <ChartTypeIcon type={t.id} />
                  {t.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="relative shrink-0">
        <button
          ref={indicatorsBtnRef}
          onClick={() => {
            if (indicatorsOpen) {
              closeAllMenus();
            } else {
              setSymbolOpen(false);
              setChartTypeOpen(false);
              openMenuAt(indicatorsBtnRef.current, 144);
              setIndicatorsOpen(true);
            }
          }}
          className="rounded px-2 py-1 text-xs text-tv-text-2 hover:text-tv-text-strong"
        >
          ƒx 指標
        </button>
        {indicatorsOpen && menuAnchor && (
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={closeAllMenus}
            />
            <div className="fixed z-50 w-36 rounded-md border border-tv-border bg-tv-panel/80 py-1 shadow-tv-menu backdrop-blur-xl" style={{ left: menuAnchor.left, top: menuAnchor.top }}>
              {INDICATOR_OPTIONS.map((ind) => {
                const on = indicators.includes(ind.id);
                return (
                  <button
                    key={ind.id}
                    onClick={() => onToggleIndicator(ind.id)}
                    className="flex h-8 w-full items-center gap-2 px-3 text-left text-xs text-tv-text hover:bg-tv-elevated"
                  >
                    <span className="w-3 shrink-0 text-tv-accent">
                      {on ? '✓' : ''}
                    </span>
                    {ind.label}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      <span className="h-5 w-px shrink-0 bg-tv-border" aria-hidden="true" />

      {/* K-line replay entry (2026-12-05 replay-music-player): TV
          puts it right before undo/redo. Blue while picking or
          playing; a toggle (enter / cancel / exit). */}
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          onClick={onReplayToggle}
          title={
            replayMode === 'idle'
              ? '重播'
              : replayMode === 'picking'
                ? '取消重播選取'
                : '退出重播'
          }
          aria-label="重播"
          data-testid="toolbar-replay"
          className={`flex h-7 shrink-0 items-center gap-1 rounded px-2 py-1 text-xs ${
            replayMode === 'idle'
              ? 'text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong'
              : 'bg-tv-accent-soft font-medium text-tv-accent hover:bg-tv-hover'
          }`}
        >
          <RewindIcon />
          重播
        </button>
      </div>

      <span className="h-5 w-px shrink-0 bg-tv-border" aria-hidden="true" />

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          onClick={onUndo}
          disabled={!canUndo}
          title="復原 (Ctrl+Z)"
          className="flex h-7 w-7 items-center justify-center rounded text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-tv-text-2"
        >
          <UndoIcon />
        </button>
        <button
          onClick={onRedo}
          disabled={!canRedo}
          title="重做 (Ctrl+Shift+Z)"
          className="flex h-7 w-7 items-center justify-center rounded text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-tv-text-2"
        >
          <RedoIcon />
        </button>
      </div>

      <span className="h-5 w-px shrink-0 bg-tv-border" aria-hidden="true" />

      <div
        className="ml-auto flex shrink-0 items-center gap-1.5"
        title={status.text}
      >
        {/* Chart actions slot (Chart portals its settings-gear +
            object-list buttons here). Theme toggle: insert
            immediately left of 登出, i.e. between this slot and
            登出 — final order [gear][object list][theme][登出]. */}
        <div
          ref={chartActionsSlotRef}
          data-testid="toolbar-chart-actions"
          className="flex shrink-0 items-center gap-1.5"
        />
        <button
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切換為淺色主題' : '切換為深色主題'}
          aria-label={theme === 'dark' ? '切換為淺色主題' : '切換為深色主題'}
          data-testid="toolbar-theme-toggle"
          className="flex h-7 w-7 items-center justify-center rounded text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
        >
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>
        <button
          onClick={onLogout}
          title="登出"
          aria-label="登出"
          data-testid="toolbar-logout"
          className="rounded px-2 py-1 text-xs text-tv-text-2 hover:bg-tv-hover hover:text-tv-text-strong"
        >
          登出
        </button>
        <span className={`h-2 w-2 rounded-full ${status.dot}`} />
      </div>
    </header>
  );
}
