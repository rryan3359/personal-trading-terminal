/**
 * lib/cursor-mode.ts — drawing cursor modes (TV Parity pass, Stage B).
 *
 * TradingView's cursor group: Cross (crosshair lines + crosshair
 * pointer), Dot (a dot at the pointer, no lines), Arrow (plain
 * pointer, no lines), Eraser (click a drawing to delete it).
 * The mode is owned by page.tsx (like activeTool) and passed to
 * DrawingBar (flyout UI) and Chart (pointer + crosshair + eraser
 * behaviour). Persisted in localStorage; 'cross' is the default
 * (the app's historical behaviour: crosshair lines always shown).
 *
 * Implementation notes (verified against klinecharts 10.1.1):
 * - The library sets an inline `cursor` style on its own widget
 *   container on every mousemove (setCursor('crosshair') / 'pointer'),
 *   so a plain style.cursor on our container div never wins. Chart
 *   applies the mode through a `data-cursor-mode` attribute on the
 *   chart wrapper + `!important` rules in app/globals.css.
 * - The crosshair lines are hidden with setStyles({ crosshair:
 *   { show: false } }) while a non-cross mode is active and no tool
 *   is armed (an armed tool always shows the crosshair, as before).
 */
import { loadString, saveString } from '@/lib/store';

/** Pointer style over the chart when no drawing tool is armed. */
export type CursorMode = 'cross' | 'dot' | 'arrow' | 'eraser';

export const CURSOR_MODE_KEY = 'ptt:cursor-mode';

export const CURSOR_MODES: Array<{
  id: CursorMode;
  label: string;
  /** Hotkey hint shown in the flyout (none: Stage E moved Alt+C to
   *  the Cross Line drawing tool, so the cursor is flyout-only). */
  hint?: string;
}> = [
  { id: 'cross', label: '十字游標' },
  { id: 'dot', label: '圓點游標' },
  { id: 'arrow', label: '箭頭游標' },
  { id: 'eraser', label: '橡皮擦' },
];

export function isCursorMode(v: unknown): v is CursorMode {
  return (
    v === 'cross' || v === 'dot' || v === 'arrow' || v === 'eraser'
  );
}

export function loadCursorMode(): CursorMode {
  const raw = loadString(CURSOR_MODE_KEY, 'cross');
  return isCursorMode(raw) ? raw : 'cross';
}

export function saveCursorMode(mode: CursorMode): void {
  saveString(CURSOR_MODE_KEY, mode);
}
