'use client';

/**
 * ColorPicker.tsx — TradingView-style color picker.
 *
 * 10-column color grid (COLOR_PALETTE_GRID) + a custom color hex text
 * input + an opacity slider with a percent input. Controlled: the
 * parent owns color (hex) and opacity (0–1) and applies them. Shared
 * by the floating edit bar (Phase 1) and the settings dialog (Phase 2).
 *
 * No <input type="color"> anywhere in this component: the native
 * browser HSV picker is deliberately never opened (Ryan 2026-12-07:
 * pick colours from the palette grid, type a hex for a custom colour).
 * The hex input applies a valid #rgb / #rrggbb on Enter or blur and
 * reverts to the current colour when the text is invalid.
 */

import { useState } from 'react';
import { COLOR_PALETTE_GRID } from '@/lib/chart-config';

export interface ColorPickerProps {
  /** Current line color, hex (#rrggbb). */
  color: string;
  /** Current line opacity, 0–1. Defaults to 1 when omitted. */
  opacity?: number;
  onColorChange: (hex: string) => void;
  onOpacityChange?: (opacity: number) => void;
  /** Fired once at the start of an opacity drag / number focus. */
  onOpacityStart?: () => void;
  /** Fired when the opacity drag / number edit ends. */
  onOpacityEnd?: () => void;
  /** Hide the opacity slider (appearance settings use opaque colors). */
  showOpacity?: boolean;
  /** Frosted-glass panel (floating popover over the chart). Default false:
      the settings dialogs keep their solid panels. */
  frosted?: boolean;
}

/** Normalise a hex string to lowercase #rrggbb, or null when invalid. */
function normaliseHex(raw: string): string | null {
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(raw.trim());
  if (!m) return null;
  const h = m[1].toLowerCase();
  if (h.length === 3) {
    return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
  }
  return `#${h}`;
}

export default function ColorPicker({
  color,
  opacity = 1,
  onColorChange,
  onOpacityChange,
  onOpacityStart,
  onOpacityEnd,
  showOpacity = true,
  frosted = false,
}: ColorPickerProps) {
  const pct = Math.round(opacity * 100);
  const lower = color.toLowerCase();
  const [hexDraft, setHexDraft] = useState(lower);
  const [lastColor, setLastColor] = useState(lower);
  // A swatch click (or any external colour change) resets the draft.
  // Render-time adjustment (React docs: adjusting state when a prop
  // changes) — no effect, so no cascading render.
  if (lower !== lastColor) {
    setLastColor(lower);
    setHexDraft(lower);
  }

  const commitHex = () => {
    const next = normaliseHex(hexDraft);
    if (next === null) {
      // Invalid input never breaks the picker: revert to current colour.
      setHexDraft(lower);
      return;
    }
    if (next !== lower) onColorChange(next);
    else setHexDraft(lower);
  };

  return (
    <div
      className={`w-[228px] rounded-md border border-[#2a2e39] p-2 text-xs text-[#d1d4dc] shadow-xl ${
        frosted ? 'bg-[#000000]/80 backdrop-blur-xl' : 'bg-[#000000]'
      }`}
    >
      <div className="grid grid-cols-10 gap-1">
        {COLOR_PALETTE_GRID.map((c) => (
          <button
            key={c}
            title={c}
            aria-label={`顏色 ${c}`}
            onClick={() => onColorChange(c)}
            className={`h-[18px] w-[18px] rounded-[3px] border border-white/10 ${
              c.toLowerCase() === lower ? 'ring-2 ring-white' : ''
            }`}
            style={{ backgroundColor: c }}
          />
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span
          title="目前顏色"
          aria-label="目前顏色"
          className="h-6 w-8 shrink-0 rounded-[3px] border border-white/10"
          style={{ backgroundColor: lower.startsWith('#') ? lower : '#2962ff' }}
        />
        <span className="text-[#b2b5be]">自訂色</span>
        <input
          type="text"
          value={hexDraft}
          onChange={(e) => setHexDraft(e.target.value)}
          onBlur={commitHex}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') setHexDraft(lower);
          }}
          title="自訂顏色（輸入色碼，例如 #EF6C00）"
          aria-label="自訂顏色色碼"
          spellCheck={false}
          autoComplete="off"
          placeholder="#RRGGBB"
          className="ml-auto w-[86px] rounded border border-[#2a2e39] bg-[#000000] px-1 py-0.5 font-mono uppercase text-[#d1d4dc] outline-none focus:border-[#2962ff]"
        />
      </div>
      {showOpacity && (
      <div className="mt-2 flex items-center gap-2">
        <span className="shrink-0 text-[#b2b5be]">不透明度</span>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={pct}
          aria-label="不透明度"
          onPointerDown={onOpacityStart}
          onPointerUp={onOpacityEnd}
          onBlur={onOpacityEnd}
          onChange={(e) =>
            onOpacityChange?.(Math.max(0, Math.min(100, Number(e.target.value))) / 100)
          }
          className="min-w-0 flex-1 accent-[#2962ff]"
        />
        <input
          type="number"
          min={0}
          max={100}
          value={pct}
          aria-label="不透明度百分比"
          onFocus={onOpacityStart}
          onBlur={onOpacityEnd}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isNaN(v)) return;
            onOpacityChange?.(Math.max(0, Math.min(100, v)) / 100);
          }}
          className="w-14 rounded border border-[#2a2e39] bg-[#000000] px-1 py-0.5 text-right text-base text-[#d1d4dc]"
        />
        <span className="text-[#b2b5be]">%</span>
      </div>
      )}
    </div>
  );
}
