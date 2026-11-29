/**
 * lib/drawing-global-state.ts — chart-level Hide all / Lock all
 * (TV Parity pass, Stage C).
 *
 * The two flags live OUTSIDE the per-overlay fields on purpose: the
 * per-overlay `visible` / `lock` are the user's own per-drawing
 * state, and the global flags only overlay an effective value on
 * top. Turning Hide all off restores every overlay to exactly the
 * visible state it had before — including ones that were already
 * individually hidden.
 *
 * Why a shadow map: toSavedOverlay persists the LIVE `visible` /
 * `lock` (false -> `visible: false`, true -> `lock: true`), so if
 * the flags were applied by overriding the live fields, any persist
 * while a flag is on (draw end, edit, undo snapshot) would write
 * the effective values into `ptt:drawings` and destroy the
 * per-overlay state. The shadow holds the per-overlay originals;
 * the persistence layer (createDrawingPersistence's optional
 * getGlobalShadow) corrects readMergedList from it, so snapshots
 * and persists always store the originals.
 *
 * No React, no chart creation: Chart owns one instance in a ref and
 * calls apply() whenever the flags change, after a restore, after a
 * draw end, and after undo/redo rebuilds.
 */
import type { Chart } from 'klinecharts';
import { MEASURE_NAME } from '@/lib/drawing-model';

/** Chart-level drawing flags (TV: Hide all drawings / Lock all drawings). */
export interface GlobalDrawingFlags {
  hideAll: boolean;
  lockAll: boolean;
}

export const DEFAULT_GLOBAL_DRAWING_FLAGS: GlobalDrawingFlags = {
  hideAll: false,
  lockAll: false,
};

/** Persisted under its own key (chart-level, not per symbol: the
 *  flags survive symbol/interval switches). */
const GLOBAL_DRAWINGS_KEY = 'ptt:drawings-global';

export function loadGlobalDrawingState(): GlobalDrawingFlags {
  if (typeof window === 'undefined') return { ...DEFAULT_GLOBAL_DRAWING_FLAGS };
  try {
    const raw = window.localStorage.getItem(GLOBAL_DRAWINGS_KEY);
    if (!raw) return { ...DEFAULT_GLOBAL_DRAWING_FLAGS };
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') {
      return { ...DEFAULT_GLOBAL_DRAWING_FLAGS };
    }
    const p = parsed as Record<string, unknown>;
    return {
      hideAll: p.hideAll === true,
      lockAll: p.lockAll === true,
    };
  } catch {
    return { ...DEFAULT_GLOBAL_DRAWING_FLAGS };
  }
}

export function saveGlobalDrawingState(state: GlobalDrawingFlags): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GLOBAL_DRAWINGS_KEY, JSON.stringify(state));
  } catch {
    // Storage full / private mode: flags stay in memory only.
  }
}

/** Per-overlay original values, captured before a flag overrides them. */
export interface GlobalShadowEntry {
  visible: boolean;
  lock: boolean;
}

export interface DrawingGlobalState {
  /**
   * Apply the flags to every live drawing (companions ':text' and
   * the transient measure are skipped — the main line's
   * syncTextAnnotation follows the main's visibility). Returns the
   * affected ids (the caller syncs their text annotations).
   * With both flags off, restores the shadowed originals and clears
   * the shadow (a no-op when the shadow is empty).
   */
  apply(chart: Chart, flags: GlobalDrawingFlags): string[];
  /** Record (or update) one overlay's per-overlay originals. Used
   *  when a per-overlay visible/lock edit lands while a flag is on:
   *  the edit changes the shadow, the live value stays effective. */
  setShadow(id: string, patch: Partial<GlobalShadowEntry>): void;
  /** The shadowed originals for one overlay, or undefined when the
   *  flags are off / the overlay has no shadow entry. The
   *  persistence layer uses this to correct readMergedList. */
  shadowFor(id: string): GlobalShadowEntry | undefined;
  /** Drop the whole shadow (clear-all wiped every overlay). */
  clear(): void;
}

export function createDrawingGlobalState(): DrawingGlobalState {
  const shadow = new Map<string, GlobalShadowEntry>();

  const isSkipped = (o: { id: string; name: string }): boolean =>
    o.id.endsWith(':text') || o.name === MEASURE_NAME;

  const apply = (chart: Chart, flags: GlobalDrawingFlags): string[] => {
    const affected: string[] = [];
    if (!flags.hideAll && !flags.lockAll) {
      // Restore the originals, then drop the shadow.
      for (const [id, entry] of [...shadow.entries()]) {
        const live = chart.getOverlays({ id })[0];
        if (!live || isSkipped(live)) {
          shadow.delete(id);
          continue;
        }
        chart.overrideOverlay({
          id,
          visible: entry.visible,
          lock: entry.lock,
        });
        affected.push(id);
        shadow.delete(id);
      }
      return affected;
    }
    const liveIds = new Set<string>();
    for (const o of chart.getOverlays()) {
      if (isSkipped(o)) continue;
      liveIds.add(o.id);
      if (!shadow.has(o.id)) {
        shadow.set(o.id, {
          visible: o.visible !== false,
          lock: o.lock === true,
        });
      }
      const orig = shadow.get(o.id);
      if (!orig) continue;
      chart.overrideOverlay({
        id: o.id,
        visible: flags.hideAll ? false : orig.visible,
        lock: flags.lockAll ? true : orig.lock,
      });
      affected.push(o.id);
    }
    // Prune shadows of overlays that no longer exist.
    for (const id of [...shadow.keys()]) {
      if (!liveIds.has(id)) shadow.delete(id);
    }
    return affected;
  };

  const setShadow = (id: string, patch: Partial<GlobalShadowEntry>): void => {
    const cur = shadow.get(id) ?? { visible: true, lock: false };
    shadow.set(id, { ...cur, ...patch });
  };

  const shadowFor = (id: string): GlobalShadowEntry | undefined =>
    shadow.get(id);

  const clear = (): void => {
    shadow.clear();
  };

  return { apply, setShadow, shadowFor, clear };
}
