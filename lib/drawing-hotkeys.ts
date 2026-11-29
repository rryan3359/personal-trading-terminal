/**
 * lib/drawing-hotkeys.ts — drawing keyboard shortcuts (TV Parity pass, Stage A).
 *
 * Owns the drawing hotkeys that did not exist yet: Ctrl/Cmd+Y redo,
 * Ctrl/Cmd+C copy, Ctrl/Cmd+V paste (offset copy), Alt+tool hotkeys
 * (TV defaults) and Alt+C cross cursor (Stage B). Escape / Delete /
 * Backspace / Ctrl/Cmd+Z / Ctrl/Cmd+Shift+Z stay in Chart.tsx's
 * existing keydown handler — this module handles only the disjoint
 * set, so the two listeners never double-fire.
 *
 * Guards (same as Chart.tsx's handler): all hotkeys are ignored
 * while an input / textarea / select / contenteditable is focused,
 * while the settings dialog is open, or while the context menu or
 * another overlay state owns the interaction (mode Editing /
 * ContextMenu).
 *
 * The clipboard is in-memory only (a SavedOverlay snapshot): Ctrl+C
 * stores the selected drawing, Ctrl+V pastes it shifted +24px right
 * and +24px down via the controller's pasteSaved. Copy/paste only
 * engage when a drawing is selected (Ctrl+C) or the clipboard is
 * non-empty (Ctrl+V); otherwise the browser keeps its default copy
 * behaviour.
 *
 * Shift state is tracked here (keydown / keyup / blur) and exposed
 * via isShiftHeld for the Shift-constrain hooks; the controller reads
 * it through a deps getter, never by importing this module.
 */
import type { DrawingTool } from '@/lib/chart-config';
import type { InteractionMode } from '@/lib/chart-interaction-mode';
import type { CursorMode } from '@/lib/cursor-mode';
import type { SavedOverlay } from '@/lib/store';

/** Alt+tool hotkeys (TV defaults). Alt+C selects the cross cursor. */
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
];

/** Tooltip labels for the tools that have a hotkey. */
export const TOOL_HOTKEY_LABELS: Partial<Record<DrawingTool, string>> = {
  segment: 'Alt+T',
  horizontalStraightLine: 'Alt+H',
  horizontalRayLine: 'Alt+J',
  fibonacciRetracement: 'Alt+F',
  rectangle: 'Alt+Shift+R',
};

/** Paste offset in screen px (right + down, TV-style visible offset). */
export const PASTE_OFFSET_PX = { x: 24, y: 24 };

export interface DrawingHotkeysDeps {
  getMode: () => InteractionMode;
  isDialogOpen: () => boolean;
  hasSelection: () => boolean;
  getSelectedSaved: () => SavedOverlay | null;
  pasteSaved: (saved: SavedOverlay, offsetPx: { x: number; y: number }) => void;
  redo: () => void;
  /** Arm a tool through the normal toolbar path (page setActiveTool). */
  selectTool: (tool: DrawingTool) => void;
  /** Return to the cursor (page onToolDone). */
  disarm: () => void;
  /** Stage B: switch the cursor mode (Alt+C selects Cross). */
  setCursorMode: (mode: CursorMode) => void;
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

export function createDrawingHotkeys(deps: DrawingHotkeysDeps): DrawingHotkeys {
  let shiftHeld = false;
  let clipboard: SavedOverlay | null = null;

  const onKeyDown = (e: KeyboardEvent) => {
    shiftHeld = e.shiftKey;
    if (isEditableTarget(e.target)) return;
    if (deps.isDialogOpen()) return;
    const mode = deps.getMode();
    if (mode === 'ContextMenu' || mode === 'Editing') return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'y') {
        e.preventDefault();
        deps.redo();
        return;
      }
      if (k === 'c') {
        if (!deps.hasSelection()) return;
        const saved = deps.getSelectedSaved();
        if (!saved) return;
        e.preventDefault();
        clipboard = saved;
        return;
      }
      if (k === 'v') {
        if (!clipboard) return;
        e.preventDefault();
        deps.pasteSaved(clipboard, PASTE_OFFSET_PX);
        return;
      }
      return;
    }
    if (e.altKey && !mod) {
      const k = e.key.toLowerCase();
      if (k === 'c' && !e.shiftKey) {
        // Alt+C: cross cursor (TV). Selecting a cursor exits any
        // armed drawing tool, like the cursor button in DrawingBar.
        e.preventDefault();
        deps.setCursorMode('cross');
        deps.disarm();
        return;
      }
      for (const h of TOOL_HOTKEYS) {
        if (h.key === k && !!h.shift === e.shiftKey) {
          e.preventDefault();
          deps.selectTool(h.tool);
          return;
        }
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
