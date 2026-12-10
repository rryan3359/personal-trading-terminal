/**
 * components/CursorFlyout.tsx — cursor-mode picker (TV Parity pass, Stage B).
 *
 * The flyout for the cursor group at the top of the floating tools
 * bar (DrawingBar, mobile + desktop). Lists the four cursor modes
 * (Cross / Dot / Arrow / Eraser) with icons; the trigger button in
 * DrawingBar shows the current mode's icon. Rendered absolutely to
 * the right of the bar by the parent (the panel itself is
 * position-agnostic: `absolute left-full top-0 ml-2` comes from the
 * parent). Closes on backdrop press or Escape.
 */
'use client';

import { useEffect } from 'react';
import { CURSOR_MODES, type CursorMode } from '@/lib/cursor-mode';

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

/** 20px icon for one cursor mode (same stroke style as ToolIcon).
 *  `size` overrides the 20px default — the desktop rail passes 24
 *  (rail enlarge, Ryan 2026-12-10); everywhere else stays 20. */
export function CursorModeIcon({ mode, size = 20 }: { mode: CursorMode; size?: number }) {
  const iconProps = { ...ICON_PROPS, width: size, height: size };
  switch (mode) {
    case 'cross':
      return (
        <svg {...iconProps} aria-hidden="true">
          <line x1="10" y1="2.5" x2="10" y2="17.5" />
          <line x1="2.5" y1="10" x2="17.5" y2="10" />
          <circle cx="10" cy="10" r="3" />
        </svg>
      );
    case 'dot':
      return (
        <svg {...iconProps} aria-hidden="true">
          <circle cx="10" cy="10" r="4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'arrow':
      // Classic pointer, same path as DrawingBar's CursorIcon.
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M5.5 3.5 L15.5 12 L11.3 12.8 L13.4 18 L11 19 L8.9 13.8 L5.5 17.2 Z" />
        </svg>
      );
    case 'eraser':
      return (
        <svg {...iconProps} aria-hidden="true">
          <g transform="rotate(-45 10 10)">
            <rect x="4" y="6.5" width="12" height="7" rx="1.5" />
            <line x1="8.5" y1="6.5" x2="8.5" y2="13.5" />
          </g>
        </svg>
      );
  }
}

export interface CursorFlyoutProps {
  current: CursorMode;
  onSelect: (mode: CursorMode) => void;
  onClose: () => void;
  /** Testid prefix: DrawingBar renders one flyout per floating bar
   *  (desktop + mobile share the open state, so both exist in the
   *  DOM); the prefix keeps the testids unique. */
  idPrefix: string;
}

export default function CursorFlyout({
  current,
  onSelect,
  onClose,
  idPrefix,
}: CursorFlyoutProps) {
  // Escape closes (same as the desktop tools panel).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
      {/* Transparent backdrop: swallows the press that would
          otherwise land on the chart / trigger button. The panel
          renders after it in DOM order, so it stays clickable. */}
      <div
        data-testid={`${idPrefix}-cursor-flyout-backdrop`}
        onPointerDown={onClose}
        className="fixed inset-0 z-40"
        aria-hidden="true"
      />
      <div
        data-testid={`${idPrefix}-cursor-flyout`}
        role="menu"
        aria-label="游標"
        className="absolute left-full top-0 z-50 ml-2 w-44 rounded-md border border-[#2a2e39] bg-[#000000]/95 p-1 shadow-2xl backdrop-blur-xl"
      >
        {CURSOR_MODES.map((m) => (
          <button
            key={m.id}
            role="menuitemradio"
            aria-checked={current === m.id}
            data-testid={`${idPrefix}-cursor-mode-${m.id}`}
            onClick={() => onSelect(m.id)}
            className={`flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated ${
              current === m.id ? 'text-[#2962ff]' : 'text-[#d1d4dc]'
            }`}
          >
            <CursorModeIcon mode={m.id} />
            <span className="flex-1">{m.label}</span>
            {m.hint && (
              <span className="text-xs text-tv-muted">{m.hint}</span>
            )}
            {current === m.id && <span aria-hidden="true">✓</span>}
          </button>
        ))}
      </div>
    </>
  );
}
