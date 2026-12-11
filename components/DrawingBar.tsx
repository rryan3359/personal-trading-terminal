'use client';

/**
 * DrawingBar.tsx — drawing toolbar (TradingView-style).
 *
 * Desktop (>=md): a FIXED left rail (TV UI parity batch 2, item 4 —
 * Ryan 2026-12-08, overturning the 2026-11-28 floating-bar decision;
 * reordered to TV rail order 2026-12-09) PLUS a horizontal floating
 * favorites bar at the bottom (Ryan 2026-12-09 — restored alongside
 * the rail, not instead of it). The rail is in-flow (48px wide, the
 * chart row reserves its width), never floats over the chart: cursor
 * button on top, then one button per tool group (6 TV-ordered
 * groups, 46 tools, flyouts with TV-style section headers), then
 * Measure + Zoom, then magnet / Keep drawing / lock-all / hide-all /
 * clear, with the round undo button and the favorites star at the
 * bottom. Each group button shows that group's last-used tool
 * (persisted `ptt:last-used-tools`, default = the group's first
 * tool); its small bottom-right triangle opens a small flyout at
 * the rail's right with that group's tools (star to favorite, same
 * pick / double-click-continuous behaviour as the old panel). The
 * rail star toggles the floating favorites bar. No grip, no drag,
 * no direction toggle on the rail itself.
 *
 * The desktop floating favorites bar (TV bottom bar): horizontal
 * row of the starred tools in starred order (or the 3 defaults when
 * nothing is starred yet), draggable from anywhere on the bar,
 * position in `ptt:desktop-favorites-pos`, visibility in
 * `ptt:desktop-favorites-visible` (default on, toggled by the rail
 * star). Drag a tool icon to reorder the bar (Ryan 2026-12-10);
 * the order persists in `ptt:favorite-tools`. Desktop only
 * (`hidden md:flex`).
 *
 * Mobile (<md): the draggable floating favorites bar is untouched
 * (grip, drag, position in `ptt:mobile-tools-pos`, in-bar undo/redo,
 * ⋯ opens the bottom sheet).
 *
 * The cursor button exits drawing mode; the mobile bar has in-bar
 * undo/redo (Ryan 2026-12-01: the mobile round button was removed).
 * The desktop rail's round undo is wired by page.tsx via
 * onUndo/canUndo.
 *
 * Favorites (`ptt:favorite-tools`) persist in localStorage; the
 * key is defined here in DrawingBar.tsx only, never in
 * lib/store.ts. Per-group last-used tools (`ptt:last-used-tools`,
 * same place) drive the rail group buttons' icons: Stage D had
 * removed the writes when the fixed rail went away; item 4
 * restores them because the rail is back.
 * The favorites list is shared between the desktop floating bar
 * and the mobile bar (one state); both show them in the same
 * stored order (see the reorder note on loadFavoriteTools).
 *
 * The full tool list: mobile uses the bottom sheet below, desktop
 * uses one small flyout per group (GroupFlyout), each tool with a
 * star to toggle favorite; picking one arms it and closes the
 * flyout.
 * Double-click (or Shift+click) arms in continuous mode (Phase A
 * P1: the first click arms single and the panel stays open for a
 * 300ms double-click window instead of closing at once, so the
 * second click cannot fall through to the chart). The floating
 * mobile bar also has a Keep drawing toggle (pencil + lock): when on,
 * finishing any drawing re-arms the tool instead of disarming;
 * desktop keeps the same toggle on the rail.
 *
 * Vertical lines (verticalStraightLine, verticalSegment,
 * verticalRayLine) are NOT on this toolbar: removed 2026-11-25 by
 * Ryan's decision, reaffirmed 2026-11-26. The tools stay registered
 * in lib/chart-config.ts / lib/chart-theme.ts / Chart.tsx, so
 * drawings saved earlier still render and stay editable, and the
 * context menu "加入垂直線" still creates them. Stored favorites /
 * last-used entries naming them are filtered out on load (the
 * stored values are left untouched until the next save).
 *
 * Same treatment since 2026-12-10 (Ryan): priceRange, dateRange
 * and measure are NOT on this toolbar either — the standalone
 * rail Measure button is gone too, and the Shift+drag measure
 * gesture is detached in Chart.tsx, so no new measure drawings
 * can be started. Saved priceRange / dateRange / measure drawings
 * still render and stay editable / deletable. The Stage D
 * drag-to-zoom (magnifier) button was removed the same day;
 * wheel / pinch zoom on the chart is unaffected, and the
 * drag-zoom engine stays wired in Chart/page but can no longer
 * be armed (its toggle is gone).
 *
 * Undo / redo live in the top Toolbar (TradingView puts them
 * there) and in the mobile floating bar (in-bar buttons + the
 * round button below it).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DRAWING_TOOLS, type DrawingTool } from '@/lib/chart-config';
import { TOOL_HOTKEY_LABELS } from '@/lib/drawing-hotkeys';
import { CURSOR_MODES, type CursorMode } from '@/lib/cursor-mode';
import CursorFlyout, { CursorModeIcon } from '@/components/CursorFlyout';
import ClearFlyout, { type ClearScope } from '@/components/ClearFlyout';
import type { GlobalDrawingFlags } from '@/lib/drawing-global-state';
import {
  getMagnetMode,
  recordDeletedFavorite,
  removeDeletedFavorite,
  saveMagnetMode,
  type MagnetMode,
} from '@/lib/store';
import { addSyncAppliedListener } from '@/lib/sync-engine';

/**
 * Stage A (parity pass): hotkey hint for tool tooltips.
 * `hotkeySuffix` appends inside an existing parenthetical
 * （…；Alt+T）; `hotkeyTitle` builds a plain label（Alt+T） title.
 */
const hotkeySuffix = (id: DrawingTool): string => {
  const hk = TOOL_HOTKEY_LABELS[id];
  return hk ? `；${hk}` : '';
};
const hotkeyTitle = (id: DrawingTool, label: string): string => {
  const hk = TOOL_HOTKEY_LABELS[id];
  return hk ? `${label}（${hk}）` : label;
};

/** Logical groups for the toolbar, in display order — TradingView
 *  rail order (Ryan 2026-12-09, video walkthrough). Cursor &
 *  selection is the separate cursor button above, not a
 *  TOOL_GROUPS entry — so cursor + these 6 groups = 7 groups.
 *  TV merges lines + channels + pitchfork into one 趨勢線 flyout
 *  (sections 線／通道／分叉線), fib + Gann into one flyout, and
 *  positions + ranges into one 預測和測量 flyout; the brush
 *  (徒手畫) lives in TV's 幾何形狀 flyout, not in 文字和註解.
 *  49 of the 52 tools are in exactly one group; the 3 vertical-line
 *  tools (see TOOLBAR_HIDDEN_TOOLS) are registered but hidden from
 *  the toolbar per Ryan's decision, so they are in no group. Tool
 *  ids and registration are untouched. `sections` drives the
 *  flyout's section headers (TV style); `ids` stays the flat
 *  membership list (last-used, sort-by-group, sheet tabs). */
const TOOL_GROUPS: Array<{
  title: string;
  ids: DrawingTool[];
  sections?: Array<{ label: string; ids: DrawingTool[] }>;
}> = [
  {
    title: '趨勢線',
    ids: [
      'segment', 'rayLine', 'infoLine', 'straightLine', 'trendAngle',
      'horizontalStraightLine', 'horizontalRayLine', 'horizontalSegment',
      'priceLine', 'crossLine',
      'parallelStraightLine', 'priceChannelLine',
      'pitchfork', 'schiffPitchfork', 'modifiedSchiffPitchfork', 'insidePitchfork',
    ],
    sections: [
      { label: '線', ids: ['segment', 'rayLine', 'infoLine', 'straightLine', 'trendAngle', 'horizontalStraightLine', 'horizontalRayLine', 'horizontalSegment', 'priceLine', 'crossLine'] },
      { label: '通道', ids: ['parallelStraightLine', 'priceChannelLine'] },
      { label: '分叉線', ids: ['pitchfork', 'schiffPitchfork', 'modifiedSchiffPitchfork', 'insidePitchfork'] },
    ],
  },
  {
    title: '斐波那契／江恩',
    ids: [
      'fibonacciRetracement', 'fibChannel', 'fibTimeZones', 'fibFan',
      'fibArc', 'fibSpiral', 'fibWedge',
      'gannBox', 'gannSquare', 'gannFan',
    ],
    sections: [
      { label: '斐波那契', ids: ['fibonacciRetracement', 'fibChannel', 'fibTimeZones', 'fibFan', 'fibArc', 'fibSpiral', 'fibWedge'] },
      { label: '江恩', ids: ['gannBox', 'gannSquare', 'gannFan'] },
    ],
  },
  {
    title: '形態',
    ids: ['xabcdPattern', 'headShoulders', 'abcdPattern', 'threeDrives', 'elliottImpulse', 'elliottCorrection'],
    sections: [
      { label: '圖表形態', ids: ['xabcdPattern', 'headShoulders', 'abcdPattern', 'threeDrives'] },
      { label: '艾略特波浪', ids: ['elliottImpulse', 'elliottCorrection'] },
    ],
  },
  {
    title: '預測和測量',
    ids: ['longPosition', 'shortPosition', 'datePriceRange'],
    sections: [
      { label: '預測', ids: ['longPosition', 'shortPosition'] },
      { label: '測量', ids: ['datePriceRange'] },
    ],
  },
  {
    title: '幾何形狀',
    ids: ['brush', 'pen', 'arrow', 'rectangle', 'path', 'ellipse', 'triangle', 'arc', 'curve'],
    sections: [
      { label: '筆刷', ids: ['brush', 'pen'] },
      { label: '箭頭', ids: ['arrow'] },
      { label: '形狀', ids: ['rectangle', 'path', 'ellipse', 'triangle', 'arc', 'curve'] },
    ],
  },
  { title: '文字和註解', ids: ['textAnnotation', 'simpleTag'] },
];
const TOOL_BY_ID = new Map(DRAWING_TOOLS.map((t) => [t.id, t]));

/** Tools registered but hidden from the toolbar per Ryan's decision
 *  (vertical lines removed 2026-11-25, reaffirmed 2026-11-26;
 *  priceRange / dateRange / measure removed 2026-12-10). They stay in
 *  DRAWING_TOOLS / chart-theme / Chart.tsx, so saved drawings still
 *  render and the context menu "加入垂直線" still creates them.
 *  Stored favorites / last-used entries naming them are filtered out
 *  on load below; the stored values themselves are left untouched
 *  until the next save. */
const TOOLBAR_HIDDEN_TOOLS: ReadonlySet<DrawingTool> = new Set([
  'verticalStraightLine',
  'verticalSegment',
  'verticalRayLine',
  'priceRange',
  'dateRange',
  'measure',
]);

/** Phase 2 Step 2 localStorage key — defined here only, never in
 *  lib/store.ts. Favorites: array of tool ids, in starred order. */
const FAVORITE_TOOLS_KEY = 'ptt:favorite-tools';

/** One-time order migration flag (favorites-bar-reorder,
 *  2026-12-10): the bars used to display favorites in
 *  TOOL_GROUPS order, not starred order. The stored order is now
 *  the display order, so the first load after this change rewrites
 *  the stored list into the order currently on screen (group
 *  order) — existing bars keep their order, and manual reorders
 *  after that win. */
const FAV_ORDER_MIGRATED_KEY = 'ptt:favorite-tools-order-v1';

/** Per-group last-used tool (TV UI parity batch 2, item 4): what
 *  each rail group button shows. Defined here only, never in
 *  lib/store.ts (same convention as the favorites key). Stored as
 *  `{ "<group index>": "<tool id>" }`; a group with no entry shows
 *  its first tool. Entries naming a hidden tool or a tool outside
 *  the group are dropped on load. */
const LAST_USED_TOOLS_KEY = 'ptt:last-used-tools';
type LastUsedTools = Partial<Record<number, DrawingTool>>;

