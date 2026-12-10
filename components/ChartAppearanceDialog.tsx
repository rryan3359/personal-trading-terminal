'use client';

/**
 * ChartAppearanceDialog.tsx — TradingView-style chart appearance
 * settings (K 棒顏色、背景、字體大小與顏色).
 *
 * Same shell as OverlaySettingsDialog (desktop centred dialog, mobile
 * bottom sheet 85vh): fixed backdrop, Escape closes, Delete /
 * Backspace / Ctrl+Z never reach the chart's global shortcuts.
 *
 * Unlike the overlay dialog this one applies LIVE: every change calls
 * onChange immediately, so the chart updates while the dialog is
 * open (TV behaviour). Closing keeps the changes; 重設為預設值
 * restores DEFAULT_APPEARANCE at once. No light-theme preset — the
 * rest of the page UI is dark, a light chart would clash.
 *
 * Layout (item 6, TV parity): left nav tabs on desktop, a horizontal
 * tab row on mobile — 商品 (symbol) / 比例和線條 (scale & lines) /
 * 版面 (layout + watermark). No 交易 / 事件 / 快訊 tabs (the
 * terminal has no trading feature) and no 範本 dropdown / 取消-確認
 * (live apply is kept, per Ryan 2026-12-08). The 狀態列 tab was
 * removed 2026-12-09 per Ryan （先刪掉）: it had no controls, only
 * an explanatory note, and Ryan decided not to add legend options.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import ColorPicker from '@/components/ColorPicker';
import { ChartTypeIcon } from '@/components/Toolbar';
import {
  CHART_TYPES,
  type ChartType,
} from '@/lib/chart-config';
import {
  APPEARANCE_FONT_SIZES,
  DEFAULT_APPEARANCE,
  PRICE_LINE_COLOR_MODES,
  Y_AXIS_TYPES,
  type AppearanceSettings,
} from '@/lib/chart-appearance';

export interface ChartAppearanceDialogProps {
  /** Appearance at open (the dialog edits a draft of this). */
  initial: AppearanceSettings;
  /** Called on every change (live apply). The parent persists it. */
  onChange: (next: AppearanceSettings) => void;
  onClose: () => void;
  /** Current chart type (top bar state). When given with
   *  onChartTypeChange the 商品 tab shows the chart-type selector;
   *  both are optional so the dialog also works standalone. */
  chartType?: ChartType;
  /** Called when the 商品 tab's chart-type selector changes. The
   *  parent owns the state, so the top bar follows at once and the
   *  choice is persisted by the parent's existing save. */
  onChartTypeChange?: (type: ChartType) => void;
}

const FIELD_LABEL = 'mb-1 block text-xs text-[#b2b5be]';
const SELECT =
  'w-full rounded border border-[#2a2e39] bg-[#000000] px-2 py-1.5 text-base text-[#d1d4dc] outline-none focus:border-[#2962ff] cursor-pointer';
const TEXT_INPUT =
  'w-full rounded border border-[#2a2e39] bg-[#000000] px-2 py-1.5 text-base text-[#d1d4dc] outline-none focus:border-[#2962ff] placeholder:text-[#787b86]';
const CHECK_ROW = 'flex cursor-pointer items-center gap-2 text-sm';

type TabId = 'symbol' | 'scale' | 'layout';

const TABS: { id: TabId; label: string }[] = [
  { id: 'symbol', label: '商品' },
  { id: 'scale', label: '比例和線條' },
  { id: 'layout', label: '版面' },
];

/** Close an open colour picker when the pointer lands outside its
 *  row (TV: tapping empty space cancels the picker — no colour is
 *  applied). Capture-phase pointerdown, so the close lands before
 *  the click that follows it: tapping another row's swatch closes
 *  this picker on pointerdown, then that swatch's click opens its
 *  own; tapping the same swatch is inside the row, so its toggle
 *  still works. Pointer events cover mouse and touch.
 *  onDismissed (optional) runs after the picker closes — the dialog
 *  uses it to swallow the click that follows the dismiss: on mobile
 *  the bottom sheet shrinks when the inline picker unmounts, so the
 *  tap's click can land on the backdrop and would close the dialog. */
