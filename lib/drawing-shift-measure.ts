/**
 * lib/drawing-shift-measure.ts — Shift+click-drag starts the measure tool
 * (TV Parity pass, Stage A; TV behaviour from cursor mode).
 *
 * A window pointerdown capture listener (capture runs before the
 * library's own container handlers, same pattern as the chart pan in
 * lib/chart-engine.ts): when Shift is held on a mouse press over
 * empty chart space in Idle mode, the measure tool is armed
 * synchronously, so the in-progress press starts the measure draw
 * instead of a chart pan. The engine's chart-pan tracker sets itself up
 * on the same press but cancels on the first move (its move handler
 * hands off while mode is Drawing), and the library never starts a
 * horizontal pan while a draw owns the press.
 *
 * Deliberately NOT setting page activeTool: arming through the
 * activeTool effect would re-run after render and discard the
 * in-progress draw (the effect removes an unfinished overlay on a
 * re-arm). The toolbar simply shows no tool armed during this
 * transient gesture; the draw-end path calls onToolDone as usual.
 */
import type { Chart } from 'klinecharts';
import type { DrawingTool } from '@/lib/chart-config';
import type { InteractionMode } from '@/lib/chart-interaction-mode';

export interface ShiftMeasureDeps {
  getChart: () => Chart | null;
  getContainer: () => HTMLElement | null;
  getMode: () => InteractionMode;
  getActiveTool: () => DrawingTool | null;
  getDrawingId: () => string | null;
  isDialogOpen: () => boolean;
  /** True when the press lands within `radiusPx` of a drawing. */
  isNearOverlay: (clientX: number, clientY: number) => boolean;
  armMeasure: () => void;
}

/**
 * Attach the gesture; returns detach. Mouse only (touch has no Shift).
 */
export function attachShiftMeasureGesture(deps: ShiftMeasureDeps): () => void {
  const onPointerDown = (e: PointerEvent) => {
    if (!e.shiftKey || e.pointerType !== 'mouse' || e.button !== 0) return;
    if (deps.getMode() !== 'Idle') return;
    if (deps.getActiveTool() !== null) return;
    if (deps.getDrawingId() !== null) return;
    if (deps.isDialogOpen()) return;
    const container = deps.getContainer();
    if (!container) return;
    const target = e.target as Node | null;
    if (!target || !container.contains(target)) return;
    // Presses on the container's own buttons (appearance gear,
    // object-list toggle) are not chart presses.
    if ((target as HTMLElement).closest?.('button')) return;
    if (deps.isNearOverlay(e.clientX, e.clientY)) return;
    deps.armMeasure();
  };
  window.addEventListener('pointerdown', onPointerDown, true);
  return () => window.removeEventListener('pointerdown', onPointerDown, true);
}