function loadLastUsedTools(): LastUsedTools {
  try {
    const raw = window.localStorage.getItem(LAST_USED_TOOLS_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const known = new Set(DRAWING_TOOLS.map((t) => t.id));
    const out: LastUsedTools = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const gi = Number(k);
      if (!Number.isInteger(gi) || gi < 0 || gi >= TOOL_GROUPS.length) continue;
      if (
        typeof v === 'string' &&
        known.has(v as DrawingTool) &&
        !TOOLBAR_HIDDEN_TOOLS.has(v as DrawingTool) &&
        TOOL_GROUPS[gi].ids.includes(v as DrawingTool)
      ) {
        out[gi] = v as DrawingTool;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveLastUsedTools(map: LastUsedTools): void {
  try {
    window.localStorage.setItem(LAST_USED_TOOLS_KEY, JSON.stringify(map));
  } catch {
    // Storage full / unavailable (private mode) — non-fatal.
  }
}

function loadFavoriteTools(): DrawingTool[] {
  try {
    const raw = window.localStorage.getItem(FAVORITE_TOOLS_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const known = new Set(DRAWING_TOOLS.map((t) => t.id));
    const out: DrawingTool[] = [];
    for (const v of parsed) {
      if (typeof v === 'string' && known.has(v as DrawingTool) && !TOOLBAR_HIDDEN_TOOLS.has(v as DrawingTool) && !out.includes(v as DrawingTool)) {
        out.push(v as DrawingTool);
      }
    }
    // One-time migration (see FAV_ORDER_MIGRATED_KEY): the stored
    // order becomes the display order, so rewrite it once into
    // the group order the bars showed before this change.
    try {
      if (window.localStorage.getItem(FAV_ORDER_MIGRATED_KEY) === null) {
        const sorted = sortToolsByGroup(out);
        if (JSON.stringify(sorted) !== JSON.stringify(out)) {
          window.localStorage.setItem(FAVORITE_TOOLS_KEY, JSON.stringify(sorted));
        }
        window.localStorage.setItem(FAV_ORDER_MIGRATED_KEY, '1');
        return sorted;
      }
    } catch {
      // Migration must never break loading favorites.
    }
    return out;
  } catch {
    return [];
  }
}

function saveFavoriteTools(ids: DrawingTool[]): void {
  try {
    window.localStorage.setItem(FAVORITE_TOOLS_KEY, JSON.stringify(ids));
  } catch {
    // Storage full / unavailable (private mode) — non-fatal.
  }
}

export interface DrawingBarProps {
  activeTool: DrawingTool | null;
  /** Second arg: keep the tool armed after each drawing (double-click / Shift-click). */
  onToolChange: (tool: DrawingTool | null, continuous: boolean) => void;
  /** Stage B (parity pass): cursor mode (Cross / Dot / Arrow /
   *  Eraser), owned by the page and persisted `ptt:cursor-mode`. */
  cursorMode: CursorMode;
  /** Stage B: switch the cursor mode (flyout pick only — Alt+C
   *  arms the Cross Line tool since Stage E). */
  onCursorModeChange: (mode: CursorMode) => void;
  /** Stage C (parity pass): chart-level drawing flags (hide all /
   *  lock all), owned by the page and persisted
   *  `ptt:drawings-global`. */
  globalDrawing: GlobalDrawingFlags;
  /** Stage C: toggle the Hide-all flag. */
  onToggleHideAll: () => void;
  /** Stage C: toggle the Lock-all flag. */
  onToggleLockAll: () => void;
  /** Stage C: remove drawings by scope (clear flyout, confirmed). */
  onClearScope: (scope: ClearScope) => void;
  /** Stage C: drawing counts for the clear flyout's confirm text. */
  getClearCounts: () => { all: number; interval: number };
  /** Mobile full-tools sheet, controlled mode: when given, the sheet
   *  opens/closes from this value (page.tsx wires the bottom-bar
   *  pen button to it); when omitted, the internal state below is
   *  used (floating bar's ⋯ button still opens it). */
  sheetOpen?: boolean;
  /** Notified whenever the sheet opens/closes (internal button, X,
   *  backdrop, Esc, or a tool pick). Always called, controlled or not. */
  onSheetOpenChange?: (open: boolean) => void;
  /** Undo for the floating bars' undo buttons (mobile in-bar,
   *  desktop rail bottom). Wired by page.tsx to
   *  chart undo; when omitted the buttons render disabled and do
   *  nothing. */
  onUndo?: () => void;
  /** Whether undo has anything to undo; drives the undo buttons'
   *  disabled state. */
  canUndo?: boolean;
  /** Redo for the mobile floating bar's in-bar undo/redo buttons
   *  (same source as the top Toolbar's redo: page.tsx wires chart
   *  redo; when omitted the button renders disabled and does
   *  nothing). */
  onRedo?: () => void;
  /** Whether redo has anything to redo; drives the mobile bar
   *  redo button's disabled state. */
  canRedo?: boolean;
  /** TV Stay-in-drawing-mode (Keep drawing, Phase A P1): when on,
   *  finishing any drawing re-arms the tool instead of disarming.
   *  Owned by page.tsx (persisted `ptt:keep-drawing`). */
  keepDrawing?: boolean;
  /** Toggle the Keep drawing switch. */
  onToggleKeepDrawing?: () => void;
}

const MAGNET_ORDER: MagnetMode[] = ['off', 'on'];
const MAGNET_LABELS: Record<MagnetMode, string> = {
  off: '關',
  on: '開',
};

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

/** 20x20 stroke icon, one per drawing tool. */
/** 20x20 stroke icon, one per drawing tool. `size` overrides the
 *  20px default — the desktop rail passes 24 (rail enlarge,
 *  Ryan 2026-12-10); everywhere else stays 20. */
function ToolIcon({ tool, size = 20 }: { tool: DrawingTool; size?: number }) {
  const iconProps = { ...ICON_PROPS, width: size, height: size };
  switch (tool) {
    case 'segment':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="16" y2="4" />
          <circle cx="4" cy="16" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="16" cy="4" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'straightLine':
      return (
        <svg {...iconProps}>
          <line x1="3.5" y1="16.5" x2="16.5" y2="3.5" />
          <path d="M3.5 16.5l3.2-.6M3.5 16.5l.6-3.2M16.5 3.5l-3.2.6M16.5 3.5l-.6 3.2" />
        </svg>
      );
    case 'rayLine':
      return (
        <svg {...iconProps}>
          <line x1="3.5" y1="16.5" x2="16.5" y2="3.5" />
          <path d="M16.5 3.5l-3.2.6M16.5 3.5l-.6 3.2" />
          <circle cx="3.5" cy="16.5" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'crossLine':
      return (
        <svg {...iconProps}>
          <line x1="3" y1="10" x2="17" y2="10" />
          <line x1="10" y1="3" x2="10" y2="17" />
        </svg>
      );
    case 'horizontalStraightLine':
      return (
        <svg {...iconProps}>
          <line x1="3" y1="10" x2="17" y2="10" />
          <path d="M3 10l3.2-.9M3 10l3.2.9M17 10l-3.2-.9M17 10l-3.2.9" />
        </svg>
      );
    case 'horizontalRayLine':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="10" x2="17" y2="10" />
          <path d="M17 10l-3.2-.9M17 10l-3.2.9" />
          <circle cx="4" cy="10" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'verticalStraightLine':
      return (
        <svg {...iconProps}>
          <line x1="10" y1="3" x2="10" y2="17" />
          <path d="M10 3l-.9 3.2M10 3l.9 3.2M10 17l-.9-3.2M10 17l.9-3.2" />
        </svg>
      );
    case 'horizontalSegment':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="10" x2="16" y2="10" />
          <circle cx="4" cy="10" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="16" cy="10" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'verticalSegment':
      return (
        <svg {...iconProps}>
          <line x1="10" y1="4" x2="10" y2="16" />
          <circle cx="10" cy="4" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="10" cy="16" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'verticalRayLine':
      return (
        <svg {...iconProps}>
          <line x1="10" y1="4" x2="10" y2="17" />
          <path d="M10 17l-.9-3.2M10 17l.9-3.2" />
          <circle cx="10" cy="4" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'priceLine':
      return (
        <svg {...iconProps}>
          <line x1="2" y1="10" x2="13" y2="10" />
          <rect x="13" y="6.5" width="5" height="7" rx="1" />
        </svg>
      );
    case 'priceChannelLine':
      return (
        <svg {...iconProps}>
          <line x1="3" y1="15" x2="11" y2="7" />
          <line x1="9" y1="13" x2="17" y2="5" />
          <circle cx="11" cy="7" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'brush':
      return (
        <svg {...iconProps}>
          <path d="M3.5 15.5c2.5-6 4 2.5 6.5-3.5s3.5-4 6.5-1.5" />
        </svg>
      );
    case 'simpleTag':
      return (
        <svg {...iconProps}>
          <line
            x1="2"
            y1="10"
            x2="12"
            y2="10"
            strokeDasharray="2.5 2.5"
          />
          <path d="M12 6.5h5.5v7H12l-2.5-3.5 2.5-3.5z" />
        </svg>
      );
    case 'textAnnotation':
      return (
        <svg {...iconProps}>
          <text
            x="10"
            y="14.5"
            textAnchor="middle"
            fontSize="13"
            fontWeight="600"
            fill="currentColor"
            stroke="none"
          >
            T
          </text>
        </svg>
      );
    case 'parallelStraightLine':
      return (
        <svg {...iconProps}>
          <line x1="3" y1="16" x2="12" y2="7" />
          <line x1="8" y1="13" x2="17" y2="4" />
        </svg>
      );
    case 'fibonacciRetracement':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="5" x2="16" y2="5" />
          <line x1="4" y1="10" x2="13" y2="10" />
          <line x1="4" y1="15" x2="10" y2="15" />
        </svg>
      );
    case 'fibChannel':
      return (
        <svg {...iconProps}>
          <line x1="3" y1="16" x2="17" y2="4" />
          <line x1="3" y1="12.5" x2="17" y2="0.5" opacity="0.65" />
          <line x1="3" y1="19.5" x2="14" y2="10.5" opacity="0.65" />
        </svg>
      );
    case 'fibTimeZones':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="4" x2="4" y2="16" />
          <line x1="8" y1="4" x2="8" y2="16" opacity="0.85" />
          <line x1="12.5" y1="4" x2="12.5" y2="16" opacity="0.7" />
          <line x1="17" y1="4" x2="17" y2="16" opacity="0.55" />
        </svg>
      );
    case 'fibFan':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="17" y2="16" />
          <line x1="4" y1="16" x2="17" y2="10" opacity="0.8" />
          <line x1="4" y1="16" x2="17" y2="4" />
          <circle cx="4" cy="16" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'fibArc':
      return (
        <svg {...iconProps}>
          <path d="M4 16 A 6 6 0 0 1 16 16" />
          <path d="M6.5 16 A 3.5 3.5 0 0 1 13.5 16" opacity="0.7" />
          <circle cx="4" cy="16" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'fibSpiral':
      return (
        <svg {...iconProps}>
          <path d="M10 10 m-1.5 0 a1.5 1.5 0 1 1 3 0 a3 3 0 1 1 -6 0 a5 5 0 1 1 10 0 a7 7 0 1 1 -13 2.5" />
        </svg>
      );
    case 'fibWedge':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="17" y2="6" />
          <line x1="4" y1="16" x2="17" y2="15" />
          <line x1="4" y1="16" x2="17" y2="10.5" opacity="0.6" />
          <circle cx="4" cy="16" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'pitchfork':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="17" y2="5" />
          <line x1="4" y1="16" x2="17" y2="10" />
          <line x1="4" y1="16" x2="17" y2="15" />
          <circle cx="4" cy="16" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'schiffPitchfork':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="17" y2="6" />
          <line x1="4" y1="16" x2="17" y2="14" />
          <line x1="10.5" y1="11" x2="17" y2="10" strokeWidth="2" />
          <circle cx="4" cy="16" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'modifiedSchiffPitchfork':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="17" y2="6" />
          <line x1="4" y1="16" x2="17" y2="14" />
          <line x1="7" y1="13.5" x2="17" y2="10" strokeWidth="2" />
          <circle cx="4" cy="16" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'insidePitchfork':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="17" y2="6" />
          <line x1="4" y1="16" x2="17" y2="14" />
          <line x1="11" y1="10" x2="17" y2="10" strokeWidth="2" />
          <circle cx="10.5" cy="10" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'gannFan':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="17" y2="16" />
          <line x1="4" y1="16" x2="17" y2="11" opacity="0.8" />
          <line x1="4" y1="16" x2="17" y2="6" opacity="0.65" />
          <line x1="4" y1="16" x2="17" y2="3.5" />
          <circle cx="4" cy="16" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'gannSquare':
      return (
        <svg {...iconProps}>
          <rect x="3.5" y="3.5" width="13" height="13" />
          <line x1="10" y1="3.5" x2="10" y2="16.5" opacity="0.7" />
          <line x1="3.5" y1="10" x2="16.5" y2="10" opacity="0.7" />
          <line x1="3.5" y1="3.5" x2="16.5" y2="16.5" opacity="0.5" />
        </svg>
      );
    case 'gannBox':
      return (
        <svg {...iconProps}>
          <rect x="3.5" y="5" width="13" height="10" />
          <line x1="10" y1="5" x2="10" y2="15" opacity="0.7" />
          <line x1="3.5" y1="10" x2="16.5" y2="10" opacity="0.7" />
          <line x1="3.5" y1="5" x2="16.5" y2="15" opacity="0.5" />
          <line x1="3.5" y1="15" x2="16.5" y2="5" opacity="0.5" />
        </svg>
      );
    case 'headShoulders':
      return (
        <svg {...iconProps}>
          <polyline points="3,11 7,5 11,12 15,7 17,10" />
          <line x1="3" y1="15.5" x2="17" y2="15.5" strokeDasharray="2 2" opacity="0.6" />
        </svg>
      );
    case 'elliottImpulse':
      return (
        <svg {...iconProps}>
          <polyline points="3,15 6,10 8.5,12 11.5,7 14,9 17,4" />
        </svg>
      );
    case 'elliottCorrection':
      return (
        <svg {...iconProps}>
          <polyline points="3,5 8,12 11,8 17,14" />
        </svg>
      );
    case 'abcdPattern':
      return (
        <svg {...iconProps}>
          <polyline points="3,15 8,6 11,11 17,4" />
        </svg>
      );
    case 'xabcdPattern':
      return (
        <svg {...iconProps}>
          <polyline points="3,5 7,13 10,8 13,12 17,5" />
        </svg>
      );
    case 'threeDrives':
      return (
        <svg {...iconProps}>
          <polyline points="3,14 5.5,8 8,11 10.5,6 13,9 17,4" />
        </svg>
      );
    case 'rectangle':
      return (
        <svg {...iconProps}>
          <rect x="4" y="5" width="12" height="10" />
        </svg>
      );
    case 'longPosition':
      return (
        <svg {...iconProps}>
          <rect x="4" y="4" width="12" height="12" rx="1" />
          <line x1="10" y1="13.5" x2="10" y2="7" />
          <path d="M10 7 L7.5 9.5 M10 7 L12.5 9.5" />
        </svg>
      );
    case 'shortPosition':
      return (
        <svg {...iconProps}>
          <rect x="4" y="4" width="12" height="12" rx="1" />
          <line x1="10" y1="6.5" x2="10" y2="13" />
          <path d="M10 13 L7.5 10.5 M10 13 L12.5 10.5" />
        </svg>
      );
    case 'measure':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="10" x2="16" y2="10" />
          <line x1="4" y1="7" x2="4" y2="13" />
          <line x1="16" y1="7" x2="16" y2="13" />
        </svg>
      );
    case 'infoLine':
      return (
        <svg {...iconProps}>
          <line x1="3.5" y1="16.5" x2="16.5" y2="3.5" />
          <rect x="7.5" y="7" width="5" height="4" rx="0.5" />
        </svg>
      );
    case 'trendAngle':
      return (
        <svg {...iconProps}>
          <line x1="3.5" y1="16.5" x2="16.5" y2="6.5" />
          <line x1="3.5" y1="16.5" x2="10" y2="16.5" />
          <path d="M9.5 16.5 A6 6 0 0 1 8.3 12.9" />
        </svg>
      );
    case 'priceRange':
      return (
        <svg {...iconProps}>
          <line x1="10" y1="3.5" x2="10" y2="16.5" />
          <line x1="6.5" y1="3.5" x2="13.5" y2="3.5" />
          <line x1="6.5" y1="16.5" x2="13.5" y2="16.5" />
        </svg>
      );
    case 'dateRange':
      return (
        <svg {...iconProps}>
          <rect x="3.5" y="5" width="13" height="11" rx="1" />
          <line x1="3.5" y1="8.5" x2="16.5" y2="8.5" />
          <line x1="7" y1="3.5" x2="7" y2="6.5" />
          <line x1="13" y1="3.5" x2="13" y2="6.5" />
        </svg>
      );
    case 'datePriceRange':
      return (
        <svg {...iconProps}>
          <rect x="3.5" y="4" width="13" height="11" />
          <line x1="3.5" y1="9.5" x2="16.5" y2="9.5" />
          <line x1="14.5" y1="7.5" x2="16.5" y2="9.5" />
          <line x1="14.5" y1="11.5" x2="16.5" y2="9.5" />
          <line x1="10" y1="4" x2="10" y2="15" />
          <line x1="8" y1="13" x2="10" y2="15" />
          <line x1="12" y1="13" x2="10" y2="15" />
        </svg>
      );
    case 'ellipse':
      return (
        <svg {...iconProps}>
          <ellipse cx="10" cy="10" rx="7" ry="5" />
        </svg>
      );
    case 'triangle':
      return (
        <svg {...iconProps}>
          <path d="M10 4.5 L16.5 15.5 L3.5 15.5 Z" />
        </svg>
      );
    case 'arc':
      return (
        <svg {...iconProps}>
          <path d="M3.5 14.5 A 7.5 7.5 0 0 1 16.5 14.5" />
          <circle cx="3.5" cy="14.5" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="16.5" cy="14.5" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'curve':
      return (
        <svg {...iconProps}>
          <path d="M3 16 Q 10 3 17 14" />
          <circle cx="3" cy="16" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="17" cy="14" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'arrow':
      return (
        <svg {...iconProps}>
          <line x1="4" y1="16" x2="15" y2="5" />
          <path d="M15 5 L11 5.8 M15 5 L14.2 9" />
        </svg>
      );
    case 'path':
      return (
        <svg {...iconProps}>
          <path d="M3.5 16 L8 7.5 L12 12.5 L16.5 5" />
          <circle cx="3.5" cy="16" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="8" cy="7.5" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12.5" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="16.5" cy="5" r="1.3" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'pen':
      return (
        <svg {...iconProps}>
          <path d="M3 16 C 7 5, 13 17, 17 6" />
        </svg>
      );
  }
}

function MagnetIcon({ size = 20 }: { size?: number } = {}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M6 3h3v7a1 1 0 0 0 2 0V3h3v7a4 4 0 0 1-8 0V3z" />
    </svg>
  );
}

/** Pencil + lock (Keep drawing / Stay-in-drawing-mode toggle,
 *  Phase A P1). No existing icon fits, so a small lock badge is
 *  drawn over a diagonal pencil, same 20x20 stroke style. */
function KeepDrawingIcon({ size = 20 }: { size?: number } = {}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.5 3.5l3 3L9 14H6v-3l7.5-7.5z" />
      <path d="M11.5 5.5l3 3" />
      <rect
        x="12"
        y="13"
        width="6"
        height="5"
        rx="1"
        fill="currentColor"
        stroke="none"
      />
      <path d="M13.5 13v-1a1.5 1.5 0 0 1 3 0V13" />
    </svg>
  );
}

function ClearIcon({ size = 20 }: { size?: number } = {}) {
  return (
    <svg {...ICON_PROPS} width={size} height={size}>
      <path d="M4 6h12" />
      <path d="M8 6V4h4v2" />
      <path d="M6.5 6l.8 11h5.4l.8-11" />
      <path d="M10 9.5v4.5M13.5 9.5v4.5" />
    </svg>
  );
}

/** Eye with a slash (Stage C: Hide all drawings toggle). Same
 *  20x20 stroke style as the other bar icons. */
function HideAllIcon({ size = 20 }: { size?: number } = {}) {
  return (
    <svg {...ICON_PROPS} width={size} height={size}>
      <path d="M2 10s3.2-5.5 8-5.5c1.9 0 3.5.7 4.8 1.6" />
      <path d="M18 10s-3.2 5.5-8 5.5c-1.9 0-3.5-.7-4.8-1.6" />
      <circle cx="10" cy="10" r="2.4" />
      <path d="M3.5 3.5l13 13" />
    </svg>
  );
}

/** Padlock (Stage C: Lock all drawings toggle). Same 20x20 stroke
 *  style as the other bar icons. */
function LockAllIcon({ size = 20 }: { size?: number } = {}) {
  return (
    <svg {...ICON_PROPS} width={size} height={size}>
      <rect x="4.5" y="9" width="11" height="7.5" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </svg>
  );
}

/** Curved undo arrow (undo buttons, TV f_001). */
function UndoIcon({ size = 18 }: { size?: number } = {}) {
  return (
    <svg {...ICON_PROPS} width={size} height={size}>
      <path d="M7.5 4.5 L3.5 8.5 L7.5 12.5" />
      <path d="M3.5 8.5 H12 a4.5 4.5 0 0 1 0 9 H9" />
    </svg>
  );
}

/** Curved redo arrow (mirror of UndoIcon), mobile bar in-bar redo. */
function RedoIcon() {
  return (
    <svg {...ICON_PROPS} width={18} height={18}>
      <path d="M12.5 4.5 L16.5 8.5 L12.5 12.5" />
      <path d="M16.5 8.5 H8 a4.5 4.5 0 0 0 0 9 H11" />
    </svg>
  );
}

/** Horizontal "⋯" (opens the full tool list on mobile). */
function DotsIcon() {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="4" cy="10" r="1.6" />
      <circle cx="10" cy="10" r="1.6" />
      <circle cx="16" cy="10" r="1.6" />
    </svg>
  );
}

/** 6-dot grip handle (drags the floating tools bar on mobile). */
function GripIcon() {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="7" cy="5" r="1.5" />
      <circle cx="13" cy="5" r="1.5" />
      <circle cx="7" cy="10" r="1.5" />
      <circle cx="13" cy="10" r="1.5" />
      <circle cx="7" cy="15" r="1.5" />
      <circle cx="13" cy="15" r="1.5" />
    </svg>
  );
}

/** Mobile compact bar: tools shown when nothing is starred yet. */
const DEFAULT_COMPACT_TOOLS: DrawingTool[] = [
  'segment',
  'horizontalStraightLine',
  'rectangle',
];

/** Floating tools bar position (mobile), persisted in localStorage. */
const FLOATING_TOOLS_POS_KEY = 'ptt:mobile-tools-pos';
/** Bar width (px) and the bottom clearance (px) the drag clamp keeps
 *  free so the bar can never cover the bottom capsule bar. The
 *  clearance applies to the bar's BOTTOM edge — see clampFloatPos,
 *  which subtracts the measured bar height.
 *  (2026-12-11 fix: was 200, based on a stale "bottom bar + mini
 *  quote bar + bottom nav ≈ 190px". The mini quote bar + bottom nav
 *  are NEVER on the chart tab since 2026-12-05 — only the
 *  MobileBottomBar capsule row is. Probe-measured on 390×844:
 *  bottom bar is 82px tall at safe-area 0 (top y=762), and
 *  ~112px with a 34px iPhone home-indicator safe area
 *  (10px pt + 48px capsule/buttons + max(24px, safe+20px)
 *  padding). 120 = 112 + 8px margin, so the bar can be dragged
 *  down to just above the capsule instead of stopping 200px
 *  short — that 200px wall was the "air wall" Ryan reported.) */
const FLOAT_W = 40;
const FLOAT_BOTTOM_CLEAR = 120;
/** Pre-measure bar-height estimate (px) for the clamp before the
 *  first render measures the real height: grip + cursor + 3 default
 *  tools + magnet + hide/lock/clear + undo/redo + ⋯ ≈ 500px. The
 *  post-mount re-clamp effect corrects it with the real height. */
const FLOAT_BAR_HEIGHT_ESTIMATE = 500;
/** Whole-bar drag (2026-12-03): the floating bars drag from anywhere
 *  on the body, not just the grip. A press only becomes a drag after
 *  the pointer moves past this threshold, so plain taps still reach
 *  the buttons as clicks (pointer capture is delayed until then). */
const FLOAT_DRAG_THRESHOLD_PX = 6;

function loadFloatingToolsPos(): { x: number; y: number } | null {
  try {
    const raw = window.localStorage.getItem(FLOATING_TOOLS_POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof p.x !== 'number' || typeof p.y !== 'number') return null;
    return { x: p.x, y: p.y };
  } catch {
    return null;
  }
}

function saveFloatingToolsPos(p: { x: number; y: number }): void {
  try {
    window.localStorage.setItem(FLOATING_TOOLS_POS_KEY, JSON.stringify(p));
  } catch {
    // Storage full / unavailable — non-fatal.
  }
}

/** Desktop floating favorites bar (TV bottom bar, Ryan 2026-12-09):
 *  horizontal, draggable, bottom area, coexists with the fixed
 *  left rail. Position + visibility persist in localStorage
 *  (local only — not synced; the old Batch-2-deleted desktop
 *  position key is not reused). */
const DESK_FAV_POS_KEY = 'ptt:desktop-favorites-pos';
const DESK_FAV_VISIBLE_KEY = 'ptt:desktop-favorites-visible';

function loadDeskFavPos(): { x: number; y: number } | null {
  try {
    const raw = window.localStorage.getItem(DESK_FAV_POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof p.x !== 'number' || typeof p.y !== 'number') return null;
    return { x: p.x, y: p.y };
  } catch {
    return null;
  }
}

function saveDeskFavPos(p: { x: number; y: number }): void {
  try {
    window.localStorage.setItem(DESK_FAV_POS_KEY, JSON.stringify(p));
  } catch {
    // Storage full / unavailable — non-fatal.
  }
}

function loadDeskFavVisible(): boolean {
  try {
    return window.localStorage.getItem(DESK_FAV_VISIBLE_KEY) !== '0';
  } catch {
    return true;
  }
}

function saveDeskFavVisible(v: boolean): void {
  try {
    window.localStorage.setItem(DESK_FAV_VISIBLE_KEY, v ? '1' : '0');
  } catch {
    // Storage full / unavailable — non-fatal.
  }
}

/** Clamp the desktop favorites bar into the viewport. Width/height
 *  aware (0 = not measured yet → the 360×40 estimate). Returns the
 *  same object when nothing changed, so re-clamp effects never
 *  loop. */
function clampDeskFavPos(
  p: { x: number; y: number },
  barW = 0,
  barH = 0,
): { x: number; y: number } {
  const w = barW > 0 ? barW : 360;
  const h = barH > 0 ? barH : 40;
  const next = {
    x: Math.min(Math.max(0, p.x), Math.max(0, window.innerWidth - w)),
    y: Math.min(Math.max(0, p.y), Math.max(0, window.innerHeight - h - 8)),
  };
  return next.x === p.x && next.y === p.y ? p : next;
}

/** Clamp a floating-bar position into the viewport (keeps the bar
 *  fully visible and clear of the bottom stack). Height-aware
 *  (2026-12-04 fix: the old clamp only limited the bar's TOP to
 *  innerHeight − 140, so a ~500px bar hung over the bottom bar and
 *  covered the symbol pill's first characters — Ryan's screenshot
 *  showed "8027" as "027"). barH is the measured bar height
 *  (0 = not measured yet → the 500px estimate). Returns the same
 *  object when nothing changed, so re-clamp effects never loop. */
function clampFloatPos(
  p: { x: number; y: number },
  barH = 0,
): {
  x: number;
  y: number;
} {
  const h = barH > 0 ? barH : FLOAT_BAR_HEIGHT_ESTIMATE;
  const next = {
    x: Math.min(Math.max(0, p.x), Math.max(0, window.innerWidth - FLOAT_W)),
    y: Math.min(
      Math.max(0, p.y),
      Math.max(0, window.innerHeight - FLOAT_BOTTOM_CLEAR - h),
    ),
  };
  return next.x === p.x && next.y === p.y ? p : next;
}

/** Group order for favorites: group order, then tool order within
 *  the group. Used only by the one-time order migration in
 *  loadFavoriteTools now — the bars display the stored order
 *  (favorites-bar-reorder, 2026-12-10). */
function sortToolsByGroup(ids: DrawingTool[]): DrawingTool[] {
  const order = new Map<DrawingTool, [number, number]>();
  TOOL_GROUPS.forEach((g, gi) =>
    g.ids.forEach((id, ii) => order.set(id, [gi, ii])),
  );
  return [...ids].sort((a, b) => {
    const [ga, ia] = order.get(a) ?? [999, 999];
    const [gb, ib] = order.get(b) ?? [999, 999];
    return ga - gb || ia - ib;
  });
}

/**
 * Double-click pick state (TV Parity Phase A P1, shared by the
 * mobile sheet and the desktop panel). The first click arms the
 * tool single and leaves the panel/sheet open for a 300ms window
 * (report §8: 300ms double-click window); the click handler must
 * tell a second click on the same card apart from a fresh pick, so
 * the second click never runs the single-click path (which would
 * toggle the just-armed tool off) and never falls through to the
 * chart. onDoubleClick arms continuous and closes at once.
 * The timer is cleared whenever the panel/sheet closes another way
 * (backdrop / Esc / resize / X) and on unmount.
 */
function usePendingPick() {
  const pendingRef = useRef<{
    id: DrawingTool;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const clearPending = useCallback(() => {
    const p = pendingRef.current;
    if (p) {
      clearTimeout(p.timer);
      pendingRef.current = null;
    }
  }, []);
  // Unmount cleanup: a pending close timer must not fire after the
  // panel/sheet is gone.
  useEffect(() => clearPending, [clearPending]);
  return { pendingRef, clearPending };
}

/**
 * Mobile bottom sheet with the full tool list (all 10 groups), each
 * tool with its favorite star — same state and toggles as the desktop
 * flyouts. Picking a tool arms it and closes the sheet.
 */
/** TV-style sheet tabs (f_003 / f_004): 7 tabs, ids derived from
 *  TOOL_GROUPS by title so the mapping can never drift from the
 *  toolbar groups. TOOL_GROUPS itself is untouched. */
const SHEET_TAB_DEFS: Array<{ id: string; label: string; titles: string[] }> = [
  { id: 'favorites', label: '收藏', titles: [] },
  { id: 'trend', label: '趨勢線工具', titles: ['趨勢線'] },
  { id: 'fib-gann', label: '江恩和斐波那契', titles: ['斐波那契／江恩'] },
  { id: 'patterns', label: '形態', titles: ['形態'] },
  { id: 'forecast', label: '預測和測量', titles: ['預測和測量'] },
  { id: 'geometry', label: '幾何形狀', titles: ['幾何形狀'] },
  { id: 'annotation', label: '註解', titles: ['文字和註解'] },
];

function sheetTabToolIds(tabId: string, favorites: DrawingTool[]): DrawingTool[] {
  if (tabId === 'favorites') return favorites;
  const def = SHEET_TAB_DEFS.find((t) => t.id === tabId);
  if (!def) return [];
  return TOOL_GROUPS.filter((g) => def.titles.includes(g.title)).flatMap((g) => g.ids);
}

/**
 * Mobile bottom sheet with the full tool list, TV-style (f_003):
 * centered 「繪圖」 title + round X, search bar, horizontally
 * scrollable category tabs, 3-column grid of dark cards (icon +
 * label, orange star top-right when starred). Picking a card arms
 * the tool and closes the sheet; the star only toggles favorite
 * (writes ptt:favorite-tools, never arms a tool).
 */
function FullToolsSheet({
  favorites,
  activeTool,
  onSelect,
  onToggleFavorite,
  onClose,
}: {
  favorites: DrawingTool[];
  activeTool: DrawingTool | null;
  onSelect: (tool: DrawingTool, continuous: boolean) => void;
  onToggleFavorite: (tool: DrawingTool) => void;
  onClose: () => void;
}) {
  const [tabId, setTabId] = useState<string>(() =>
    favorites.length > 0 ? 'favorites' : 'trend',
  );
  const [query, setQuery] = useState('');
  // Phase A P1 double-click: the sheet owns closing (onSelect only
  // arms — the parent no longer closes on every pick), so the first
  // click can arm single while the sheet stays open for the
  // double-click window.
  const { pendingRef, clearPending } = usePendingPick();
  const closeSheet = useCallback(() => {
    clearPending();
    onClose();
  }, [clearPending, onClose]);
  /** First click arms single and starts the 300ms double-click
   *  window (sheet closes when it expires); a second click on the
   *  same card inside the window is skipped here and handled by
   *  onDoubleClick; a click on another card arms it single and
   *  closes at once; Shift+click arms continuous and closes. */
  const handleCardClick = (id: DrawingTool, shiftKey: boolean) => {
    if (shiftKey) {
      clearPending();
      onSelect(id, true);
      onClose();
      return;
    }
    const p = pendingRef.current;
    // Second click on the same card inside the 300ms window (the
    // pending entry only exists inside the window — the timer
    // clears it on expiry): skip the single-click path; the
    // dblclick handler arms continuous.
    if (p && p.id === id) return;
    if (p) {
      clearPending();
      onSelect(id, false);
      onClose();
      return;
    }
    onSelect(id, false);
    const timer = setTimeout(() => {
      pendingRef.current = null;
      onClose();
    }, 300);
    pendingRef.current = { id, timer };
  };
  const handleCardDoubleClick = (id: DrawingTool) => {
    clearPending();
    onSelect(id, true);
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSheet();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeSheet]);
  const q = query.trim().toLowerCase();
  // Searching overrides the active tab: match label or tool id.
  const visibleIds: DrawingTool[] =
    q === ''
      ? sheetTabToolIds(tabId, favorites)
      : DRAWING_TOOLS.filter(
          (t) =>
            !TOOLBAR_HIDDEN_TOOLS.has(t.id) &&
            (t.label.toLowerCase().includes(q) || t.id.toLowerCase().includes(q)),
        ).map((t) => t.id);
  return createPortal(
    <div
      className="fixed inset-0 z-50 md:hidden"
      role="dialog"
      aria-label="繪圖"
      data-testid="drawing-sheet"
    >
      <div
        className="absolute inset-0 bg-black/60"
        onClick={closeSheet}
        aria-hidden="true"
      />
      <div className="absolute bottom-0 left-0 right-0 flex max-h-[85vh] flex-col rounded-t-2xl border-t border-tv-border bg-tv-app/80 px-4 pb-6 pt-2 backdrop-blur-xl">
        <div className="relative flex shrink-0 items-center justify-center py-2">
          <span className="text-[15px] font-semibold text-tv-text-strong">繪圖</span>
          <button
            onClick={closeSheet}
            aria-label="關閉"
            data-testid="drawing-sheet-close"
            className="absolute right-0 flex h-8 w-8 items-center justify-center rounded-full bg-tv-active text-tv-text-2 hover:text-tv-text-strong"
          >
            ✕
          </button>
        </div>
        <div className="relative mb-2 shrink-0">
          <span
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tv-muted"
            aria-hidden="true"
          >
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <circle cx="9" cy="9" r="5.5" />
              <line x1="13.5" y1="13.5" x2="17" y2="17" />
            </svg>
          </span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜尋"
            aria-label="搜尋繪圖工具"
            data-testid="drawing-sheet-search"
            className="h-10 w-full rounded-full border border-tv-border bg-tv-app pl-9 pr-3 text-[16px] text-tv-text-strong placeholder:text-tv-muted outline-none focus:border-[#2962ff]"
          />
        </div>
        <div
          role="tablist"
          aria-label="繪圖工具分類"
          className="mb-3 flex shrink-0 gap-1 overflow-x-auto"
          style={{ scrollbarWidth: 'none' }}
        >
          {SHEET_TAB_DEFS.map((tab) => {
            const active = q === '' && tabId === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={active}
                data-testid={`drawing-sheet-tab-${tab.id}`}
                onClick={() => {
                  setTabId(tab.id);
                  setQuery('');
                }}
                className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] ${
                  active
                    ? 'bg-tv-active font-medium text-tv-text-strong'
                    : 'text-tv-muted hover:text-tv-text'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {visibleIds.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-tv-muted">
              {q !== ''
                ? `找不到符合「${query.trim()}」的工具`
                : tabId === 'favorites'
                  ? '尚未收藏，點卡片右上角的星號收藏'
                  : '此分類沒有工具'}
            </div>
          ) : (
            <div
              className="grid grid-cols-3 gap-2"
              data-testid="drawing-sheet-grid"
            >
              {visibleIds.map((id) => {
                const tool = TOOL_BY_ID.get(id);
                if (!tool) return null;
                const active = activeTool === id;
                const isFavorite = favorites.includes(id);
                return (
                  <div
                    key={id}
                    className={`relative rounded-lg border ${
                      active
                        ? 'border-[#2962ff] bg-tv-active'
                        : 'border-tv-border bg-tv-app'
                    }`}
                  >
                    <button
                      onClick={(e) => handleCardClick(id, e.shiftKey)}
                      onDoubleClick={() => handleCardDoubleClick(id)}
                      data-testid={`drawing-sheet-card-${id}`}
                      aria-label={tool.label}
                      title={`${tool.label}（雙擊或 Shift+點選：連續繪製${hotkeySuffix(id)}）`}
                      className="flex w-full flex-col items-center gap-1.5 px-1 py-3 text-tv-text"
                    >
                      <span className="flex h-6 w-6 items-center justify-center">
                        <ToolIcon tool={id} />
                      </span>
                      <span className="text-center text-[12px] leading-tight">
                        {tool.label}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={
                        isFavorite
                          ? `取消收藏 ${tool.label}`
                          : `收藏 ${tool.label}`
                      }
                      aria-pressed={isFavorite}
                      title={
                        isFavorite
                          ? `取消收藏 ${tool.label}`
                          : `收藏 ${tool.label}`
                      }
                      data-testid={`drawing-sheet-star-${id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(id);
                      }}
                      className={`absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded hover:bg-tv-active ${
                        isFavorite
                          ? 'text-[#ff9800]'
                          : 'text-tv-muted hover:text-tv-text-strong'
                      }`}
                    >
                      <StarIcon filled={isFavorite} size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Desktop rail group flyout (TV UI parity batch 2, item 4): the
 * small flyout at the rail's right for one tool group — title +
 * one row per tool (icon + label, star top-right toggles favorite),
 * no tabs, no search (a group has at most 6 tools). Fixed-position
 * portal anchored to the group button's rect (anchorLeft/anchorTop
 * from the button, clamped into the viewport once the height is
 * known). Closes on the backdrop press, Esc, resize, or a tool
 * pick: a single pick arms and closes 300ms later (the
 * double-click window, Phase A P1), a double-click / Shift+click
 * arms continuous and closes at once. Replaces the 380px
 * DesktopToolsPanel.
 */
function GroupFlyout({
  groupIndex,
  group,
  favorites,
  activeTool,
  onSelect,
  onToggleFavorite,
  onClose,
  anchorLeft,
  anchorTop,
}: {
  groupIndex: number;
  group: {
    title: string;
    ids: DrawingTool[];
    sections?: Array<{ label: string; ids: DrawingTool[] }>;
  };
  favorites: DrawingTool[];
  activeTool: DrawingTool | null;
  onSelect: (tool: DrawingTool, continuous: boolean) => void;
  onToggleFavorite: (tool: DrawingTool) => void;
  onClose: () => void;
  anchorLeft: number;
  anchorTop: number;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(anchorTop);
  // Phase A P1 double-click: the flyout owns closing (onSelect only
  // arms), so the first click can arm single while the flyout stays
  // open for the double-click window instead of the second click
  // falling through to the chart and dropping point 1 (audit R1).
  const { pendingRef, clearPending } = usePendingPick();
  const closeFlyout = useCallback(() => {
    clearPending();
    onClose();
  }, [clearPending, onClose]);
  /** First click arms single and starts the 300ms double-click
   *  window (flyout closes when it expires); a second click on the
   *  same row inside the window is skipped here and handled by
   *  onDoubleClick; a click on another row arms it single and
   *  closes at once; Shift+click arms continuous and closes. */
  const handleRowClick = (id: DrawingTool, shiftKey: boolean) => {
    if (shiftKey) {
      clearPending();
      onSelect(id, true);
      onClose();
      return;
    }
    const p = pendingRef.current;
    // Second click on the same row inside the 300ms window (the
    // pending entry only exists inside the window — the timer
    // clears it on expiry): skip the single-click path; the
    // dblclick handler arms continuous.
    if (p && p.id === id) return;
    if (p) {
      clearPending();
      onSelect(id, false);
      onClose();
      return;
    }
    onSelect(id, false);
    const timer = setTimeout(() => {
      pendingRef.current = null;
      onClose();
    }, 300);
    pendingRef.current = { id, timer };
  };
  const handleRowDoubleClick = (id: DrawingTool) => {
    clearPending();
    onSelect(id, true);
    onClose();
  };

  /** One flyout row: icon + label + active ✓, star toggle on the
   *  right (TV style — the star favorites the tool into the bottom
   *  floating favorites bar). Shared by the flat list and the
   *  sectioned list below. */
  const renderFlyoutRow = (id: DrawingTool) => {
    const tool = TOOL_BY_ID.get(id);
    if (!tool) return null;
    const active = activeTool === id;
    const isFavorite = favorites.includes(id);
    return (
      <div
        key={id}
        className={`relative rounded-sm ${active ? 'bg-tv-active' : ''}`}
      >
        <button
          role="menuitemradio"
          aria-checked={active}
          onClick={(e) => handleRowClick(id, e.shiftKey)}
          onDoubleClick={() => handleRowDoubleClick(id)}
          data-testid={`desktop-rail-group-tool-${id}`}
          aria-label={tool.label}
          title={`${tool.label}（雙擊或 Shift+點選：連續繪製${hotkeySuffix(id)}）`}
          className={`flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated ${
            active ? 'text-[#2962ff]' : 'text-tv-text'
          }`}
        >
          <span className="flex h-5 w-5 shrink-0 items-center justify-center">
            <ToolIcon tool={id} />
          </span>
          <span className="flex-1">{tool.label}</span>
          {active && <span aria-hidden="true">✓</span>}
        </button>
        <button
          type="button"
          aria-label={
            isFavorite ? `取消收藏 ${tool.label}` : `收藏 ${tool.label}`
          }
          aria-pressed={isFavorite}
          title={
            isFavorite ? `取消收藏 ${tool.label}` : `收藏 ${tool.label}`
          }
          data-testid={`desktop-rail-group-star-${id}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(id);
          }}
          className={`absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded hover:bg-tv-elevated ${
            isFavorite
              ? 'text-tv-star'
              : 'text-tv-muted hover:text-tv-text-strong'
          }`}
        >
          <StarIcon filled={isFavorite} size={13} />
        </button>
      </div>
    );
  };

  // Clamp the flyout inside the viewport once its height is known
  // (same pattern as the old DesktopToolsPanel).
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const h = el.offsetHeight;
    const maxTop = window.innerHeight - h - 8;
    setTop(Math.max(8, Math.min(anchorTop, maxTop)));
  }, [anchorTop]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeFlyout();
    };
    const onResize = () => closeFlyout();
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [closeFlyout]);

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-40 bg-black/40"
        onClick={closeFlyout}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="menu"
        aria-label={group.title}
        data-testid={`desktop-rail-group-flyout-${groupIndex}`}
        className="fixed z-50 w-56 overflow-y-auto rounded-md border border-tv-border bg-tv-panel/95 shadow-tv-menu backdrop-blur-xl"
        style={{ left: anchorLeft, top, maxHeight: 'calc(100vh - 16px)' }}
      >
        <div className="border-b border-tv-border px-3 py-2 text-[13px] font-medium text-tv-text-strong">
          {group.title}
        </div>
        <div className="p-1">
          {group.sections
            ? group.sections.map((section) => (
                <div key={section.label}>
                  <div className="px-3 pb-1 pt-2 text-[11px] font-medium text-tv-muted">
                    {section.label}
                  </div>
                  {section.ids.map((id) => renderFlyoutRow(id))}
                </div>
              ))
            : group.ids.map((id) => renderFlyoutRow(id))}
        </div>
      </div>
    </>,
    document.body,
  );
}

/** Star for the favorites button / flyout favorite toggles. */
function StarIcon({ filled, size = 14 }: { filled: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 2.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L10 15.9l-5.2 2.7 1-5.8L1.5 8.7l5.9-.9z" />
    </svg>
  );
}

/** Narrow (40px) variant for the mobile floating bar (TV f_001). */
const FLOAT_BUTTON_BASE =
  'relative flex h-8 w-8 shrink-0 items-center justify-center rounded text-tv-text-2 hover:bg-tv-active hover:text-tv-text-strong disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-tv-text-2';

/** Desktop left rail variant (Ryan 2026-12-10: enlarge the rail):
 *  40px buttons with 24px icons, vs the 32px / 20px floating bars.
 *  Rail-only — the mobile bar, desktop favorites bar and flyout
 *  rows keep FLOAT_BUTTON_BASE / 20px icons. */
const RAIL_BUTTON_BASE =
  'relative flex h-10 w-10 shrink-0 items-center justify-center rounded text-tv-text-2 hover:bg-tv-active hover:text-tv-text-strong disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-tv-text-2';

/** Left accent bar marking the active tool / cursor. Horizontal
 *  (desktop bar in horizontal mode): a top bar instead. */
function ActiveBar({ horizontal = false }: { horizontal?: boolean }) {
  return (
    <span
      className={
        horizontal
          ? 'absolute left-1.5 right-1.5 top-0 h-[2px] rounded-full bg-tv-accent'
          : 'absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-tv-accent'
      }
      aria-hidden="true"
    />
  );
}

export default function DrawingBar({
  activeTool,
  onToolChange,
  cursorMode,
  onCursorModeChange,
  globalDrawing,
  onToggleHideAll,
  onToggleLockAll,
  onClearScope,
  getClearCounts,
  sheetOpen: sheetOpenProp,
  onSheetOpenChange,
  onUndo,
  canUndo,
  onRedo,
  canRedo,
  keepDrawing = false,
  onToggleKeepDrawing,
}: DrawingBarProps) {
  const [magnet, setMagnet] = useState<MagnetMode>(() => getMagnetMode());
  /** Starred tool ids, in starred order (persisted, ptt:favorite-tools). */
  const [favorites, setFavorites] = useState<DrawingTool[]>(() => loadFavoriteTools());
  /** Mobile: full tool list bottom sheet open. Controlled when
   *  sheetOpen is passed (page.tsx), uncontrolled otherwise. */
  const [internalSheetOpen, setInternalSheetOpen] = useState(false);
  const fullSheetOpen = sheetOpenProp ?? internalSheetOpen;
  const setFullSheetOpen = (open: boolean) => {
    if (sheetOpenProp === undefined) setInternalSheetOpen(open);
    onSheetOpenChange?.(open);
  };
  /** Stage B (parity pass): cursor-group flyout open. One state
   *  for both floating bars (only one is visible at a time). */
  const [cursorFlyoutOpen, setCursorFlyoutOpen] = useState(false);
  /** Stage C (parity pass): clear flyout open. One state for both
   *  floating bars (only one is visible at a time). */
  const [clearFlyoutOpen, setClearFlyoutOpen] = useState(false);
  /** Cursor button: exits drawing mode (the historical contract)
   *  and toggles the flyout. */
  const toggleCursorFlyout = () => {
    if (activeTool !== null) onToolChange(null, false);
    setCursorFlyoutOpen((v) => !v);
  };
  /** Flyout pick: apply the mode, exit drawing mode, close. */
  const pickCursorMode = (mode: CursorMode) => {
    onCursorModeChange(mode);
    if (activeTool !== null) onToolChange(null, false);
    setCursorFlyoutOpen(false);
  };
  const cursorLabel =
    CURSOR_MODES.find((m) => m.id === cursorMode)?.label ?? '游標';
  /** Mobile floating tools bar position (viewport px). Null until
   *  mounted: the default (right edge, ~35% down) needs the
   *  viewport size, and the page is prerendered — a window read
   *  during render breaks the build and would hydrate-mismatch.
   *  Same one-time mount-sync pattern as the debug-touch overlay. */
  const [floatPos, setFloatPos] = useState<{ x: number; y: number } | null>(
    null,
  );
  const floatPosRef = useRef<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const floatDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    /** True once the pointer moved past the drag threshold (the drag
     *  started and the bar captured the pointer). False = still a
     *  possible tap; the press must not disturb button clicks. */
    started: boolean;
  } | null>(null);
  const floatBarRef = useRef<HTMLDivElement | null>(null);

  /** Desktop floating favorites bar (TV bottom bar, Ryan 2026-12-09):
   *  horizontal row of the starred tools, draggable, bottom area.
   *  Same mount-gate pattern as the mobile bar (position null
   *  until mounted — the default needs the viewport size). */
  const [deskFavPos, setDeskFavPos] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const deskFavPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const deskFavDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    started: boolean;
  } | null>(null);
  const deskFavBarRef = useRef<HTMLDivElement | null>(null);
  /** Whether a saved position existed on mount (if not, the bar
   *  is centered once with its measured width — the mount default
   *  uses a 360px estimate, but 3 default tools are only ~150px
   *  wide and would sit left of center). */
  const deskFavSavedRef = useRef(false);
  const deskFavCenteredRef = useRef(false);
  /** Whether the desktop favorites bar is shown (rail star button
   *  toggles it, TV 「顯示常用繪圖工具列」; persisted, default on). */
  const [deskFavVisible, setDeskFavVisible] = useState(true);
  const toggleDeskFavVisible = () => {
    setDeskFavVisible((v) => {
      saveDeskFavVisible(!v);
      return !v;
    });
  };

  /** Desktop rail mount gate: the rail renders only after mount,
   *  with a static 40px placeholder reserving its space until
   *  then. The rail's buttons depend on localStorage (favorites /
   *  last-used / magnet), which the server cannot know — rendering
   *  them during SSR would hydrate-mismatch on every reload with
   *  persisted state (React error #418, verified against the old
   *  tree: its mount-gated floating bar had zero such errors).
   *  The placeholder keeps the chart at x=40 from the first paint,
   *  so nothing shifts when the rail pops in (same pattern as the
   *  mobile bar's floatPos mount gate). */
  const [railMounted, setRailMounted] = useState(false);
  /* eslint-disable react-hooks/set-state-in-effect -- one-time mount
     sync (external system: hydration boundary); see above. */
  useEffect(() => {
    setRailMounted(true);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */
  /** Per-group last-used tool (TV UI parity batch 2, item 4): what
   *  each desktop rail group button shows. The lazy initializer is
   *  safe (loadLastUsedTools try/catches the missing window on the
   *  server, same as loadFavoriteTools); its value only reaches the
   *  DOM after the rail mount gate above, so it cannot
   *  hydrate-mismatch. Updated whenever any tool is armed (see the
   *  activeTool effect below), so bar picks, flyout picks and
   *  hotkeys all keep the group icons current. */
  const [lastUsed, setLastUsed] = useState<LastUsedTools>(() =>
    loadLastUsedTools(),
  );
  const recordLastUsed = useCallback((tool: DrawingTool) => {
    const gi = TOOL_GROUPS.findIndex((g) => g.ids.includes(tool));
    if (gi < 0) return;
    setLastUsed((prev) => {
      if (prev[gi] === tool) return prev;
      const next = { ...prev, [gi]: tool };
      saveLastUsedTools(next);
      return next;
    });
  }, []);
  // Any arming (rail button, group flyout, favorite, hotkey,
  // context menu) makes the tool its group's last-used, so the
  // group button shows it next time. Disarming (null) records
  // nothing. recordLastUsed returns the previous state unchanged
  // when the value is already current, so this never loops.
  /* eslint-disable react-hooks/set-state-in-effect -- syncing the
     persisted last-used map when the page-owned activeTool prop
     (an external system from this component's view) changes;
     the setter is a no-op when the value is already current. */
  useEffect(() => {
    if (activeTool !== null) recordLastUsed(activeTool);
  }, [activeTool, recordLastUsed]);
  /* eslint-enable react-hooks/set-state-in-effect */
  /** Desktop rail group flyout open: which group + the anchor rect
   *  (viewport px) of its button, for the fixed-position portal.
   *  Null = closed. Scrolling the rail's middle section closes it
   *  (the anchor would go stale). */
  const [openGroup, setOpenGroup] = useState<{
    gi: number;
    left: number;
    top: number;
  } | null>(null);
  const closeGroupFlyout = useCallback(() => setOpenGroup(null), []);
  const toggleGroupFlyout = (
    gi: number,
    anchor: { left: number; top: number },
  ) => {
    setOpenGroup((prev) =>
      prev !== null && prev.gi === gi
        ? null
        : { gi, left: anchor.left, top: anchor.top },
    );
    // Opening a group flyout closes the cursor / clear flyouts
    // (only one flyout at a time, same as before).
    setCursorFlyoutOpen(false);
    setClearFlyoutOpen(false);
  };

  // Position the floating bar on mount (saved position, else the
  // LEFT-edge default), clamped into the viewport; keep it inside
  // on resize / rotation. Left edge by default because the price
  // axis occupies the right edge — a bar parked over the axis
  // intercepts axis drags (item 7 cause 1: the bar covered the
  // middle of the axis). A stored position is still honoured.
  /* eslint-disable react-hooks/set-state-in-effect -- one-time mount
     sync from localStorage + viewport size (external systems); a
     lazy initializer would read window during SSR and mismatch
     hydration (same as the debug-touch overlay). */
  useEffect(() => {
    const initial = clampFloatPos(
      loadFloatingToolsPos() ?? {
        x: 8,
        y: Math.round(window.innerHeight * 0.35),
      },
    );
    floatPosRef.current = initial;
    setFloatPos(initial);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Desktop favorites bar: position (saved, else bottom-center)
  // + visibility, loaded once on mount (same mount-sync pattern
  // as the mobile bar — a lazy initializer would read window
  // during SSR and mismatch hydration).
  /* eslint-disable react-hooks/set-state-in-effect -- one-time mount
     sync from localStorage + viewport size (external systems). */
  useEffect(() => {
    setDeskFavVisible(loadDeskFavVisible());
    const saved = loadDeskFavPos();
    deskFavSavedRef.current = saved !== null;
    const initial = clampDeskFavPos(
      saved ?? {
        x: Math.round(window.innerWidth / 2 - 180),
        y: Math.round(window.innerHeight - 150),
      },
    );
    deskFavPosRef.current = initial;
    setDeskFavPos(initial);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  // First render with a default (unsaved) position: center the bar
  // horizontally with its measured width, once.
  useEffect(() => {
    if (!deskFavPos || deskFavSavedRef.current || deskFavCenteredRef.current)
      return;
    const barW = deskFavBarRef.current?.offsetWidth ?? 0;
    if (barW === 0) return;
    deskFavCenteredRef.current = true;
    const next = {
      x: Math.round((window.innerWidth - barW) / 2),
      y: deskFavPos.y,
    };
    deskFavPosRef.current = next;
    setDeskFavPos(next);
  }, [deskFavPos]);

  // Keep the desktop favorites bar inside the viewport on resize
  // / rotation, and re-clamp once its size is known (after the
  // first render) and whenever the favorites change (the bar grows
  // / shrinks with the tool count).
  useEffect(() => {
    const onResize = () =>
      setDeskFavPos((prev) =>
        prev
          ? clampDeskFavPos(
              prev,
              deskFavBarRef.current?.offsetWidth ?? 0,
              deskFavBarRef.current?.offsetHeight ?? 0,
            )
          : prev,
      );
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => {
    setDeskFavPos((prev) =>
      prev
        ? clampDeskFavPos(
            prev,
            deskFavBarRef.current?.offsetWidth ?? 0,
            deskFavBarRef.current?.offsetHeight ?? 0,
          )
        : prev,
    );
  }, [deskFavPos, favorites.length]);

  // Keep the floating bar inside the viewport on resize / rotation.
  useEffect(() => {
    const onResize = () =>
      setFloatPos((prev) =>
        prev
          ? clampFloatPos(prev, floatBarRef.current?.offsetHeight ?? 0)
          : prev,
      );
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Re-clamp the mobile bar once its height is known (after the
  // first render) and whenever the favorites change (the bar grows
  // / shrinks with the tool count). This also pulls up a stored
  // position that was saved too low before the height-aware clamp
  // (a too-low stored position is exactly what covered the symbol
  // pill on Ryan's phone). clampFloatPos returns the same object
  // when nothing changed, so this never loops.
  useEffect(() => {
    setFloatPos((prev) =>
      prev
        ? clampFloatPos(prev, floatBarRef.current?.offsetHeight ?? 0)
        : prev,
    );
  }, [floatPos, favorites.length]);

  // Cross-device sync live-apply: when the sync engine merges remote
  // favorites / toolbar positions into localStorage, re-read them.
  // Values are only applied when they actually changed (JSON
  // compare), and a bar being dragged right now is never moved —
  // the drag owns its position until release.
  useEffect(
    () =>
      addSyncAppliedListener((keys) => {
        if (keys.includes('favorites')) {
          const next = loadFavoriteTools();
          setFavorites((prev) =>
            JSON.stringify(prev) === JSON.stringify(next) ? prev : next,
          );
        }
        if (!keys.includes('toolbar')) return;
        if (floatDragRef.current === null) {
          const next = loadFloatingToolsPos();
          if (next !== null) {
            const clamped = clampFloatPos(
              next,
              floatBarRef.current?.offsetHeight ?? 0,
            );
            floatPosRef.current = clamped;
            setFloatPos((prev) =>
              prev !== null && prev.x === clamped.x && prev.y === clamped.y
                ? prev
                : clamped,
            );
          }
        }
      }),
    [],
  );

  /** Whole-bar drag (2026-12-03): the bar drags from anywhere on its
   *  body, not just the grip. Delayed capture + 6px threshold: the
   *  pointerdown only records the press (no capture, so a tap still
   *  reaches the buttons as a click); the drag starts — capture +
   *  position updates — once the pointer moves past the threshold.
   *  touch-action none on the bar keeps the drag from becoming a
   *  page scroll. Position persists on release, only if a drag
   *  started. */
  const onFloatBarPointerDown = (e: React.PointerEvent) => {
    floatDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: floatPosRef.current.x,
      origY: floatPosRef.current.y,
      started: false,
    };
  };
  const onFloatBarPointerMove = (e: React.PointerEvent) => {
    const d = floatDragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.started) {
      if (
        Math.hypot(e.clientX - d.startX, e.clientY - d.startY) <=
        FLOAT_DRAG_THRESHOLD_PX
      )
        return;
      const el = floatBarRef.current;
      if (el) {
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // Pointer already gone; the drag still tracks by pointerId.
        }
      }
      d.started = true;
    }
    const next = clampFloatPos(
      {
        x: d.origX + e.clientX - d.startX,
        y: d.origY + e.clientY - d.startY,
      },
      floatBarRef.current?.offsetHeight ?? 0,
    );
    floatPosRef.current = next;
    setFloatPos(next);
  };
  const onFloatBarPointerUp = (e: React.PointerEvent) => {
    const d = floatDragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    floatDragRef.current = null;
    if (!d.started) return; // Plain tap: the click goes to the button.
    saveFloatingToolsPos(floatPosRef.current);
  };

  /** Desktop favorites bar drag (same delayed-capture + 6px
   *  threshold pattern as the mobile bar: a press only becomes a
   *  drag past the threshold, so plain taps still reach the tool
   *  buttons as clicks). Position persists on release, only if a
   *  drag started. */
  const onDeskFavPointerDown = (e: React.PointerEvent) => {
    deskFavDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: deskFavPosRef.current.x,
      origY: deskFavPosRef.current.y,
      started: false,
    };
  };
  const onDeskFavPointerMove = (e: React.PointerEvent) => {
    const d = deskFavDragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.started) {
      if (
        Math.hypot(e.clientX - d.startX, e.clientY - d.startY) <=
        FLOAT_DRAG_THRESHOLD_PX
      )
        return;
      const el = deskFavBarRef.current;
      if (el) {
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // Pointer already gone; the drag still tracks by pointerId.
        }
      }
      d.started = true;
    }
    const next = clampDeskFavPos(
      {
        x: d.origX + e.clientX - d.startX,
        y: d.origY + e.clientY - d.startY,
      },
      deskFavBarRef.current?.offsetWidth ?? 0,
      deskFavBarRef.current?.offsetHeight ?? 0,
    );
    deskFavPosRef.current = next;
    setDeskFavPos(next);
  };
  const onDeskFavPointerUp = (e: React.PointerEvent) => {
    const d = deskFavDragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    deskFavDragRef.current = null;
    if (!d.started) return; // Plain tap: the click goes to the button.
    saveDeskFavPos(deskFavPosRef.current);
  };

  /** Compact-bar tools (both floating bars): the stored starred
   *  order — manual drag-reorders persist in `ptt:favorite-tools`
   *  and are the display order — or the 3 defaults when nothing
   *  is starred yet. */
  const compactTools =
    favorites.length > 0 ? favorites : DEFAULT_COMPACT_TOOLS;
  const cycleMagnet = () => {
    const next =
      MAGNET_ORDER[(MAGNET_ORDER.indexOf(magnet) + 1) % MAGNET_ORDER.length];
    setMagnet(next);
    saveMagnetMode(next);
  };

  const toggleFavorite = (id: DrawingTool) => {
    setFavorites((prev) => {
      const wasFavorite = prev.includes(id);
      const next = wasFavorite
        ? prev.filter((f) => f !== id)
        : [...prev, id];
      saveFavoriteTools(next);
      // Deletion propagation (2026-12-09): the sync merge is an
      // additive union, so unfavoriting must record a tombstone
      // or the server copy re-adds the tool on the next cycle.
      // Re-favoriting removes the id again — a favorite's id is
      // fixed, so its own tombstone would filter it out.
      // (Sync disabled 2026-12-09: tombstone is local-only for
      // now; kept so propagation works if sync is re-enabled.)
      if (wasFavorite) recordDeletedFavorite(id);
      else removeDeletedFavorite(id);
      return next;
    });
  };

  /** Last single (non-continuous) floating-bar pick: the second
   *  click of a double-click must not toggle the just-armed tool
   *  off before onDoubleClick arms it continuous (Phase A P1).
   *  The entry only exists inside the 300ms window (a timer
   *  clears it on expiry), so no timestamp is needed. Only set
   *  for single picks — a continuous pick leaves it alone, so a
   *  later deliberate toggle-off click is not eaten. */
  const lastPickRef = useRef<{
    id: DrawingTool;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);

  const handleSelect = (id: DrawingTool, continuous: boolean) => {
    const last = lastPickRef.current;
    if (!continuous && last !== null && last.id === id && activeTool === id) {
      // Second click of a double-click (before onDoubleClick fires):
      // skip the toggle-off; the dblclick handler arms continuous.
      return;
    }
    if (!continuous) {
      if (last !== null) clearTimeout(last.timer);
      lastPickRef.current = {
        id,
        timer: setTimeout(() => {
          lastPickRef.current = null;
        }, 300),
      };
    }
    if (!continuous && activeTool === id) {
      onToolChange(null, false);
    } else {
      onToolChange(id, continuous);
    }
  };

  /** Manual reorder of the floating favorites bars (Ryan
   *  2026-12-10): press a starred tool and drag it to a new slot;
   *  release commits the order to `ptt:favorite-tools` (the same
   *  key that stores the starred order, so it survives reload).
   *  Same delayed-capture + 6px threshold pattern as the bar
   *  drags: a press only becomes a reorder past the threshold, so
   *  plain taps still reach the button as a click and arm the
   *  tool. While dragging, the icon follows the pointer and a 2px
   *  accent line marks the drop slot. Only real favorites are
   *  reorderable — the 3 defaults (nothing starred yet) are not,
   *  because reordering them would have to star them implicitly.
   *  The bar-position drag never starts from a tool button (the
   *  button stops the press from reaching the bar), so dragging
   *  a tool reorders it and dragging the grip / gaps still moves
   *  the whole bar. */
  const [reorderDrag, setReorderDrag] = useState<{
    id: DrawingTool;
    fromIndex: number;
    dx: number;
    dy: number;
    dropIndex: number;
    dir: 'horizontal' | 'vertical';
  } | null>(null);
  const reorderRef = useRef<{
    pointerId: number;
    id: DrawingTool;
    fromIndex: number;
    startX: number;
    startY: number;
    started: boolean;
    dir: 'horizontal' | 'vertical';
    /** Slot centers (px, viewport) of the tool buttons in display
     *  order, cached at drag start — used to compute the drop
     *  slot. The dragged button's own center is included; the
     *  drop count skips it. */
    centers: number[];
    minCenter: number;
    maxCenter: number;
    dropIndex: number;
  } | null>(null);
  /** Set when a reorder drag just committed: the click that
   *  follows pointerup targets the same button (pointer capture),
   *  so it must not arm the tool. */
  const suppressFavClickRef = useRef(false);
  /** Reorder only applies to real favorites (see above). */
  const canReorder = favorites.length > 0;

  /** Drop slot for a pointer position: how many OTHER buttons have
   *  their slot center before the pointer. That count is the index
   *  in the final array (others with the dragged item inserted
   *  there). Computed from the slot centers cached at drag start,
   *  so it is stable while the dragged icon follows the pointer. */
  const dropIndexForPos = (
    pos: number,
    d: { centers: number[]; fromIndex: number },
  ): number => {
    let drop = 0;
    for (let i = 0; i < d.centers.length; i++) {
      if (i === d.fromIndex) continue;
      if (d.centers[i] < pos) drop++;
    }
    return drop;
  };

  const onFavReorderPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    id: DrawingTool,
    dir: 'horizontal' | 'vertical',
  ) => {
    // A new press supersedes any stale click-suppress from a
    // previous drag: Chrome fires no click after a long captured
    // drag, so the flag set on pointerup would otherwise swallow
    // the next tap on any tool button. The click that follows this
    // press (if it is a tap) runs after this handler, so clearing
    // here can never eat a click that belongs to this press.
    suppressFavClickRef.current = false;
    if (!canReorder) return;
    // This press belongs to the tool button, not the bar body —
    // keep the bar-position drag from recording it.
    e.stopPropagation();
    const barEl =
      dir === 'horizontal' ? deskFavBarRef.current : floatBarRef.current;
    if (!barEl) return;
    const fromIndex = compactTools.indexOf(id);
    if (fromIndex < 0) return;
    const btns = Array.from(
      barEl.querySelectorAll<HTMLButtonElement>('[data-fav-tool]'),
    );
    const centers = btns.map((b) => {
      const r = b.getBoundingClientRect();
      return dir === 'horizontal' ? r.left + r.width / 2 : r.top + r.height / 2;
    });
    if (centers.length === 0) return;
    reorderRef.current = {
      pointerId: e.pointerId,
      id,
      fromIndex,
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      dir,
      centers,
      minCenter: centers[0],
      maxCenter: centers[centers.length - 1],
      dropIndex: fromIndex,
    };
  };

  const onFavReorderPointerMove = (
    e: React.PointerEvent<HTMLButtonElement>,
  ) => {
    const d = reorderRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const pos = d.dir === 'horizontal' ? e.clientX : e.clientY;
    const start = d.dir === 'horizontal' ? d.startX : d.startY;
    if (!d.started) {
      if (Math.abs(pos - start) <= FLOAT_DRAG_THRESHOLD_PX) return;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Pointer already gone; the drag still tracks by pointerId.
      }
      d.started = true;
    }
    // Drop slot from the pointer position (see dropIndexForPos).
    const drop = dropIndexForPos(pos, d);
    d.dropIndex = drop;
    // Keep the dragged icon inside the tool row.
    const origCenter = d.centers[d.fromIndex] ?? pos;
    const clamped = Math.min(Math.max(pos, d.minCenter), d.maxCenter);
    const offset = clamped - origCenter;
    setReorderDrag({
      id: d.id,
      fromIndex: d.fromIndex,
      dx: d.dir === 'horizontal' ? offset : 0,
      dy: d.dir === 'vertical' ? offset : 0,
      dropIndex: drop,
      dir: d.dir,
    });
  };

  const onFavReorderPointerUp = (
    e: React.PointerEvent,
  ) => {
    const d = reorderRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    reorderRef.current = null;
    if (!d.started) return; // Plain tap: the click arms the tool.
    // A reorder drag just ran: swallow the click that follows.
    suppressFavClickRef.current = true;
    // The drop slot comes from the RELEASE position, not the last
    // processed move — pointermove events can be coalesced or lag
    // behind a fast release, which would otherwise commit a stale
    // slot (a quick flick could land one slot off, or not move).
    const to = dropIndexForPos(
      d.dir === 'horizontal' ? e.clientX : e.clientY,
      d,
    );
    const from = d.fromIndex;
    setReorderDrag(null);
    if (to === from) return;
    setFavorites((prev) => {
      const fromIdx = prev.indexOf(d.id);
      if (fromIdx < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(Math.min(to, next.length), 0, moved);
      saveFavoriteTools(next);
      return next;
    });
  };

  /** Tool-button click for both floating bars: a click that
   *  follows a reorder drag is swallowed (see above); any other
   *  click arms the tool as before. */
  const onFavToolClick = (e: React.MouseEvent, id: DrawingTool) => {
    if (suppressFavClickRef.current) {
      suppressFavClickRef.current = false;
      return;
    }
    handleSelect(id, e.shiftKey);
  };

  /** Drop-slot indicator position for a bar rendering `tools` in
   *  original order while a reorder drag is active: the index
   *  before which the 2px line renders (0..tools.length). Derived
   *  from the drop index in the final array — when the item moves
   *  right, the line goes after the button at that final index,
   *  i.e. one slot further in the original order. */
  const reorderIndicatorAt = (
    tools: DrawingTool[],
    dir: 'horizontal' | 'vertical',
  ): number | null => {
    if (!reorderDrag || reorderDrag.dir !== dir) return null;
    const k =
      reorderDrag.dropIndex <= reorderDrag.fromIndex
        ? reorderDrag.dropIndex
        : reorderDrag.dropIndex + 1;
    return Math.min(Math.max(k, 0), tools.length);
  };
  const deskFavIndicatorAt = reorderIndicatorAt(compactTools, 'horizontal');
  const mobileFavIndicatorAt = reorderIndicatorAt(compactTools, 'vertical');

  return (
    <>
    {/* Desktop (>=md): fixed left rail (TV UI parity batch 2,
        item 4 — Ryan 2026-12-08, overturning the 2026-11-28
        floating-bar decision; reordered to TV rail order 2026-12-09).
        In-flow: 48px wide, the chart row reserves its width (no
        overlay, no drag, no grip, no direction toggle). Cursor
        pinned on top; the 6 TV-ordered group buttons + Measure /
        Zoom scroll in the middle; magnet / Keep drawing / lock-all
        / hide-all / clear + round undo + favorites star pinned at
        the bottom (TV bottom order). Each group button shows its
        last-used tool (default: the group's first tool); its small
        bottom-right triangle opens that group's flyout at the
        rail's right. The favorites bar is a separate horizontal
        floating bar (see below), toggled by the rail star. The
        rail is `relative` so the cursor / clear flyouts anchor to
        its right edge. */}
    {railMounted ? (
    <div
      data-drawing-bar
      data-testid="desktop-drawing-rail"
      className="relative hidden w-12 shrink-0 flex-col border-r border-tv-border bg-tv-app md:flex"
    >
      {/* Pinned top: cursor button (+ flyout). */}
      <div className="flex shrink-0 flex-col items-center gap-0.5 py-1">
        <button
          title={`游標：${cursorLabel}（點按選擇游標；Alt+C 十字線工具）`}
          aria-label={`游標：${cursorLabel}`}
          aria-expanded={cursorFlyoutOpen}
          data-testid="desktop-rail-cursor"
          onClick={() => {
            closeGroupFlyout();
            toggleCursorFlyout();
          }}
          className={`${RAIL_BUTTON_BASE} ${
            activeTool === null ? 'bg-tv-active text-tv-accent' : ''
          }`}
        >
          {activeTool === null && <ActiveBar />}
          <CursorModeIcon mode={cursorMode} size={24} />
        </button>
      </div>
      {/* Scrollable middle: the 6 TV-ordered group buttons
          (favorites live in the bottom floating bar now, not in
          the rail — TV style). Scrolling closes the open group
          flyout (its fixed anchor would go stale). */}
      <div
        className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto py-0.5"
        style={{ scrollbarWidth: 'none' }}
        onScroll={closeGroupFlyout}
      >
        {TOOL_GROUPS.map((g, gi) => {
          const last = lastUsed[gi] ?? g.ids[0];
          const tool = TOOL_BY_ID.get(last);
          if (!tool) return null;
          const groupActive =
            activeTool !== null && g.ids.includes(activeTool);
          const flyoutOpen = openGroup !== null && openGroup.gi === gi;
          return (
            <div key={g.title} className="relative shrink-0">
              <button
                title={`${g.title}：${tool.label}（點按啟用；右下角小三角開選單）`}
                aria-label={`${g.title}：${tool.label}`}
                aria-pressed={groupActive}
                aria-expanded={flyoutOpen}
                data-testid={`desktop-rail-group-${gi}`}
                onClick={(e) => {
                  closeGroupFlyout();
                  handleSelect(last, e.shiftKey);
                }}
                onDoubleClick={() => handleSelect(last, true)}
                className={`${RAIL_BUTTON_BASE} ${
                  groupActive ? 'bg-tv-active text-[#2962ff]' : ''
                }`}
              >
                {groupActive && <ActiveBar />}
                <ToolIcon tool={last} size={24} />
              </button>
              <button
                type="button"
                title={`${g.title}選單`}
                aria-label={`${g.title}選單`}
                aria-expanded={flyoutOpen}
                data-testid={`desktop-rail-group-flyout-btn-${gi}`}
                onClick={(e) => {
                  const rect =
                    e.currentTarget.parentElement?.getBoundingClientRect();
                  if (!rect) return;
                  toggleGroupFlyout(gi, {
                    left: Math.round(rect.right) + 8,
                    top: Math.round(rect.top),
                  });
                }}
                className="absolute bottom-0 right-0 flex h-4 w-4 items-center justify-center text-tv-muted hover:text-tv-text-strong"
              >
                <svg
                  width="8"
                  height="8"
                  viewBox="0 0 8 8"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M0 8 L8 8 L8 0 Z" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
      {/* Pinned bottom: magnet / Keep drawing / hide-all /
          lock-all / clear + the round undo button (TV
          f_001). Disabled until page.tsx wires onUndo + canUndo. */}
      <div className="flex shrink-0 flex-col items-center gap-0.5 border-t border-tv-border py-1">
        <button
          onClick={cycleMagnet}
          title={`磁吸：${MAGNET_LABELS[magnet]}（點擊切換）`}
          aria-label={`磁吸：${MAGNET_LABELS[magnet]}`}
          aria-pressed={magnet !== 'off'}
          data-testid="desktop-rail-magnet"
          className={`${RAIL_BUTTON_BASE} ${
            magnet !== 'off' ? 'bg-tv-active text-[#2962ff]' : ''
          }`}
        >
          <MagnetIcon size={24} />
        </button>
        <button
          onClick={() => onToggleKeepDrawing?.()}
          title="連續繪製：開啟後畫完不解除工具（雙擊或 Shift+點選也有相同效果）"
          aria-label="連續繪製"
          aria-pressed={keepDrawing}
          data-testid="desktop-rail-keep-drawing"
          className={`${RAIL_BUTTON_BASE} ${
            keepDrawing ? 'bg-tv-active text-[#2962ff]' : ''
          }`}
        >
          <KeepDrawingIcon size={24} />
        </button>
        {/* Stage C: Lock all / Hide all (chart-level flags, page
            owned, persisted `ptt:drawings-global`). TV order:
            magnet → lock → hide → remove. */}
        <button
          onClick={onToggleLockAll}
          title={globalDrawing.lockAll ? '解鎖全部繪圖' : '鎖定全部繪圖'}
          aria-label={globalDrawing.lockAll ? '解鎖全部繪圖' : '鎖定全部繪圖'}
          aria-pressed={globalDrawing.lockAll}
          data-testid="desktop-rail-lock-all"
          className={`${RAIL_BUTTON_BASE} ${
            globalDrawing.lockAll ? 'bg-tv-active text-[#2962ff]' : ''
          }`}
        >
          <LockAllIcon size={24} />
        </button>
        <button
          onClick={onToggleHideAll}
          title={globalDrawing.hideAll ? '顯示全部繪圖' : '隱藏全部繪圖'}
          aria-label={globalDrawing.hideAll ? '顯示全部繪圖' : '隱藏全部繪圖'}
          aria-pressed={globalDrawing.hideAll}
          data-testid="desktop-rail-hide-all"
          className={`${RAIL_BUTTON_BASE} ${
            globalDrawing.hideAll ? 'bg-tv-active text-[#2962ff]' : ''
          }`}
        >
          <HideAllIcon size={24} />
        </button>
        {/* Stage C: the bare clear button is now a flyout trigger
            (scope + confirm, one history step, undoable). */}
        <button
          onClick={() => {
            closeGroupFlyout();
            setClearFlyoutOpen((v) => !v);
          }}
          title="移除繪圖"
          aria-label="移除繪圖"
          aria-expanded={clearFlyoutOpen}
          data-testid="desktop-rail-clear"
          className={`${RAIL_BUTTON_BASE} hover:text-[#ef5350]`}
        >
          <ClearIcon size={24} />
        </button>
        <button
          onClick={() => onUndo?.()}
          disabled={!canUndo}
          title="復原"
          aria-label="復原"
          data-testid="desktop-rail-undo"
          className="mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-tv-border bg-tv-app/75 text-tv-text-2 shadow-2xl backdrop-blur-xl hover:text-tv-text-strong disabled:opacity-30 disabled:hover:text-tv-text-2"
        >
          <UndoIcon size={22} />
        </button>
        {/* TV 收藏開關（rail 最底）：顯示／隱藏底部浮動收藏列。 */}
        <button
          onClick={toggleDeskFavVisible}
          title={deskFavVisible ? '隱藏常用繪圖工具列' : '顯示常用繪圖工具列'}
          aria-label={deskFavVisible ? '隱藏常用繪圖工具列' : '顯示常用繪圖工具列'}
          aria-pressed={deskFavVisible}
          data-testid="desktop-rail-favorites-toggle"
          className={`${RAIL_BUTTON_BASE} ${
            deskFavVisible ? 'bg-tv-active text-[#2962ff]' : ''
          }`}
        >
          <StarIcon filled={deskFavVisible} size={20} />
        </button>
      </div>
      {/* Stage B: cursor-group flyout, anchored to the right of the rail. */}
      {cursorFlyoutOpen && (
        <CursorFlyout
          idPrefix="desktop"
          current={cursorMode}
          onSelect={pickCursorMode}
          onClose={() => setCursorFlyoutOpen(false)}
        />
      )}
      {/* Stage C: clear flyout, anchored to the right of the rail. */}
      {clearFlyoutOpen && (
        <ClearFlyout
          idPrefix="desktop"
          getCounts={getClearCounts}
          onClear={(scope) => {
            onClearScope(scope);
            setClearFlyoutOpen(false);
          }}
          onClose={() => setClearFlyoutOpen(false)}
        />
      )}
    </div>
    ) : (
      /* Pre-mount placeholder: reserves the rail's 48px so the chart
         never shifts when the rail pops in (see railMounted above). */
      <div aria-hidden="true" className="hidden w-12 shrink-0 md:block" />
    )}
    {openGroup !== null && (
      <GroupFlyout
        groupIndex={openGroup.gi}
        group={TOOL_GROUPS[openGroup.gi]}
        favorites={favorites}
        activeTool={activeTool}
        // The flyout owns closing (Phase A P1 double-click window);
        // onSelect only arms.
        onSelect={handleSelect}
        onToggleFavorite={toggleFavorite}
        onClose={closeGroupFlyout}
        anchorLeft={openGroup.left}
        anchorTop={openGroup.top}
      />
    )}
    {/* Desktop (>=md): horizontal floating favorites bar (TV
        bottom bar, Ryan 2026-12-09 — restored alongside the fixed
        rail, not instead of it). Shows the starred tools in stored
        order (or the 3 defaults when nothing is starred yet);
        drag a tool icon to reorder it (order persists in
        `ptt:favorite-tools`, 2026-12-10); drag from anywhere else
        on the bar to move it, position persists in localStorage;
        the rail star button toggles its visibility.
        Rendered only after mount (deskFavPos null on the server). */}
    {deskFavPos !== null && deskFavVisible && (
    <div
      data-drawing-bar
      data-testid="desktop-floating-favorites"
      className="fixed z-30 hidden md:block"
      style={{ left: deskFavPos.x, top: deskFavPos.y, touchAction: 'none' }}
    >
      <div
        ref={deskFavBarRef}
        className="flex h-10 flex-row items-center gap-0.5 rounded-xl border border-tv-border bg-tv-app/75 px-1 shadow-2xl backdrop-blur-xl"
        onPointerDown={onDeskFavPointerDown}
        onPointerMove={onDeskFavPointerMove}
        onPointerUp={(e) => { onDeskFavPointerUp(e); onFavReorderPointerUp(e); }}
        onPointerCancel={(e) => { onDeskFavPointerUp(e); onFavReorderPointerUp(e); }}
      >
        <div
          data-testid="desktop-fav-handle"
          role="button"
          aria-label="拖動收藏列"
          title="拖動收藏列"
          className="flex h-full w-5 shrink-0 cursor-grab touch-none items-center justify-center text-tv-muted active:cursor-grabbing"
        >
          <GripIcon />
        </div>
        {compactTools.map((id, i) => {
          const tool = TOOL_BY_ID.get(id);
          if (!tool) return null;
          const active = activeTool === id;
          const isDragging =
            reorderDrag !== null &&
            reorderDrag.dir === 'horizontal' &&
            reorderDrag.id === id;
          const btn = (
            <button
              key={id}
              title={hotkeyTitle(id, tool.label)}
              aria-label={tool.label}
              aria-pressed={active}
              data-testid={`desktop-fav-tool-${id}`}
              data-fav-tool
              onClick={(e) => onFavToolClick(e, id)}
              onDoubleClick={() => handleSelect(id, true)}
              onPointerDown={(e) => onFavReorderPointerDown(e, id, 'horizontal')}
              onPointerMove={onFavReorderPointerMove}
              onPointerUp={onFavReorderPointerUp}
              onPointerCancel={onFavReorderPointerUp}
              style={
                isDragging
                  ? {
                      transform: `translateX(${reorderDrag.dx}px) scale(1.06)`,
                      opacity: 0.9,
                      zIndex: 10,
                      position: 'relative',
                      cursor: 'grabbing',
                      boxShadow: '0 4px 16px rgba(0,0,0,0.65)',
                    }
                  : undefined
              }
              className={`${FLOAT_BUTTON_BASE} ${
                active ? 'bg-tv-active text-[#2962ff]' : ''
              }`}
            >
              {active && <ActiveBar horizontal />}
              <ToolIcon tool={id} />
            </button>
          );
          if (deskFavIndicatorAt === i) {
            return [
              <span
                key={`ind-${id}`}
                aria-hidden="true"
                className="h-8 w-0.5 shrink-0 rounded bg-[#2962ff]"
              />,
              btn,
            ];
          }
          return btn;
        })}
        {deskFavIndicatorAt === compactTools.length && (
          <span
            aria-hidden="true"
            className="h-8 w-0.5 shrink-0 rounded bg-[#2962ff]"
          />
        )}
      </div>
    </div>
    )}
    {fullSheetOpen && (
      <FullToolsSheet
        favorites={favorites}
        activeTool={activeTool}
        // The sheet owns closing (Phase A P1 double-click window);
        // onSelect only arms.
        onSelect={handleSelect}
        onToggleFavorite={toggleFavorite}
        onClose={() => setFullSheetOpen(false)}
      />
    )}

    {/* Mobile (<md): floating draggable favorites bar (Ryan
        2026-11-26 — replaces the fixed left rail, like the
        TradingView mobile toolbar in his screenshot). Narrow 40px,
        dark, icon-only, grip on top; only the starred tools show
        (defaults when nothing is starred yet); drag a tool icon
        to reorder it (2026-12-10); drag from anywhere else on the
        bar (2026-12-03), position persists in localStorage.
        The cursor button exits drawing mode; ⋯ opens the full tool sheet. Magnet +
        in-bar undo/redo sit in the bar (Keep drawing lives
        on the desktop bar only). Undo/redo live in the bar; no round
        button below the bar (removed 2026-12-01 — the in-bar undo
        made it redundant). The ⋯ sheet's existing undo is
        untouched. */}
    {/* Rendered only after mount (floatPos null on the server). */}
    {floatPos !== null && (
    <div
      data-drawing-bar
      data-testid="mobile-floating-tools"
      className="fixed z-30 flex w-10 flex-col items-center md:hidden"
      style={{ left: floatPos.x, top: floatPos.y, touchAction: 'none' }}
    >
      <div
        ref={floatBarRef}
        className="flex w-10 flex-col items-center gap-0.5 rounded-xl border border-tv-border bg-tv-app/75 py-1 shadow-2xl backdrop-blur-xl"
        onPointerDown={onFloatBarPointerDown}
        onPointerMove={onFloatBarPointerMove}
        onPointerUp={(e) => { onFloatBarPointerUp(e); onFavReorderPointerUp(e); }}
        onPointerCancel={(e) => { onFloatBarPointerUp(e); onFavReorderPointerUp(e); }}
      >
        <div
          data-testid="mobile-floating-handle"
          role="button"
          aria-label="拖動工具列"
          title="拖動工具列"
          className="flex h-5 w-full cursor-grab touch-none items-center justify-center text-tv-muted active:cursor-grabbing"
        >
          <GripIcon />
        </div>
        <button
          title={`游標：${cursorLabel}（點按選擇游標；Alt+C 十字線工具）`}
          aria-label={`游標：${cursorLabel}`}
          aria-expanded={cursorFlyoutOpen}
          data-testid="mobile-cursor-button"
          onClick={toggleCursorFlyout}
          className={`${FLOAT_BUTTON_BASE} ${
            activeTool === null ? 'bg-tv-active text-tv-accent' : ''
          }`}
        >
          {activeTool === null && <ActiveBar />}
          <CursorModeIcon mode={cursorMode} />
        </button>
        <span className="my-0.5 h-px w-6 shrink-0 bg-tv-active" />
        {compactTools.map((id, i) => {
          const tool = TOOL_BY_ID.get(id);
          if (!tool) return null;
          const active = activeTool === id;
          const isDragging =
            reorderDrag !== null &&
            reorderDrag.dir === 'vertical' &&
            reorderDrag.id === id;
          const btn = (
            <button
              key={id}
              title={hotkeyTitle(id, tool.label)}
              aria-label={tool.label}
              aria-pressed={active}
              data-testid={`floating-tool-${id}`}
              data-fav-tool
              onClick={(e) => onFavToolClick(e, id)}
              onDoubleClick={() => handleSelect(id, true)}
              onPointerDown={(e) => onFavReorderPointerDown(e, id, 'vertical')}
              onPointerMove={onFavReorderPointerMove}
              onPointerUp={onFavReorderPointerUp}
              onPointerCancel={onFavReorderPointerUp}
              style={
                isDragging
                  ? {
                      transform: `translateY(${reorderDrag.dy}px) scale(1.06)`,
                      opacity: 0.9,
                      zIndex: 10,
                      position: 'relative',
                      cursor: 'grabbing',
                      boxShadow: '0 4px 16px rgba(0,0,0,0.65)',
                    }
                  : undefined
              }
              className={`${FLOAT_BUTTON_BASE} ${
                active ? 'bg-tv-active text-[#2962ff]' : ''
              }`}
            >
              {active && <ActiveBar />}
              <ToolIcon tool={id} />
            </button>
          );
          if (mobileFavIndicatorAt === i) {
            return [
              <span
                key={`ind-${id}`}
                aria-hidden="true"
                className="h-0.5 w-8 shrink-0 rounded bg-[#2962ff]"
              />,
              btn,
            ];
          }
          return btn;
        })}
        {mobileFavIndicatorAt === compactTools.length && (
          <span
            aria-hidden="true"
            className="h-0.5 w-8 shrink-0 rounded bg-[#2962ff]"
          />
        )}
        <span className="my-0.5 h-px w-6 shrink-0 bg-tv-active" />
        {/* Magnet (mobile): same toggle as desktop (off → on,
            persisted `ptt:magnet`). Takes the pencil's
            former slot; the Keep drawing toggle lives on the
            desktop bar only now. */}
        <button
          onClick={cycleMagnet}
          title={`磁吸：${MAGNET_LABELS[magnet]}（點擊切換）`}
          aria-label={`磁吸：${MAGNET_LABELS[magnet]}`}
          aria-pressed={magnet !== 'off'}
          data-testid="mobile-floating-magnet"
          className={`${FLOAT_BUTTON_BASE} ${
            magnet !== 'off' ? 'bg-tv-active text-[#2962ff]' : ''
          }`}
        >
          <MagnetIcon />
        </button>
        {/* Stage C: Hide all / Lock all + clear flyout (the mobile
            bar previously had none of these). */}
        <button
          onClick={onToggleHideAll}
          title={globalDrawing.hideAll ? '顯示全部繪圖' : '隱藏全部繪圖'}
          aria-label={globalDrawing.hideAll ? '顯示全部繪圖' : '隱藏全部繪圖'}
          aria-pressed={globalDrawing.hideAll}
          data-testid="floating-hide-all"
          className={`${FLOAT_BUTTON_BASE} ${
            globalDrawing.hideAll ? 'bg-tv-active text-[#2962ff]' : ''
          }`}
        >
          <HideAllIcon />
        </button>
        <button
          onClick={() => onUndo?.()}
          disabled={!canUndo}
          title="復原"
          aria-label="復原"
          data-testid="mobile-floating-undo"
          className={FLOAT_BUTTON_BASE}
        >
          <UndoIcon />
        </button>
        <button
          onClick={() => onRedo?.()}
          disabled={!canRedo}
          title="重做"
          aria-label="重做"
          data-testid="mobile-floating-redo"
          className={FLOAT_BUTTON_BASE}
        >
          <RedoIcon />
        </button>
        <button
          onClick={onToggleLockAll}
          title={globalDrawing.lockAll ? '解鎖全部繪圖' : '鎖定全部繪圖'}
          aria-label={globalDrawing.lockAll ? '解鎖全部繪圖' : '鎖定全部繪圖'}
          aria-pressed={globalDrawing.lockAll}
          data-testid="floating-lock-all"
          className={`${FLOAT_BUTTON_BASE} ${
            globalDrawing.lockAll ? 'bg-tv-active text-[#2962ff]' : ''
          }`}
        >
          <LockAllIcon />
        </button>
        <button
          onClick={() => setClearFlyoutOpen((v) => !v)}
          title="移除繪圖"
          aria-label="移除繪圖"
          aria-expanded={clearFlyoutOpen}
          data-testid="floating-clear"
          className={`${FLOAT_BUTTON_BASE} hover:text-[#ef5350]`}
        >
          <ClearIcon />
        </button>
        <button
          onClick={() => setFullSheetOpen(true)}
          title="全部畫線工具"
          aria-label="全部畫線工具"
          data-testid="floating-all-tools"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-tv-border bg-tv-elevated text-tv-text-2 hover:text-tv-text-strong"
        >
          <DotsIcon />
        </button>
      </div>
      {/* Stage B: cursor-group flyout, anchored to the right of the bar. */}
      {cursorFlyoutOpen && (
        <CursorFlyout
          idPrefix="mobile"
          current={cursorMode}
          onSelect={pickCursorMode}
          onClose={() => setCursorFlyoutOpen(false)}
        />
      )}
      {/* Stage C: clear flyout, anchored to the right of the bar. */}
      {clearFlyoutOpen && (
        <ClearFlyout
          idPrefix="mobile"
          getCounts={getClearCounts}
          onClear={(scope) => {
            onClearScope(scope);
            setClearFlyoutOpen(false);
          }}
          onClose={() => setClearFlyoutOpen(false)}
        />
      )}
    </div>
    )}
    </>
  );
}