function useDismissOnOutsideClick(
  open: boolean,
  rootRef: React.RefObject<HTMLDivElement | null>,
  onClose: () => void,
  onDismissed?: () => void,
) {
  const onCloseRef = useRef(onClose);
  // Keep the latest close callback without reading a ref during
  // render (react-hooks/refs): update it in an effect.
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const onDismissedRef = useRef(onDismissed);
  useEffect(() => {
    onDismissedRef.current = onDismissed;
  });
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (rootRef.current && rootRef.current.contains(target)) return;
      // Interactive controls keep working: dismissing on pointerdown
      // would unmount the inline picker and shift the layout, so
      // the click that follows would miss its target (e.g. another
      // row's swatch would not open its picker). Only a pointerdown
      // on inert empty space dismisses; tapping another swatch
      // switches pickers via its own click, and tapping a checkbox
      // toggles it while the picker stays open.
      if (
        target.closest(
          'button, input, select, textarea, a, label, [role="button"]',
        )
      )
        return;
      onCloseRef.current();
      onDismissedRef.current?.();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () =>
      window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, rootRef]);
}

/** One colour row: label + swatch button; tapping the swatch opens
 *  the palette inline (same as the overlay dialog's style tab — the
 *  dialog content scrolls, so no popover clipping to manage).
 *  Tapping empty space outside the row closes the palette. */
