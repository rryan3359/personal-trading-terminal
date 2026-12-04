/**
 * lib/drawing-hotkeys.ts — drawing keyboard shortcuts (TV Parity pass, Stage A + Stage E).
 *
 * Owns the drawing hotkeys: Ctrl/Cmd+Y redo, Ctrl/Cmd+C/V copy/paste
 * (Stage E: the whole multi-selection), Alt+tool hotkeys (TV defaults,
 * Stage E: Alt+C arms the Cross Line tool, Alt+V arms the vertical
 * line), Ctrl+Alt+H toggles Hide all, and the arrow keys nudge the
 * selection (Stage E, item 3). Escape / Delete / Backspace /
 * Ctrl/Cmd+Z / Ctrl/Cmd+Shift+Z stay in Chart.tsx's existing keydown
 * handler — this module handles only the disjoint set, so the two
 * listeners never double-fire.
 *
 * Guards (same as Chart.tsx's handler): all hotkeys are ignored
 * while an input / textarea / select / contenteditable is focused,
 * while the settings dialog is open, or while the context menu or
 * another overlay state owns the interaction (mode Editing /
 * ContextMenu). Arrow nudges additionally require mode Idle /
 * Selected (never mid-draw or mid-drag).
 *
 * The clipboard is in-memory only (SavedOverlay snapshots of the
 * whole selection): Ctrl+C stores every selected drawing, Ctrl+V
 * pastes them shifted +24px right and +24px down via the
 * controller's pasteSavedList, keeping their relative positions and
 * selecting the pasted set. Copy/paste only engage when a drawing is
 * selected (Ctrl+C) or the clipboard is non-empty (Ctrl+V);
 * otherwise the browser keeps its default copy behaviour.
 *
 * Shift state is tracked here (keydown / keyup / blur) and exposed
 * via isShiftHeld for the Shift-constrain hooks; the controller reads
 * it through a deps getter, never by importing this module.
 */
import type { DrawingTool } from '@/lib/chart-config';
import type { InteractionMode } from '@/lib/chart-interaction-mode';
import type { SavedOverlay } from '@/lib/store';
import type { NudgeDirection } from '@/lib/drawing-nudge';

/**
 * Alt+tool hotkeys (TV defaults). Stage E: Alt+C arms the Cross Line
 * drawing tool (it used to select the cross cursor; the cursor stays
 * available through the cursor flyout), Alt+V arms the vertical line
 * (hidden from the toolbar by decision, registered only).
 */
export const TOOL_HOTKEYS: Array<{
  key: string;
  shift?: boolean;
  tool: DrawingTool;
}> = [
  { key: 't', tool: 'segment' },
  { key: 'h', tool: 'horizontalStraightLine' },
  { key: 'j', tool: 'horizontalRayLine' },
  { key: 'f', tool: 'fibonacciRetracement' },
  { key: 'r', shift: true, tool: 'rectangle' },
  { key: 'c', tool: 'crossLine' },
  { key: 'v', tool: 'verticalStraightLine' },
];

/** Tooltip labels for the tools that have a hotkey. */
export const TOOL_HOTKEY_LABELS: Partial<Record<DrawingTool, string>> = {
  segment: 'Alt+T',
  horizontalStraightLine: 'Alt+H',
  horizontalRayLine: 'Alt+J',
  fibonacciRetracement: 'Alt+F',
  rectangle: 'Alt+Shift+R',
  crossLine: 'Alt+C',
  verticalStraightLine: 'Alt+V',
};

/** Paste offset in screen px (right + down, TV-style visible offset). */
export const PASTE_OFFSET_PX = { x: 24, y: 24 };

export interface DrawingHotkeysDeps {
  getMode: () => InteractionMode;
  isDialogOpen: () => boolean;
  hasSelection: () => boolean;
  /** Stage E: every selected drawing, for Ctrl+C. */
  getSelectedSavedList: () => SavedOverlay[];
  /** Stage E: paste the copied set, for Ctrl+V. */
  pasteSavedList: (
    savedList: SavedOverlay[],
    offsetPx: { x: number; y: number },
  ) => void;
  /** Stage E: Ctrl+Alt+H toggles the page-owned Hide all flag. */
  toggleHideAll: () => void;
  /**
   * Stage E: arrow-key nudge. Returns true when anything moved
   * (the caller preventDefaults only then).
   */
  nudgeSelected: (dir: NudgeDirection) => boolean;
  /**
   * Desktop keyboard switching (Part B): true only when the desktop
   * layout is active (matchMedia min-width 768px, evaluated live at
   * keypress). Never true on mobile.
   */
  isDesktop: () => boolean;
  /**
   * Desktop keyboard switching (Part B): any overlay open that must
   * block switching (drawing settings dialog, object list, page
   * dialogs/sheets). Kept separate from isDialogOpen: that one is
   * shared with the context-menu controller and the Shift-measure
   * gesture, and widening it would change their behaviour too.
   */
  isOverlayOpen: () => boolean;
  /** Desktop keyboard switching (Part B): cycle the symbol in the
   *  active watchlist (+1 next, -1 prev, wraps). */
  cycleSymbol: (dir: 1 | -1) => void;
  /** Desktop keyboard switching (Part B): cycle the interval in
   *  INTERVALS (+1 next, -1 prev, wraps). */
  cycleInterval: (dir: 1 | -1) => void;
  redo: () => void;
  /** Arm a tool through the normal toolbar path (page setActiveTool). */
  selectTool: (tool: DrawingTool) => void;
  /** Return to the cursor (page onToolDone). */
  disarm: () => void;
}

