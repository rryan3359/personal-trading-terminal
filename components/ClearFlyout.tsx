/**
 * components/ClearFlyout.tsx — remove-drawings flyout (TV Parity
 * pass, Stage C).
 *
 * Replaces the bare "clear" button on the floating tools bar
 * (DrawingBar, mobile + desktop). Two scopes: all drawings on the
 * current symbol, or only the ones on the current interval.
 * Removing asks first — the flyout switches to an inline confirm
 * step (count + confirm / cancel) instead of a separate modal:
 * the codebase has no window.confirm or shared confirm dialog.
 * The removal itself is one history step and fully undoable (the
 * existing clearDrawings push), so the confirm text says so.
 * Rendered absolutely to the right of the bar by the parent (same
 * pattern as CursorFlyout: `absolute left-full top-0 ml-2` comes
 * from the parent wrapper). Closes on backdrop press or Escape.
 */
'use client';

import { useEffect, useState } from 'react';

export type ClearScope = 'all' | 'interval';

export interface ClearFlyoutProps {
  /** Drawing counts for the confirm text. A getter (not a value):
   *  the flyout snapshots it on mount, so the counts are always
   *  current at open time even though DrawingBar does not
   *  re-render on drawing changes. */
  getCounts: () => { all: number; interval: number };
  onClear: (scope: ClearScope) => void;
  onClose: () => void;
  /** Testid prefix: DrawingBar renders one flyout per floating bar
   *  (desktop + mobile share the open state, so both exist in the
   *  DOM); the prefix keeps the testids unique. */
  idPrefix: string;
}

const ICON_PROPS = {
  width: 20,
  height: 20,
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function ClearScopeIcon() {
  return (
    <svg {...ICON_PROPS} aria-hidden="true">
      <path d="M4 4l12 12" />
      <path d="M4 16l4-4M12 8l4-4" />
    </svg>
  );
}

export default function ClearFlyout({
  getCounts,
  onClear,
  onClose,
  idPrefix,
}: ClearFlyoutProps) {
  const [confirmScope, setConfirmScope] = useState<ClearScope | null>(null);
  /** Counts snapshot at open (the flyout is conditionally rendered,
   *  so mount == open). */
  const [counts] = useState(() => getCounts());

  // Escape closes (same as the cursor flyout / desktop tools panel).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const confirmCount =
    confirmScope === 'all' ? counts.all : counts.interval;

  return (
    <>
      {/* Transparent backdrop: swallows the press that would
          otherwise land on the chart / trigger button. The panel
          renders after it in DOM order, so it stays clickable. */}
      <div
        data-testid={`${idPrefix}-clear-flyout-backdrop`}
        onPointerDown={onClose}
        className="fixed inset-0 z-40"
        aria-hidden="true"
      />
      <div
        data-testid={`${idPrefix}-clear-flyout`}
        role="menu"
        aria-label="清除畫線"
        className="absolute left-full top-0 z-50 ml-2 w-56 rounded-md border border-[#2a2e39] bg-[#1e222d]/95 p-1 shadow-2xl backdrop-blur-xl"
      >
        {confirmScope === null ? (
          <>
            <button
              role="menuitem"
              data-testid={`${idPrefix}-clear-all`}
              onClick={() => setConfirmScope('all')}
              disabled={counts.all === 0}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-sm text-[#d1d4dc] hover:bg-tv-elevated disabled:opacity-40"
            >
              <ClearScopeIcon />
              <span className="flex-1">移除目前商品的所有畫線</span>
              <span className="text-xs text-tv-muted">{counts.all} 個</span>
            </button>
            <button
              role="menuitem"
              data-testid={`${idPrefix}-clear-interval`}
              onClick={() => setConfirmScope('interval')}
              disabled={counts.interval === 0}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-sm text-[#d1d4dc] hover:bg-tv-elevated disabled:opacity-40"
            >
              <ClearScopeIcon />
              <span className="flex-1">僅移除目前週期的畫線</span>
              <span className="text-xs text-tv-muted">
                {counts.interval} 個
              </span>
            </button>
          </>
        ) : (
          <>
            <div className="px-2 pb-1 pt-2 text-sm text-[#d1d4dc]">
              確定要移除{' '}
              {confirmScope === 'all' ? '目前商品的全部' : '目前週期的'}{' '}
              {confirmCount} 個畫線？
            </div>
            <div className="px-2 pb-1 text-xs text-tv-muted">
              可以按 Ctrl+Z 復原。
            </div>
            <div className="flex gap-1 p-1">
              <button
                data-testid={`${idPrefix}-clear-confirm`}
                onClick={() => onClear(confirmScope)}
                className="flex-1 rounded-sm bg-[#ef5350] px-2 py-2 text-sm font-semibold text-white hover:bg-[#e53935]"
              >
                確定移除
              </button>
              <button
                data-testid={`${idPrefix}-clear-cancel`}
                onClick={() => setConfirmScope(null)}
                className="flex-1 rounded-sm px-2 py-2 text-sm text-[#d1d4dc] hover:bg-tv-elevated"
              >
                取消
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