function ColorRow({
  label,
  testId,
  value,
  open,
  onToggle,
  onChange,
  onDismissed,
}: {
  label: string;
  testId: string;
  value: string;
  open: boolean;
  onToggle: () => void;
  onChange: (hex: string) => void;
  onDismissed?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  // onToggle toggles; the effect only runs while open, so it closes.
  useDismissOnOutsideClick(open, rootRef, onToggle, onDismissed);
  return (
    <div ref={rootRef}>
      <div className="flex items-center justify-between">
        <span className="text-sm text-[#d1d4dc]">{label}</span>
        <button
          type="button"
          data-testid={testId}
          onClick={onToggle}
          aria-label={`${label}：${value}`}
          aria-expanded={open}
          className={`flex items-center gap-2 rounded border px-2 py-1 ${
            open
              ? 'border-[#2962ff] bg-[#2962ff]/20'
              : 'border-[#2a2e39] hover:bg-white/5'
          }`}
        >
          <span
            className="block h-5 w-5 rounded-[3px] border border-white/20"
            style={{ backgroundColor: value }}
          />
          <span className="font-mono text-xs uppercase">{value}</span>
        </button>
      </div>
      {open && (
        <div className="mt-2">
          <ColorPicker
            color={value}
            showOpacity={false}
            onColorChange={onChange}
          />
        </div>
      )}
    </div>
  );
}

/** One candle-part row (TV 商品 K 線：主體／邊框／燭芯): a show
 *  checkbox + label + up/down colour swatches. Unchecking hides
 *  that part on the chart (the configured colours are kept, so
 *  re-checking restores them); the swatches disable while hidden.
 *  Tapping empty space outside the row closes the palette. */
function CandlePartRow({
  label,
  showChecked,
  onShowChange,
  showTestId,
  upValue,
  downValue,
  upTestId,
  downTestId,
  openPart,
  onToggleUp,
  onToggleDown,
  onUpChange,
  onDownChange,
  onDismissed,
}: {
  label: string;
  showChecked: boolean;
  onShowChange: (checked: boolean) => void;
  showTestId: string;
  upValue: string;
  downValue: string;
  upTestId: string;
  downTestId: string;
  /** Which swatch's palette is open: 'up' | 'down' | null. */
  openPart: 'up' | 'down' | null;
  onToggleUp: () => void;
  onToggleDown: () => void;
  onUpChange: (hex: string) => void;
  onDownChange: (hex: string) => void;
  onDismissed?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useDismissOnOutsideClick(openPart !== null, rootRef, () => {
    if (openPart === 'up') onToggleUp();
    else if (openPart === 'down') onToggleDown();
  }, onDismissed);
  const swatch = (
    value: string,
    testId: string,
    partLabel: string,
    isOpen: boolean,
    onToggle: () => void,
  ) => (
    <button
      type="button"
      data-testid={testId}
      onClick={onToggle}
      disabled={!showChecked}
      aria-label={`${label}${partLabel}：${value}`}
      aria-expanded={isOpen}
      title={value}
      className={`h-9 w-9 shrink-0 rounded-md border ${
        isOpen
          ? 'border-[#2962ff] ring-2 ring-[#2962ff]/50'
          : 'border-[#2a2e39] hover:border-[#787b86]'
      } ${showChecked ? '' : 'cursor-not-allowed opacity-40'}`}
      style={{ backgroundColor: value }}
    />
  );
  return (
    <div ref={rootRef}>
      <div className="flex items-center gap-2">
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={showChecked}
            data-testid={showTestId}
            onChange={(e) => onShowChange(e.target.checked)}
            className="h-4 w-4 shrink-0 accent-[#2962ff]"
          />
          <span className="w-10 shrink-0 text-sm text-[#d1d4dc]">{label}</span>
        </label>
        {swatch(upValue, upTestId, '漲色', openPart === 'up', onToggleUp)}
        {swatch(
          downValue,
          downTestId,
          '跌色',
          openPart === 'down',
          onToggleDown,
        )}
      </div>
      {openPart !== null && (
        <div className="mt-2">
          <ColorPicker
            color={openPart === 'up' ? upValue : downValue}
            showOpacity={false}
            onColorChange={openPart === 'up' ? onUpChange : onDownChange}
          />
        </div>
      )}
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded border border-[#2a2e39] p-3">
      <div className="mb-2 text-sm font-semibold text-white">{title}</div>
      <div className="space-y-2.5">{children}</div>
    </div>
  );
}

export default function ChartAppearanceDialog({
  initial,
  onChange,
  onClose,
  chartType,
  onChartTypeChange,
}: ChartAppearanceDialogProps) {
  const [draft, setDraft] = useState<AppearanceSettings>(initial);
  const draftRef = useRef(draft);
  /** Which colour row's palette is open (one at a time). */
  const [openPicker, setOpenPicker] = useState<string | null>(null);
  /** Active TV-style settings tab. */
  const [tab, setTab] = useState<TabId>('symbol');

  /** --- Draggable dialog (title bar handle, desktop + touch) --- */
  const panelRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  /** Drag offset from the centred default; the dialog remounts on
   *  every open (page.tsx renders it conditionally), so this resets
   *  to {0,0} on reopen — the last drag position is never kept. */
  const offsetRef = useRef({ x: 0, y: 0 });
  const [offset, setOffsetState] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  /** A drag that ends on the backdrop would otherwise fire its
   *  click-to-close (click targets the common ancestor of
   *  pointerdown/up); suppress that one click. */
  const suppressBackdropClickRef = useRef(false);
  const suppressClearTimeoutRef = useRef<number | null>(null);
  /** Swallow the single backdrop click that may follow a colour
   *  picker dismiss: on mobile the bottom sheet shrinks when the
   *  inline picker unmounts, so the dismissing tap's click can land
   *  on the backdrop (the sheet moved out from under the finger)
   *  and would close the dialog. The flag auto-clears after 350ms
   *  so a later genuine backdrop tap still closes. */
  const suppressBackdropClickOnce = useCallback(() => {
    suppressBackdropClickRef.current = true;
    if (suppressClearTimeoutRef.current !== null) {
      window.clearTimeout(suppressClearTimeoutRef.current);
    }
    suppressClearTimeoutRef.current = window.setTimeout(() => {
      suppressBackdropClickRef.current = false;
      suppressClearTimeoutRef.current = null;
    }, 350);
  }, []);
  const setOffset = (o: { x: number; y: number }) => {
    offsetRef.current = o;
    setOffsetState(o);
  };
  /** Clamp a candidate offset so the panel can never leave the
   *  viewport: keep >=80px of panel width visible horizontally and
   *  >=40px of the header visible vertically (the header stays
   *  grabbable). Computed from the live rect, which already includes
   *  the current offset. */
  const clampOffset = (
    candidate: { x: number; y: number },
    current: { x: number; y: number },
  ): { x: number; y: number } => {
    const panel = panelRef.current;
    if (!panel) return candidate;
    const rect = panel.getBoundingClientRect();
    const headerH =
      headerRef.current?.getBoundingClientRect().height ?? 49;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const dx = candidate.x - current.x;
    const dy = candidate.y - current.y;
    const nl = rect.left + dx;
    const nt = rect.top + dy;
    let cx = candidate.x;
    let cy = candidate.y;
    const MIN_VISIBLE_X = 80;
    const MIN_VISIBLE_HEADER = 40;
    if (nl < -(rect.width - MIN_VISIBLE_X))
      cx += -(rect.width - MIN_VISIBLE_X) - nl;
    if (nl > vw - MIN_VISIBLE_X) cx -= nl - (vw - MIN_VISIBLE_X);
    if (nt < -(headerH - MIN_VISIBLE_HEADER))
      cy += -(headerH - MIN_VISIBLE_HEADER) - nt;
    if (nt > vh - MIN_VISIBLE_HEADER) cy -= nt - (vh - MIN_VISIBLE_HEADER);
    return { x: cx, y: cy };
  };
  /** Pointer down on a drag handle (title bar / mobile pill):
   *  track on window so the pointer may leave the handle mid-drag.
   *  Buttons inside the header (close ✕) are not handles. */
  const onHandlePointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const start = offsetRef.current;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (
        Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) >
        3
      )
        moved = true;
      setOffset(
        clampOffset(
          {
            x: start.x + (ev.clientX - startX),
            y: start.y + (ev.clientY - startY),
          },
          offsetRef.current,
        ),
      );
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (moved) suppressBackdropClickRef.current = true;
      setDragging(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    setDragging(true);
  };
  const onBackdropClick = () => {
    if (suppressBackdropClickRef.current) {
      suppressBackdropClickRef.current = false;
      return;
    }
    onClose();
  };

  // Escape closes the dialog even when focus is outside it. The
  // chart's own window handler is a no-op while the dialog is open,
  // so there is no double handling.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** Root key handling: Escape closes; Delete/Backspace/Ctrl+Z must
   *  not reach the chart's global shortcuts while the dialog is open.
   *  Events from editable targets are left alone (typing must work). */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    const editable =
      !!t &&
      (t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable);
    if (editable) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (
      e.key === 'Delete' ||
      e.key === 'Backspace' ||
      ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z'))
    ) {
      e.stopPropagation();
    }
  };

  // Live apply: every patch updates the draft AND notifies the parent
  // at once, so the chart repaints while the dialog stays open.
  const patch = (p: Partial<AppearanceSettings>) => {
    const next = { ...draftRef.current, ...p };
    draftRef.current = next;
    setDraft(next);
    onChange(next);
  };

  const colorRow = (
    key: keyof AppearanceSettings,
    label: string,
  ) => (
    <ColorRow
      key={key}
      label={label}
      testId={`appearance-color-${key}`}
      value={draft[key] as string}
      open={openPicker === key}
      onToggle={() =>
        setOpenPicker((cur) => (cur === key ? null : (key as string)))
      }
      onChange={(hex) => patch({ [key]: hex } as Partial<AppearanceSettings>)}
      onDismissed={suppressBackdropClickOnce}
    />
  );

  /** One TV-style candle-part row: 主體 (body fill) / 邊框
   *  (border) / 燭芯 (wick), each with a show checkbox and
   *  up/down colour swatches. Unchecking also closes that part's
   *  open palette (its swatches disable while hidden). */
  const candlePartRow = (
    label: string,
    showKey: 'candleBodyShow' | 'candleBorderShow' | 'candleWickShow',
    showTestId: string,
    upKey: 'candleUpColor' | 'candleUpBorderColor' | 'candleUpWickColor',
    downKey:
      | 'candleDownColor'
      | 'candleDownBorderColor'
      | 'candleDownWickColor',
  ) => (
    <CandlePartRow
      key={showKey}
      label={label}
      showChecked={draft[showKey]}
      onShowChange={(v) => {
        if (!v)
          setOpenPicker((cur) =>
            cur === upKey || cur === downKey ? null : cur,
          );
        patch({ [showKey]: v } as Partial<AppearanceSettings>);
      }}
      showTestId={showTestId}
      upValue={draft[upKey]}
      downValue={draft[downKey]}
      upTestId={`appearance-color-${upKey}`}
      downTestId={`appearance-color-${downKey}`}
      openPart={
        openPicker === upKey ? 'up' : openPicker === downKey ? 'down' : null
      }
      onToggleUp={() =>
        setOpenPicker((cur) => (cur === upKey ? null : (upKey as string)))
      }
      onToggleDown={() =>
        setOpenPicker((cur) => (cur === downKey ? null : (downKey as string)))
      }
      onUpChange={(hex) =>
        patch({ [upKey]: hex } as Partial<AppearanceSettings>)
      }
      onDownChange={(hex) =>
        patch({ [downKey]: hex } as Partial<AppearanceSettings>)
      }
      onDismissed={suppressBackdropClickOnce}
    />
  );

  const tabButton = (t: { id: TabId; label: string }, vertical: boolean) => (
    <button
      key={t.id}
      type="button"
      role="tab"
      aria-selected={tab === t.id}
      data-testid={`appearance-tab-${t.id}`}
      onClick={() => setTab(t.id)}
      className={`rounded px-3 py-2 text-left text-sm whitespace-nowrap ${
        vertical ? 'w-full' : ''
      } ${
        tab === t.id
          ? 'bg-[#2962ff]/20 font-semibold text-white'
          : 'text-[#b2b5be] hover:bg-white/5 hover:text-white'
      }`}
    >
      {t.label}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 max-md:items-end max-md:p-0"
      onClick={onBackdropClick}
    >
      <div
        role="dialog"
        aria-label="圖表設定"
        data-testid="appearance-dialog"
        ref={panelRef}
        style={
          offset.x !== 0 || offset.y !== 0
            ? { transform: `translate(${offset.x}px, ${offset.y}px)` }
            : undefined
        }
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-[#2a2e39] bg-[#000000] text-sm text-[#d1d4dc] shadow-2xl max-md:max-w-none max-md:rounded-b-none max-md:rounded-t-2xl"
      >
        {/* Bottom-sheet drag handle (mobile only) — also a drag
            handle, same as the title bar. */}
        <div
          aria-hidden="true"
          onPointerDown={onHandlePointerDown}
          className="sticky top-2 z-10 mx-auto mt-2 hidden h-1 w-10 shrink-0 touch-none rounded-full bg-white/25 max-md:block"
        />
        <div
          ref={headerRef}
          onPointerDown={onHandlePointerDown}
          className={`flex shrink-0 touch-none items-center justify-between border-b border-[#2a2e39] px-4 py-3 select-none ${
            dragging ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          <div className="text-base font-semibold text-white">圖表設定</div>
          <button
            onClick={onClose}
            aria-label="關閉"
            className="rounded px-2 py-0.5 text-lg leading-none text-[#b2b5be] hover:bg-white/10 hover:text-white"
          >
            ✕
          </button>
        </div>
        <p className="shrink-0 px-4 pt-3 text-xs leading-relaxed text-[#787b86]">
          修改即時套用在圖表上，關閉後保留；手機與桌機共用同一設定。
        </p>

        {/* Mobile: horizontal tab row. Desktop: left nav (below). */}
        <div
          role="tablist"
          aria-label="設定分頁"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-[#2a2e39] px-2 py-2 md:hidden"
        >
          {TABS.map((t) => tabButton(t, false))}
        </div>

        <div className="flex min-h-0 flex-1">
          {/* Desktop: TV-style left nav. */}
          <nav
            role="tablist"
            aria-label="設定分頁"
            aria-orientation="vertical"
            className="hidden w-40 shrink-0 flex-col gap-1 overflow-y-auto border-r border-[#2a2e39] p-2 md:flex"
          >
            {TABS.map((t) => tabButton(t, true))}
          </nav>

          <div className="min-w-0 flex-1 overflow-y-auto px-4 py-4">
            {tab === 'symbol' && (
              <div className="space-y-4">
                {chartType !== undefined && onChartTypeChange && (
                  <div
                    className="flex items-center gap-3"
                    data-testid="appearance-chart-type-row"
                  >
                    <span className="shrink-0 text-sm text-[#d1d4dc]">
                      圖表類型
                    </span>
                    <div className="min-w-0 flex-1">
                      <select
                        value={chartType}
                        data-testid="appearance-chart-type"
                        aria-label="圖表類型"
                        onChange={(e) =>
                          onChartTypeChange(e.target.value as ChartType)
                        }
                        className={SELECT}
                      >
                        {CHART_TYPES.map((t) => (
                          <option key={t.id} value={t.id}>
                            價格，{t.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <span
                      data-testid="appearance-chart-type-preview"
                      aria-hidden="true"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-[#2a2e39] text-[#d1d4dc]"
                    >
                      <ChartTypeIcon type={chartType} />
                    </span>
                  </div>
                )}
                <Section title="K線">
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.candleComparePreviousClose}
                      data-testid="appearance-compare-previous-close"
                      onChange={(e) =>
                        patch({
                          candleComparePreviousClose: e.target.checked,
                        })
                      }
                      className="accent-[#2962ff]"
                    />
                    K線顏色基於前一收盤價
                  </label>
                  {candlePartRow(
                    '主體',
                    'candleBodyShow',
                    'appearance-candle-body-show',
                    'candleUpColor',
                    'candleDownColor',
                  )}
                  {candlePartRow(
                    '邊框',
                    'candleBorderShow',
                    'appearance-candle-border-show',
                    'candleUpBorderColor',
                    'candleDownBorderColor',
                  )}
                  {candlePartRow(
                    '燭芯',
                    'candleWickShow',
                    'appearance-candle-wick-show',
                    'candleUpWickColor',
                    'candleDownWickColor',
                  )}
                  {colorRow('areaLineColor', '線形圖線色')}
                </Section>
              </div>
            )}

            {tab === 'scale' && (
              <div className="space-y-4">
                <Section title="坐標與價線">
                  <div>
                    <label className={FIELD_LABEL}>坐標值（y 軸類型）</label>
                    <select
                      value={draft.yAxisType}
                      data-testid="appearance-yaxis-type"
                      onChange={(e) =>
                        patch({
                          yAxisType: e.target
                            .value as AppearanceSettings['yAxisType'],
                        })
                      }
                      className={SELECT}
                    >
                      {Y_AXIS_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.priceMarkHighShow}
                      data-testid="appearance-pricemark-high"
                      onChange={(e) =>
                        patch({ priceMarkHighShow: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    顯示最高價線
                  </label>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.priceMarkLowShow}
                      data-testid="appearance-pricemark-low"
                      onChange={(e) =>
                        patch({ priceMarkLowShow: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    顯示最低價線
                  </label>
                  <div>
                    <label className={FIELD_LABEL}>價格線顏色</label>
                    <select
                      value={draft.priceLineColorMode}
                      data-testid="appearance-priceline-mode"
                      onChange={(e) =>
                        patch({
                          priceLineColorMode: e.target
                            .value as AppearanceSettings['priceLineColorMode'],
                        })
                      }
                      className={SELECT}
                    >
                      {PRICE_LINE_COLOR_MODES.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {draft.priceLineColorMode === 'fixed' &&
                    colorRow('priceLineColor', '固定顏色')}
                  {draft.priceLineColorMode === 'follow' && (
                    <p className="text-xs leading-relaxed text-[#787b86]">
                      跟隨最後一根 K 線的顏色（漲用漲色、跌用跌色，取自
                      K 線主體顏色；最後一根 K 變色時價格線跟著變）。
                    </p>
                  )}
                </Section>

                <Section title="十字線">
                  {colorRow('crosshairColor', '十字線顏色')}
                </Section>
              </div>
            )}

            {tab === 'layout' && (
              <div className="space-y-4">
                <Section title="背景與格線">
                  {colorRow('background', '背景色')}
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.gridShowH}
                      data-testid="appearance-grid-h"
                      onChange={(e) =>
                        patch({ gridShowH: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    顯示水平格線
                  </label>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.gridShowV}
                      data-testid="appearance-grid-v"
                      onChange={(e) =>
                        patch({ gridShowV: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    顯示垂直格線
                  </label>
                  {(draft.gridShowH || draft.gridShowV) &&
                    colorRow('gridColor', '格線顏色')}
                </Section>

                <Section title="文字與線條">
                  {colorRow('axisTextColor', '座標軸文字顏色')}
                  <div>
                    <label className={FIELD_LABEL}>座標軸字體大小</label>
                    <select
                      value={draft.axisTextSize}
                      data-testid="appearance-font-size"
                      onChange={(e) =>
                        patch({ axisTextSize: Number(e.target.value) })
                      }
                      className={SELECT}
                    >
                      {APPEARANCE_FONT_SIZES.map((s) => (
                        <option key={s} value={s}>
                          {s}px
                        </option>
                      ))}
                    </select>
                  </div>
                  {colorRow('axisLineColor', '座標軸線顏色')}
                  {colorRow('separatorColor', '分隔線顏色')}
                </Section>

                <Section title="浮水印">
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.watermarkShow}
                      data-testid="appearance-watermark-show"
                      onChange={(e) =>
                        patch({ watermarkShow: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    顯示浮水印
                  </label>
                  {draft.watermarkShow && (
                    <div>
                      <label className={FIELD_LABEL}>浮水印文字</label>
                      <input
                        type="text"
                        value={draft.watermarkText}
                        data-testid="appearance-watermark-text"
                        placeholder="留空顯示商品代號"
                        maxLength={40}
                        onChange={(e) =>
                          patch({ watermarkText: e.target.value })
                        }
                        className={TEXT_INPUT}
                      />
                    </div>
                  )}
                </Section>
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#2a2e39] px-4 py-3">
          <button
            type="button"
            data-testid="appearance-reset"
            onClick={() => patch({ ...DEFAULT_APPEARANCE })}
            className="rounded border border-[#2a2e39] px-3 py-2 text-sm hover:bg-white/5"
          >
            重設為預設值
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-[#2962ff] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1e88e5]"
          >
            關閉
          </button>
        </div>
      </div>
    </div>
  );
}