export interface DrawingHotkeys {
  attach: () => () => void;
  /** Live Shift-held state for the Shift-constrain hooks. */
  isShiftHeld: () => boolean;
}

function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  if (
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  ) {
    return true;
  }
  if (el.tagName === 'INPUT') {
    // Checkbox/radio toggles hold focus after a label click but take
    // no text input: shortcuts must still work while one is focused
    // (same rule as Chart.tsx's handler).
    const type = (el as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'radio';
  }
  return false;
}

const ARROW_DIRS: Record<string, NudgeDirection> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

export function createDrawingHotkeys(deps: DrawingHotkeysDeps): DrawingHotkeys {
  let shiftHeld = false;
  let clipboard: SavedOverlay[] | null = null;

  const onKeyDown = (e: KeyboardEvent) => {
    shiftHeld = e.shiftKey;
    if (isEditableTarget(e.target)) return;
    if (deps.isDialogOpen()) return;
    const mode = deps.getMode();
    if (mode === 'ContextMenu' || mode === 'Editing') return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.altKey) {
      // Stage E: Ctrl+Alt+H toggles Hide all drawings (same
      // page-owned flag as the toolbar button).
      const k = e.key.toLowerCase();
      if (k === 'h' && !e.shiftKey) {
        e.preventDefault();
        deps.toggleHideAll();
      }
      return;
    }
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'y') {
        e.preventDefault();
        deps.redo();
        return;
      }
      if (k === 'c') {
        if (!deps.hasSelection()) return;
        const saved = deps.getSelectedSavedList();
        if (saved.length === 0) return;
        e.preventDefault();
        clipboard = saved;
        return;
      }
      if (k === 'v') {
        if (!clipboard || clipboard.length === 0) return;
        e.preventDefault();
        deps.pasteSavedList(clipboard, PASTE_OFFSET_PX);
        return;
      }
      return;
    }
    if (e.altKey && !mod) {
      const k = e.key.toLowerCase();
      for (const h of TOOL_HOTKEYS) {
        if (h.key === k && !!h.shift === e.shiftKey) {
          e.preventDefault();
          deps.selectTool(h.tool);
          return;
        }
      }
      return;
    }
    // Stage E: plain arrow keys nudge the selection (one bar
    // horizontally, one pixel in price vertically). Only in Idle /
    // Selected with a selection — never mid-draw or mid-drag — and
    // only preventDefault when something actually moved, so the
    // keys keep their default behaviour otherwise.
    // Desktop keyboard switching (Part B): with NO selection the
    // arrows are otherwise free (nothing above consumes them), so
    // on desktop they cycle the symbol (Up/Down) / interval
    // (Left/Right) instead. Same Idle/Selected gate: with a tool
    // armed the mode is Drawing, so arrows never yank the chart out
    // from under a draw.
    if (!e.shiftKey) {
      const dir = ARROW_DIRS[e.key];
      if (dir !== undefined) {
        if (mode !== 'Idle' && mode !== 'Selected') return;
        if (deps.hasSelection()) {
          if (deps.nudgeSelected(dir)) e.preventDefault();
          return;
        }
        if (!deps.isDesktop()) return;
        if (deps.isOverlayOpen()) return;
        if (dir === 'up' || dir === 'down') {
          deps.cycleSymbol(dir === 'down' ? 1 : -1);
        } else {
          deps.cycleInterval(dir === 'right' ? 1 : -1);
        }
        e.preventDefault();
        return;
      }
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    shiftHeld = e.shiftKey;
  };
  const onBlur = () => {
    shiftHeld = false;
  };

  return {
    attach: () => {
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onBlur);
      };
    },
    isShiftHeld: () => shiftHeld,
  };
}
