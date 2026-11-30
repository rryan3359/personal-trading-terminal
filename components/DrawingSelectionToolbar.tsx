'use client';

/**
 * DrawingSelectionToolbar.tsx — floating edit bar for the selected
 * overlay (MASTER TASK Phase 3 Step 5).
 *
 * Moved out of components/Chart.tsx verbatim (behaviour unchanged):
 * the floating-bar JSX, the openPanel state, the template state
 * (templates / templateName) + applyTemplate / saveTemplate /
 * deleteTemplate, the bar popovers (colour / line style / template),
 * and the small Bar* icons. The bar is docked at the bottom centre
 * of the chart on every screen width; it has no drag handling — the
 * "bar drag" named in the Step 5 plan does not exist in the current
 * code (position is fixed: left 50%, bottom 8). barRef is owned by
 * Chart (its object-list outside-click effect reads it) and passed
 * in; barIgnoreClicksUntilRef is read-only here — the compat-click
 * guard is owned by the Drawing -> Selected transition (Phase 1
 * state-step3 §3), which sets and clears it.
 *
 * Templates live here; Chart keeps a mirror (onTemplatesChange) for
 * the settings dialog, which also applies templates — it reaches
 * this component's applyTemplate through the imperative handle.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from 'react';
import ColorPicker from '@/components/ColorPicker';
import type { DialogTab } from '@/components/OverlaySettingsDialog';
import { LINE_STYLE_OPTIONS } from '@/lib/chart-config';
import type { AlignMode } from '@/lib/drawing-align';
import { hexToRgba } from '@/lib/chart-theme';
import { TEXT_ANNOTATION_NAME } from '@/lib/drawing-model';
import type {
  OverlayTemplate,
  OverlayTemplates,
} from '@/lib/drawing-persistence';
import type { LastOverlayStyle } from '@/lib/store';
import type { SelectedOverlayState } from './Chart';

/** Patch shape accepted by Chart's applyEdit (same as there). */
export type SelectionEditPatch = Partial<
  Omit<SelectedOverlayState, 'id' | 'name' | 'isRect'>
>;

/** Imperative handle: the settings dialog applies templates through it. */
export interface DrawingSelectionToolbarHandle {
  /** Apply a saved template's style to the selected overlay. */
  applyTemplate: (tpl: OverlayTemplate) => void;
}

export interface DrawingSelectionToolbarProps {
  selected: SelectedOverlayState | null;
  /** Chart-owned ref, attached to the bar element (also read by the
   *  object-list outside-click effect in Chart). */
  barRef: RefObject<HTMLDivElement | null>;
  /** Read-only compat-click guard (owned by Drawing -> Selected). */
  barIgnoreClicksUntilRef: RefObject<number>;
  onApplyEdit: (patch: SelectionEditPatch, pushHistory?: boolean) => void;
  onDelete: () => void;
  /** Stage B: clone the selection in place (copySelected). */
  onClone: () => void;
  /** Stage B: visual order (bring to front / send to back). */
  onBringToFront: () => void;
  onSendToBack: () => void;
  /**
   * Stage C: canvas multi-select (Ctrl/Cmd/Shift+click). Empty =
   * single mode. When length > 1 (and multiInfo is non-null) the
   * bar renders the compact multi mode: only the controls common
   * to every member (colour, line style, width, lock, hide, clone,
   * delete). The primary selection (`selected`) still supplies the
   * displayed colour / width / style.
   */
  multiIds?: string[];
  multiInfo?: {
    count: number;
    allLocked: boolean;
    allVisible: boolean;
  } | null;
  onMultiApplyEdit?: (
    patch: SelectionEditPatch,
    pushHistory?: boolean,
  ) => void;
  onMultiDelete?: () => void;
  onMultiClone?: () => void;
  onMultiLock?: (lock: boolean) => void;
  onMultiVisible?: (visible: boolean) => void;
  onMultiDeselect?: () => void;
  /** Area 3: align / distribute the multi-selection (one history step). */
  onMultiAlign?: (mode: AlignMode | 'distributeH' | 'distributeV') => void;
  onDeselect: () => void;
  onOpenDialog: (id: string, tab: DialogTab) => void;
  /** Opacity-slider history guard (one push per drag, owned by Chart). */
  onOpacitySliderStart: () => void;
  onOpacitySliderEnd: () => void;
  /** Template persistence (Step 3), via Chart's instance. */
  loadTemplates: () => OverlayTemplates;
  saveTemplates: (next: OverlayTemplates) => void;
  /** Default template per tool type, via Chart's instance. */
  loadTemplateDefaults: () => Record<string, string>;
  saveTemplateDefaults: (next: Record<string, string>) => void;
  /** Mirror notification so Chart's dialog sees template changes. */
  onTemplatesChange: (next: OverlayTemplates) => void;
}

/** Small 20px stroke icons for the floating bar (icon-only). */
const BAR_ICON_PROPS = {
  width: 20,
  height: 20,
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function BarLockIcon({ locked }: { locked: boolean }) {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <rect x="4.5" y="9" width="11" height="8" rx="1.5" />
      {locked ? (
        <path d="M6.5 9V7a3.5 3.5 0 0 1 7 0v2" />
      ) : (
        <path d="M6.5 9V7a3.5 3.5 0 0 1 6.9-.8" />
      )}
    </svg>
  );
}

function BarEyeIcon({ hidden }: { hidden: boolean }) {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z" />
      <circle cx="10" cy="10" r="2.5" />
      {hidden && <line x1="3.5" y1="3.5" x2="16.5" y2="16.5" />}
    </svg>
  );
}

/** Proper cog: toothed ring + centre hole. The old circle-and-spokes
 *  read as a sun on phones. Also used by Chart's top-right
 *  appearance button, so it is exported. */
export function BarGearIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <circle cx="10" cy="10" r="6" />
      <circle cx="10" cy="10" r="2.6" />
      <g fill="currentColor" stroke="none">
        <rect x="8.8" y="2" width="2.4" height="2.8" rx="0.6" />
        <rect x="8.8" y="15.2" width="2.4" height="2.8" rx="0.6" />
        <rect x="2" y="8.8" width="2.8" height="2.4" rx="0.6" />
        <rect x="15.2" y="8.8" width="2.8" height="2.4" rx="0.6" />
        <rect
          x="13.4"
          y="4.2"
          width="2.4"
          height="2.4"
          rx="0.6"
          transform="rotate(45 14.6 5.4)"
        />
        <rect
          x="4.2"
          y="4.2"
          width="2.4"
          height="2.4"
          rx="0.6"
          transform="rotate(45 5.4 5.4)"
        />
        <rect
          x="4.2"
          y="13.4"
          width="2.4"
          height="2.4"
          rx="0.6"
          transform="rotate(45 5.4 14.6)"
        />
        <rect
          x="13.4"
          y="13.4"
          width="2.4"
          height="2.4"
          rx="0.6"
          transform="rotate(45 14.6 14.6)"
        />
      </g>
    </svg>
  );
}

/** Pencil icon, matching TV's floating-bar colour button: the
 *  pencil opens the colour picker; the bar under it (rendered by
 *  the button, not the icon) shows the current line colour. */
function BarPencilIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" />
    </svg>
  );
}

/** Template icon: 2×2 rounded grid (田), matching TV's template button. */
function BarTemplateIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <rect x="3.5" y="3.5" width="6" height="6" rx="1.5" />
      <rect x="10.5" y="3.5" width="6" height="6" rx="1.5" />
      <rect x="3.5" y="10.5" width="6" height="6" rx="1.5" />
      <rect x="10.5" y="10.5" width="6" height="6" rx="1.5" />
    </svg>
  );
}

function BarTrashIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <path d="M4 5.5h12M8 5.5V4h4v1.5M6.5 5.5l.8 10.5h5.4l.8-10.5M10 8.5v5" />
    </svg>
  );
}

/** 6-dot grip (2×3), drags the floating bar. */
function BarGripIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <g fill="currentColor" stroke="none">
        <circle cx="7.5" cy="6" r="1.2" />
        <circle cx="12.5" cy="6" r="1.2" />
        <circle cx="7.5" cy="10" r="1.2" />
        <circle cx="12.5" cy="10" r="1.2" />
        <circle cx="7.5" cy="14" r="1.2" />
        <circle cx="12.5" cy="14" r="1.2" />
      </g>
    </svg>
  );
}

/** Copy / clone icon (two overlapping squares). */
function BarCopyIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <path d="M13 7V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h1" />
    </svg>
  );
}

/** Align icon: left-aligned bars of different lengths. */
function BarAlignIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <line x1="3" y1="5" x2="17" y2="5" />
      <line x1="3" y1="10" x2="12" y2="10" />
      <line x1="3" y1="15" x2="15" y2="15" />
    </svg>
  );
}

/** Text icon (T). */
function BarTextIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <path d="M4.5 5.5h11M10 5.5v9" />
    </svg>
  );
}

/** Fill icon (half-filled square). */
function BarFillIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <rect x="4" y="4" width="12" height="12" rx="2" />
      <path
        d="M4 12h12v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

/** Horizontal "⋯" (more menu). */
function BarDotsIcon() {
  return (
    <svg {...BAR_ICON_PROPS} aria-hidden="true">
      <g fill="currentColor" stroke="none">
        <circle cx="4.5" cy="10" r="1.4" />
        <circle cx="10" cy="10" r="1.4" />
        <circle cx="15.5" cy="10" r="1.4" />
      </g>
    </svg>
  );
}

/** Line-width rows in the line-style panel (TV: width lives with the style). */
const LINE_WIDTH_OPTIONS = [1, 2, 3, 4];

/** Closed shapes with a fill switch (mirrors the settings dialog):
 *  rectangle (rectFill), ellipse / triangle (fill), retracement
 *  (fibBackground). Stage F: the fill colour is independent
 *  (extendData.fillColor, null = follow the line colour), so the
 *  panel carries the on/off switch + the opacity slider + a fill
 *  colour picker. */
type FillKind = 'rect' | 'shape' | 'fib' | null;
function fillKindFor(name: string): FillKind {
  if (name === 'rectangle') return 'rect';
  if (name === 'ellipse' || name === 'triangle') return 'shape';
  if (name === 'fibonacciRetracement') return 'fib';
  return null;
}

/** Stage G prediction/measure tools: their labels are intrinsic, so
 *  they have no template seeds — hide the template button for them
 *  (it would open an empty panel). */
const PREDICTION_TOOL_NAMES: ReadonlySet<string> = new Set([
  'infoLine',
  'trendAngle',
  'priceRange',
  'dateRange',
  'datePriceRange',
]);

// Stage B: floating-bar position (centre-x + top, px, relative to
// the chart wrapper). Persisted in localStorage; default top-centre.
const SELECTION_BAR_POS_KEY = 'ptt:selection-bar-pos';
const SELECTION_BAR_DEFAULT_TOP = 8;

function loadSelectionBarPos(): { x: number; y: number } | null {
  try {
    const raw = localStorage.getItem(SELECTION_BAR_POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof p.x !== 'number' || typeof p.y !== 'number') return null;
    return { x: p.x, y: p.y };
  } catch {
    return null;
  }
}

function saveSelectionBarPos(p: { x: number; y: number }): void {
  try {
    localStorage.setItem(SELECTION_BAR_POS_KEY, JSON.stringify(p));
  } catch {
    // Private mode / quota: the bar still drags, just not persisted.
  }
}

/** Clamp the bar (left = centre x) inside the wrapper. */
function clampSelectionBarPos(
  p: { x: number; y: number },
  parentW: number,
  parentH: number,
  barW: number,
  barH: number,
): { x: number; y: number } {
  return {
    x: Math.min(Math.max(p.x, barW / 2), Math.max(barW / 2, parentW - barW / 2)),
    y: Math.min(Math.max(p.y, 0), Math.max(0, parentH - barH)),
  };
}

// Floating-bar position: one compact icon bar, docked at the
// bottom centre of the chart on every screen width (desktop now
// matches mobile). It covers the bottom ~50px of the chart while
// open; popovers open upward from it.

const DrawingSelectionToolbar = forwardRef<
  DrawingSelectionToolbarHandle,
  DrawingSelectionToolbarProps
>(function DrawingSelectionToolbar(
  {
    selected,
    barRef,
    barIgnoreClicksUntilRef,
    onApplyEdit,
    onDelete,
    onClone,
    onBringToFront,
    onSendToBack,
    onDeselect,
    onOpenDialog,
    multiIds,
    multiInfo,
    onMultiApplyEdit,
    onMultiDelete,
    onMultiClone,
    onMultiLock,
    onMultiVisible,
    onMultiDeselect,
    onMultiAlign,
    onOpacitySliderStart,
    onOpacitySliderEnd,
    loadTemplates,
    saveTemplates,
    loadTemplateDefaults,
    saveTemplateDefaults,
    onTemplatesChange,
  }: DrawingSelectionToolbarProps,
  ref,
) {
  /** Which floating-bar popover is open, if any. */
  const [openPanel, setOpenPanel] = useState<
    'color' | 'lineStyle' | 'template' | 'fill' | 'more' | 'align' | null
  >(null);
  /** Overlay style templates, grouped by overlay name (tool type). */
  const [templates, setTemplates] =
    useState<OverlayTemplates>(() => loadTemplates());
  /** Default template per tool type (tool name -> template name). */
  const [templateDefaults, setTemplateDefaults] = useState<
    Record<string, string>
  >(() => loadTemplateDefaults());
  /** Name typed for "save current style as template". */
  const [templateName, setTemplateName] = useState('');
  /** The save-as name row only shows after "儲存繪圖模板為...". */
  const [showSaveAs, setShowSaveAs] = useState(false);
  /** Stage B: bar position (centre-x + top, px, relative to the
   *  chart wrapper). Null until the mount-sync effect below runs
   *  (the parent size is only known on the client); the render
   *  falls back to the old bottom-centre dock until then. */
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  /** Latest position for event handlers (resize / drag end). Written
   *  in effects and event handlers only, never during render. */
  const posRef = useRef(pos);
  /** Stage B: popovers open downward while the bar sits in the top
   *  half of the chart (default position), upward otherwise. */
  const [popoversBelow, setPopoversBelow] = useState(true);
  /** Stage B: active grip drag (pointer capture on the grip). */
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  /** Stage B: position the bar on first selection (saved position,
   *  else top-centre), clamped to the wrapper. Runs once per mount
   *  (pos stays non-null afterwards, so a later selection keeps the
   *  dragged spot); the state is dropped when the bar unmounts on
   *  deselect, and the next mount re-reads storage. */
  useEffect(() => {
    if (selected === null || pos !== null) return;
    const parent = barRef.current?.parentElement;
    const bar = barRef.current;
    if (!parent || !bar) return;
    const next = clampSelectionBarPos(
      loadSelectionBarPos() ?? {
        x: parent.clientWidth / 2,
        y: SELECTION_BAR_DEFAULT_TOP,
      },
      parent.clientWidth,
      parent.clientHeight,
      bar.offsetWidth,
      bar.offsetHeight,
    );
    posRef.current = next;
    setPos(next);
  }, [selected, pos, barRef]);

  /** Stage B: keep the bar inside the wrapper on resize / rotation. */
  useEffect(() => {
    if (selected === null) return;
    const onResize = () => {
      const parent = barRef.current?.parentElement;
      const bar = barRef.current;
      const cur = posRef.current;
      if (!parent || !bar || !cur) return;
      const next = clampSelectionBarPos(
        cur,
        parent.clientWidth,
        parent.clientHeight,
        bar.offsetWidth,
        bar.offsetHeight,
      );
      posRef.current = next;
      setPos(next);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [selected, barRef]);

  /** Stage B: flip the popover direction with the bar's height. */
  useEffect(() => {
    const parent = barRef.current?.parentElement;
    if (selected === null || pos === null || !parent) return;
    setPopoversBelow(pos.y < parent.clientHeight / 2);
  }, [selected, pos, barRef]);

  /** Stage B: grip drag (Pointer Events + setPointerCapture, same
   *  pattern as DrawingBar's floating-bars drag). Position is the
   *  bar centre-x + top, clamped to the wrapper; saved on release. */
  const onGripPointerDown = (e: React.PointerEvent) => {
    const cur = posRef.current;
    if (!cur) return;
    // Pointer capture retargets moves to the grip even when the
    // pointer leaves it; if the pointer is already gone (synthetic
    // events in tests), the drag still tracks by pointerId — same
    // guard as the floating tools bar in DrawingBar.
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Pointer already gone; the drag still tracks by pointerId.
    }
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: cur.x,
      origY: cur.y,
    };
  };
  const onGripPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const parent = barRef.current?.parentElement;
    const bar = barRef.current;
    if (!parent || !bar) return;
    const next = clampSelectionBarPos(
      { x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) },
      parent.clientWidth,
      parent.clientHeight,
      bar.offsetWidth,
      bar.offsetHeight,
    );
    posRef.current = next;
    setPos(next);
  };
  const onGripPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    const cur = posRef.current;
    if (cur) saveSelectionBarPos(cur);
  };

  /** Deselect closes any open popover (was setOpenPanel(null) in
   *  Chart's setSelectedState; the bar unmounts with the selection,
   *  so the panel must not linger for the next selection).
   *  Render-time adjustment (React docs "Adjusting state when a
   *  prop changes"): no effect, so no cascading render after
   *  commit. Covers every path that makes selected null, because
   *  it keys off the rendered prop, not a call site. The guard
   *  prevents a loop: once null, the next render skips the call. */
  if (selected === null && openPanel !== null) {
    setOpenPanel(null);
  }

  /** Close any open floating-bar popover when clicking outside the bar. */
  useEffect(() => {
    if (openPanel === null) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) setOpenPanel(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [openPanel, barRef]);

  const togglePanel = (
    panel: 'color' | 'lineStyle' | 'template' | 'fill' | 'more' | 'align',
  ) => {
    setOpenPanel((cur) => (cur === panel ? null : panel));
    // The save-as name row only lives inside the template menu:
    // switching panels (or closing) hides it.
    setShowSaveAs(false);
  };

  /** Apply a saved template's style to the selected overlay.
   *  Memoised so the imperative handle's dependency is stable
   *  (otherwise useImperativeHandle would re-run every render). */
  const applyTemplate = useCallback(
    (tpl: OverlayTemplate) => {
      onApplyEdit({
        color: tpl.style.color,
        opacity: tpl.style.opacity,
        size: tpl.style.size,
        style: tpl.style.style,
        fillOpacity: tpl.style.fillOpacity,
        // Stage F: a template without an explicit fill colour clears
        // it (the fill follows the line colour again).
        fillColor: tpl.style.fillColor ?? null,
      });
      setOpenPanel(null);
      setShowSaveAs(false);
    },
    [onApplyEdit],
  );

  useImperativeHandle(ref, () => ({ applyTemplate }), [applyTemplate]);

  /** Save the selected overlay's current style as a template. A
   *  duplicate name overwrites the existing template in place. */
  const saveTemplate = () => {
    const cur = selected;
    if (!cur) return;
    const name = templateName.trim();
    if (!name) return;
    const style: LastOverlayStyle = {
      color: cur.color,
      opacity: cur.opacity,
      size: cur.size,
      style: cur.style,
      fillOpacity: cur.fillOpacity,
      // Stage F: the template stores the fill colour (absent = the
      // fill follows the line colour). Line tools carry null here,
      // which JSON drops.
      fillColor: cur.fillColor ?? undefined,
    };
    setTemplates((prev) => {
      const group = prev[cur.name] ?? [];
      const idx = group.findIndex((t) => t.name === name);
      const nextGroup =
        idx >= 0
          ? group.map((t, i) => (i === idx ? { name, style } : t))
          : [...group, { name, style }];
      const next = { ...prev, [cur.name]: nextGroup };
      saveTemplates(next);
      onTemplatesChange(next);
      return next;
    });
    setTemplateName('');
    setShowSaveAs(false);
  };

  /** Delete a saved template from the selected overlay's group. A
   *  deleted default stops being the default for that tool type. */
  const deleteTemplate = (name: string) => {
    const cur = selected;
    if (!cur) return;
    if (templateDefaults[cur.name] === name) {
      setTemplateDefaults((prev) => {
        const next = { ...prev };
        delete next[cur.name];
        saveTemplateDefaults(next);
        return next;
      });
    }
    setTemplates((prev) => {
      const group = (prev[cur.name] ?? []).filter((t) => t.name !== name);
      const next = { ...prev };
      if (group.length > 0) next[cur.name] = group;
      else delete next[cur.name];
      saveTemplates(next);
      onTemplatesChange(next);
      return next;
    });
  };

  /** Set (or clear, with null) the default template for the
   *  selected overlay's tool type. The default applies to new
   *  drawings of that type (armOverlay) and to "套用預設繪圖範本". */
  const setDefaultTemplate = (name: string | null) => {
    const cur = selected;
    if (!cur) return;
    setTemplateDefaults((prev) => {
      const next = { ...prev };
      if (name === null) delete next[cur.name];
      else next[cur.name] = name;
      saveTemplateDefaults(next);
      return next;
    });
  };

  /** Apply the default template for the selected overlay's tool type. */
  const applyDefaultTemplate = () => {
    const cur = selected;
    if (!cur) return;
    const name = templateDefaults[cur.name];
    if (!name) return;
    const tpl = (templates[cur.name] ?? []).find((t) => t.name === name);
    if (tpl) applyTemplate(tpl);
  };

  if (selected === null) return null;

  /** Stage C: compact multi mode — only the controls common to
   *  every member. The primary selection still supplies the
   *  displayed colour / width / style. */
  const isMulti =
    multiIds !== undefined && multiIds.length > 1 && multiInfo !== null;
  /** Stage C: the edit callback for the colour / line-style
   *  popovers — the multi batch version in multi mode. */
  const applyEditForPanels = isMulti
    ? (patch: SelectionEditPatch, pushHistory?: boolean) =>
        onMultiApplyEdit?.(patch, pushHistory)
    : onApplyEdit;

  /** Stage B: fill switch for closed shapes (null for line tools). */
  const fillKind = fillKindFor(selected.name);
  const fillOn =
    fillKind === 'rect'
      ? selected.rectFill
      : fillKind === 'shape'
        ? selected.fill
        : fillKind === 'fib'
          ? selected.fibBackground
          : false;
  const toggleFill = () => {
    if (fillKind === 'rect') onApplyEdit({ rectFill: !selected.rectFill });
    else if (fillKind === 'shape') onApplyEdit({ fill: !selected.fill });
    else if (fillKind === 'fib')
      onApplyEdit({ fibBackground: !selected.fibBackground });
  };
  /** Stage B: popovers open downward while the bar sits in the
   *  top half of the chart (its default spot), upward otherwise. */
  const panelClass = popoversBelow
    ? 'absolute left-0 top-full z-40 mt-1'
    : 'absolute bottom-full left-0 z-40 mb-1';
  /** Stage B: the ⋯ menu opens the settings dialog on the same tab
   *  as the gear button. */
  const settingsTab: DialogTab =
    selected.name === TEXT_ANNOTATION_NAME ? 'text' : 'style';

  return (
    <div
      ref={barRef}
      data-testid="floating-bar"
      onClickCapture={(e) => {
        // Swallow the compatibility click from the tap that ended
        // the draw (see barIgnoreClicksUntilRef, owned by the
        // Drawing -> Selected transition): the bar renders under
        // the finger before that click lands.
        if (Date.now() < barIgnoreClicksUntilRef.current) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
      className="absolute z-20 flex max-w-full flex-nowrap items-center gap-1 rounded-md border border-tv-border bg-[#1e222d]/75 px-2 py-1.5 text-xs text-[#d1d4dc] shadow-lg backdrop-blur-xl max-md:flex-wrap"
      // Stage B: draggable (grip) — left is the bar centre-x, top
      // is the bar top, both px relative to the chart wrapper.
      // Before the mount-sync effect runs, fall back to the old
      // bottom-centre dock.
      style={
        pos !== null
          ? { left: pos.x, top: pos.y, transform: 'translateX(-50%)' }
          : { left: '50%', bottom: 8, transform: 'translateX(-50%)' }
      }
    >
      {/* Stage B: drag grip (pointer capture, same pattern as
          DrawingBar's floating bars). */}
      <div
        data-testid="floating-bar-grip"
        role="button"
        aria-label="拖動選取列"
        title="拖動選取列"
        onPointerDown={onGripPointerDown}
        onPointerMove={onGripPointerMove}
        onPointerUp={onGripPointerUp}
        onPointerCancel={onGripPointerUp}
        className="flex h-9 w-5 shrink-0 cursor-grab touch-none items-center justify-center text-[#787b86] active:cursor-grabbing"
      >
        <BarGripIcon />
      </div>
      {/* Stage C: multi-selection count (multi mode only). */}
      {isMulti && multiInfo != null && (
        <span
          data-testid="floating-bar-multi-count"
          className="shrink-0 whitespace-nowrap px-1 font-semibold text-[#d1d4dc]"
        >
          已選 {multiInfo.count} 個
        </span>
      )}
      {/* A standalone text annotation has no line to style: hide
          the colour / line-style controls for it. */}
      {selected.name !== TEXT_ANNOTATION_NAME && (
        <>
          {/* Template button (first, icon-only). A text
              annotation has no line to style, so it gets no
              template button either (same as the colour /
              line-style controls). Stage C: no templates in multi
              mode (templates are per tool type). */}
          {!isMulti && !PREDICTION_TOOL_NAMES.has(selected.name) && (
          <button
            title="範本"
            aria-label="範本"
            onClick={() => togglePanel('template')}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated ${
              openPanel === 'template' ? 'bg-white/10' : ''
            }`}
          >
            <BarTemplateIcon />
          </button>
          )}
          {/* TV-style colour button: pencil + current-colour bar. */}
          <button
            title={`顏色 ${selected.color}（不透明度 ${Math.round(selected.opacity * 100)}%）`}
            aria-label="顏色"
            onClick={() => togglePanel('color')}
            className={`flex h-9 w-9 shrink-0 flex-col items-center justify-center gap-[3px] rounded-sm hover:bg-tv-elevated ${
              openPanel === 'color' ? 'bg-white/10' : ''
            }`}
          >
            <BarPencilIcon />
            <span
              className="block h-[3px] w-5 rounded-full"
              style={{ backgroundColor: selected.color }}
            />
          </button>
          {/* Icon-only line style (no label, no widths). */}
          <button
            title="線形"
            aria-label="線形"
            onClick={() => togglePanel('lineStyle')}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated ${
              openPanel === 'lineStyle' ? 'bg-white/10' : ''
            }`}
          >
            <span
              className="block w-6 border-t-2"
              style={{
                borderTopColor: hexToRgba(
                  selected.color,
                  selected.opacity,
                ),
                borderTopStyle:
                  selected.style === 'solid'
                    ? 'solid'
                    : selected.style === 'dashed'
                      ? 'dashed'
                      : 'dotted',
              }}
            />
          </button>
          {/* Stage B: fill switch for closed shapes only (line tools
              have nothing to fill). Stage F: the fill colour is
              independent now (see the fill panel below); this button
              only toggles the fill + opens the panel. Stage C: no
              fill in multi mode (fill is per tool type). */}
          {fillKind !== null && !isMulti && (
            <button
              title={
                fillKind === 'fib'
                  ? `背景填色${fillOn ? '（已開啟）' : '（已關閉）'}`
                  : `填色${fillOn ? '（已開啟）' : '（已關閉）'}`
              }
              aria-label={fillKind === 'fib' ? '背景填色' : '填色'}
              aria-pressed={fillOn}
              data-testid="floating-bar-fill"
              onClick={() => togglePanel('fill')}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated ${
                openPanel === 'fill' ? 'bg-white/10' : ''
              } ${fillOn ? 'text-[#2962ff]' : ''}`}
            >
              <BarFillIcon />
            </button>
          )}
        </>
      )}
      {/* Stage B: text button (opens the dialog on the text tab) and
          clone button (copySelected, in place). Both show for every
          tool type, including text annotations. Stage C: no text
          button in multi mode (the dialog edits the primary only). */}
      {!isMulti && (
      <button
        title="文字"
        aria-label="文字"
        data-testid="floating-bar-text"
        onClick={() => onOpenDialog(selected.id, 'text')}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated"
      >
        <BarTextIcon />
      </button>
      )}
      <button
        title="複製"
        aria-label="複製"
        data-testid="floating-bar-clone"
        onClick={() => {
          if (isMulti) onMultiClone?.();
          else onClone();
        }}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated"
      >
        <BarCopyIcon />
      </button>
      {/* Area 3: align / distribute (multi mode only). Opens the
          align panel below; align needs 2+ members, distribute 3+. */}
      {isMulti && (
      <button
        title="對齊"
        aria-label="對齊"
        data-testid="floating-bar-align"
        onClick={() => togglePanel('align')}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated ${
          openPanel === 'align' ? 'bg-white/10' : ''
        }`}
      >
        <BarAlignIcon />
      </button>
      )}
      {/* Stage B: "⋯" menu — visual order, clone, lock, hide,
          settings, delete. Stage C: no ⋯ menu in multi mode (its
          actions are per-overlay). */}
      {!isMulti && (
      <button
        title="更多"
        aria-label="更多"
        aria-expanded={openPanel === 'more'}
        data-testid="floating-bar-more"
        onClick={() => togglePanel('more')}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated ${
          openPanel === 'more' ? 'bg-white/10' : ''
        }`}
      >
        <BarDotsIcon />
      </button>
      )}
      {/* Icon-only lock / hide / settings / delete. Stage C: in
          multi mode the lock / hide toggles apply to the whole
          batch (lock all when not all locked, show all when not
          all visible). */}
      <button
        title={
          isMulti
            ? multiInfo?.allLocked
              ? '全部已鎖定（點按全部解鎖）'
              : '鎖定全部'
            : selected.lock
              ? '已鎖定（點按解鎖）'
              : '鎖定（點按鎖定）'
        }
        aria-label={
          isMulti
            ? multiInfo?.allLocked
              ? '全部已鎖定'
              : '鎖定全部'
            : selected.lock
              ? '已鎖定'
              : '鎖定'
        }
        onClick={() => {
          if (isMulti) onMultiLock?.(!multiInfo?.allLocked);
          else onApplyEdit({ lock: !selected.lock });
        }}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated"
      >
        <BarLockIcon
          locked={isMulti ? (multiInfo?.allLocked ?? false) : selected.lock}
        />
      </button>
      <button
        title={
          isMulti
            ? multiInfo?.allVisible
              ? '隱藏全部'
              : '顯示全部'
            : selected.visible
              ? '隱藏'
              : '顯示'
        }
        aria-label={
          isMulti
            ? multiInfo?.allVisible
              ? '隱藏全部'
              : '顯示全部'
            : selected.visible
              ? '隱藏'
              : '顯示'
        }
        onClick={() => {
          if (isMulti) onMultiVisible?.(!multiInfo?.allVisible);
          else onApplyEdit({ visible: !selected.visible });
        }}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated"
      >
        <BarEyeIcon
          hidden={
            isMulti ? !(multiInfo?.allVisible ?? true) : !selected.visible
          }
        />
      </button>
      {!isMulti && (
      <button
        title="設定"
        aria-label="設定"
        onClick={() =>
          onOpenDialog(
            selected.id,
            selected.name === TEXT_ANNOTATION_NAME ? 'text' : 'style',
          )
        }
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated"
      >
        <BarGearIcon />
      </button>
      )}
      <button
        title="刪除"
        aria-label="刪除"
        onClick={() => {
          if (isMulti) onMultiDelete?.();
          else onDelete();
        }}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm text-[#ef5350] hover:bg-tv-elevated"
      >
        <BarTrashIcon />
      </button>
      <button
        onClick={() => {
          if (isMulti) onMultiDeselect?.();
          else onDeselect();
        }}
        aria-label="取消選取"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm hover:bg-tv-elevated"
      >
        ✕
      </button>
      {openPanel === 'color' && (
        <div className={panelClass}>
          <ColorPicker
            color={selected.color}
            opacity={selected.opacity}
            frosted
            // Picking a color closes the panel (same as the line-style
            // panel): leaving it open covers the chart and swallows
            // the next click on the canvas.
            onColorChange={(c) => {
              applyEditForPanels({ color: c });
              setOpenPanel(null);
            }}
            onOpacityChange={(op) => applyEditForPanels({ opacity: op }, false)}
            onOpacityStart={onOpacitySliderStart}
            onOpacityEnd={onOpacitySliderEnd}
          />
        </div>
      )}
      {openPanel === 'lineStyle' && (
        <div
          className={`${panelClass} w-44 rounded-md border border-tv-border bg-[#1e222d]/80 p-1 shadow-xl backdrop-blur-xl`}
        >
          {LINE_STYLE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              onClick={() => {
                applyEditForPanels({ style: opt.id });
                setOpenPanel(null);
              }}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-tv-elevated max-md:py-2.5"
            >
              <span
                className="block w-8 border-t-2"
                style={{
                  borderTopColor: '#d1d4dc',
                  borderTopStyle:
                    opt.id === 'solid'
                      ? 'solid'
                      : opt.id === 'dashed'
                        ? 'dashed'
                        : 'dotted',
                }}
              />
              <span>{opt.label}</span>
              {selected.style === opt.id && (
                <span className="ml-auto text-[#2962ff]">✓</span>
              )}
            </button>
          ))}
          {/* Stage B: line width 1–4px (TV puts width with the style).
              Writes `size` via applyEdit; the sample shows the width
              in the current line colour. */}
          <div className="border-t border-tv-border pt-1">
            <div className="px-2 pb-1 pt-1 text-xs text-tv-muted">
              線寬
            </div>
            {LINE_WIDTH_OPTIONS.map((w) => (
              <button
                key={w}
                data-testid={`floating-bar-width-${w}`}
                onClick={() => {
                  applyEditForPanels({ size: w });
                  setOpenPanel(null);
                }}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-tv-elevated max-md:py-2.5"
              >
                <span
                  className="block w-8 rounded-full"
                  style={{
                    height: w,
                    backgroundColor: hexToRgba(
                      selected.color,
                      selected.opacity,
                    ),
                  }}
                />
                <span>{w}px</span>
                {selected.size === w && (
                  <span className="ml-auto text-[#2962ff]">✓</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
      {openPanel === 'align' && (
        <div
          className={`${panelClass} w-44 rounded-md border border-tv-border bg-[#1e222d]/80 p-1 shadow-xl backdrop-blur-xl`}
        >
          {(
            [
              ['left', '靠左對齊'],
              ['right', '靠右對齊'],
              ['top', '靠上對齊'],
              ['bottom', '靠下對齊'],
              ['centerH', '水平置中'],
              ['centerV', '垂直置中'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              data-testid={`floating-bar-align-${mode}`}
              disabled={(multiInfo?.count ?? 0) < 2}
              onClick={() => {
                onMultiAlign?.(mode);
                setOpenPanel(null);
              }}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-tv-elevated disabled:opacity-40 max-md:py-2.5"
            >
              <span>{label}</span>
            </button>
          ))}
          <div className="border-t border-tv-border pt-1">
            {(
              [
                ['distributeH', '水平等距分布'],
                ['distributeV', '垂直等距分布'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                data-testid={`floating-bar-align-${mode}`}
                disabled={(multiInfo?.count ?? 0) < 3}
                onClick={() => {
                  onMultiAlign?.(mode);
                  setOpenPanel(null);
                }}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-tv-elevated disabled:opacity-40 max-md:py-2.5"
              >
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {openPanel === 'template' && (
        <div
          className={`${panelClass} w-60 rounded-md border border-tv-border bg-[#1e222d]/80 p-1 shadow-xl backdrop-blur-xl`}
        >
          {/* TV-style menu: save-as + apply default first. */}
          <button
            onClick={() => setShowSaveAs((v) => !v)}
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated max-md:py-2.5"
          >
            儲存繪圖模板為...
          </button>
          <button
            onClick={applyDefaultTemplate}
            disabled={templateDefaults[selected.name] === undefined}
            title={
              templateDefaults[selected.name] === undefined
                ? '尚未設定預設範本（在範本旁按 ☆ 設為預設）'
                : `套用預設範本 ${templateDefaults[selected.name]}`
            }
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated disabled:opacity-40 max-md:py-2.5"
          >
            套用預設繪圖範本
            {templateDefaults[selected.name] !== undefined && (
              <span className="ml-auto text-xs text-tv-muted">
                {templateDefaults[selected.name]}
              </span>
            )}
          </button>
          {showSaveAs && (
            <div className="flex items-center gap-1 border-t border-tv-border px-1 pb-1 pt-2">
              <input
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveTemplate();
                }}
                placeholder="範本名稱"
                aria-label="範本名稱"
                autoFocus
                className="min-w-0 flex-1 rounded-sm border border-white/20 bg-transparent px-2 py-1.5 text-xs text-[#d1d4dc] placeholder:text-tv-muted focus:border-[#2962ff] focus:outline-none"
              />
              <button
                onClick={saveTemplate}
                disabled={templateName.trim() === ''}
                className="shrink-0 rounded-sm bg-[#2962ff] px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
              >
                儲存
              </button>
            </div>
          )}
          {(templates[selected.name] ?? []).length > 0 && (
            <div className="max-h-48 overflow-y-auto border-t border-tv-border pt-1">
              {(templates[selected.name] ?? []).map((tpl) => {
                const isDefault =
                  templateDefaults[selected.name] === tpl.name;
                return (
                  <div
                    key={tpl.name}
                    className="flex items-center gap-1 rounded-sm px-1 py-1 hover:bg-tv-elevated"
                  >
                    <button
                      onClick={() => applyTemplate(tpl)}
                      title={`套用範本 ${tpl.name}`}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left"
                    >
                      <span
                        className="block h-4 w-4 shrink-0 rounded-[2px]"
                        style={{
                          backgroundColor: hexToRgba(
                            tpl.style.color,
                            tpl.style.opacity,
                          ),
                        }}
                      />
                      <span className="truncate text-xs">{tpl.name}</span>
                      {isDefault && (
                        <span className="shrink-0 rounded bg-[#2962ff]/20 px-1 text-[10px] text-[#2962ff]">
                          預設
                        </span>
                      )}
                    </button>
                    <button
                      onClick={() =>
                        setDefaultTemplate(isDefault ? null : tpl.name)
                      }
                      title={isDefault ? '取消預設範本' : '設為預設範本'}
                      aria-label={
                        isDefault
                          ? `取消預設範本 ${tpl.name}`
                          : `設為預設範本 ${tpl.name}`
                      }
                      className={`shrink-0 rounded-sm px-1.5 py-0.5 text-sm hover:bg-tv-elevated ${
                        isDefault ? 'text-[#f0b90b]' : 'text-tv-muted'
                      }`}
                    >
                      {isDefault ? '★' : '☆'}
                    </button>
                    <button
                      onClick={() => deleteTemplate(tpl.name)}
                      title={`刪除範本 ${tpl.name}`}
                      aria-label={`刪除範本 ${tpl.name}`}
                      className="shrink-0 rounded-sm px-1.5 py-0.5 text-xs text-[#ef5350] hover:bg-tv-elevated"
                    >
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {(templates[selected.name] ?? []).length === 0 && !showSaveAs && (
            <div className="px-2 py-2 text-xs text-tv-muted">
              尚未儲存範本
            </div>
          )}
        </div>
      )}
      {/* Stage B: fill panel for closed shapes (rectangle / ellipse /
          triangle / retracement). The fill colour is the main line
          colour; the panel carries the on/off switch + the opacity
          slider (same one-push-per-drag guard as the colour panel's
          opacity slider). */}
      {openPanel === 'fill' && fillKind !== null && (
        <div
          className={`${panelClass} w-56 rounded-md border border-tv-border bg-[#1e222d]/80 p-2 shadow-xl backdrop-blur-xl`}
        >
          <label className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1.5 text-sm hover:bg-tv-elevated">
            <input
              type="checkbox"
              checked={fillOn}
              onChange={toggleFill}
              className="accent-[#2962ff]"
            />
            {fillKind === 'fib' ? '背景填色' : '填色'}
          </label>
          {fillOn && (
            <div className="px-1 pb-1 pt-1">
              <div className="mb-1 text-xs text-tv-muted">
                填色不透明度 {Math.round(selected.fillOpacity * 100)}%
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={selected.fillOpacity}
                aria-label="填色不透明度"
                data-testid="floating-bar-fill-opacity"
                onPointerDown={onOpacitySliderStart}
                onPointerUp={onOpacitySliderEnd}
                onChange={(e) =>
                  onApplyEdit(
                    { fillOpacity: Number(e.target.value) },
                    false,
                  )
                }
                className="w-full accent-[#2962ff]"
              />
            </div>
          )}
          {fillOn && (
            <div className="px-1 pb-1 pt-1">
              <div className="mb-1 text-xs text-tv-muted">填色顏色</div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={selected.fillColor ?? selected.color}
                  aria-label="填色顏色"
                  data-testid="floating-bar-fill-color"
                  onChange={(e) =>
                    onApplyEdit({ fillColor: e.target.value }, false)
                  }
                  className="h-6 w-8 cursor-pointer bg-transparent p-0"
                />
                <span className="font-mono text-xs uppercase">
                  {selected.fillColor ?? selected.color}
                </span>
                {selected.fillColor !== null && (
                  <button
                    onClick={() => onApplyEdit({ fillColor: null })}
                    data-testid="floating-bar-fill-follow"
                    className="rounded border border-tv-border px-2 py-0.5 text-xs hover:bg-tv-elevated"
                  >
                    跟隨線條顏色
                  </button>
                )}
              </div>
              {selected.fillColor === null && (
                <div className="mt-1 text-xs text-tv-muted">
                  填色使用線條顏色
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {/* Stage B: "⋯" menu — visual order, clone, lock, hide,
          settings, delete. Each action closes the menu. */}
      {openPanel === 'more' && (
        <div
          className={`${panelClass} w-48 rounded-md border border-tv-border bg-[#1e222d]/80 p-1 shadow-xl backdrop-blur-xl`}
        >
          <button
            data-testid="floating-bar-more-front"
            onClick={() => {
              onBringToFront();
              setOpenPanel(null);
            }}
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated max-md:py-2.5"
          >
            移到最前
          </button>
          <button
            data-testid="floating-bar-more-back"
            onClick={() => {
              onSendToBack();
              setOpenPanel(null);
            }}
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated max-md:py-2.5"
          >
            移到最後
          </button>
          <button
            data-testid="floating-bar-more-clone"
            onClick={() => {
              onClone();
              setOpenPanel(null);
            }}
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated max-md:py-2.5"
          >
            複製
          </button>
          <button
            data-testid="floating-bar-more-lock"
            onClick={() => {
              onApplyEdit({ lock: !selected.lock });
              setOpenPanel(null);
            }}
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated max-md:py-2.5"
          >
            {selected.lock ? '解鎖' : '鎖定'}
          </button>
          <button
            data-testid="floating-bar-more-hide"
            onClick={() => {
              onApplyEdit({ visible: !selected.visible });
              setOpenPanel(null);
            }}
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated max-md:py-2.5"
          >
            {selected.visible ? '隱藏' : '顯示'}
          </button>
          <button
            data-testid="floating-bar-more-settings"
            onClick={() => {
              onOpenDialog(selected.id, settingsTab);
              setOpenPanel(null);
            }}
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm hover:bg-tv-elevated max-md:py-2.5"
          >
            設定
          </button>
          <button
            data-testid="floating-bar-more-delete"
            onClick={() => {
              onDelete();
              setOpenPanel(null);
            }}
            className="flex w-full items-center rounded-sm px-2 py-2 text-left text-sm text-[#ef5350] hover:bg-tv-elevated max-md:py-2.5"
          >
            刪除
          </button>
        </div>
      )}
    </div>
  );
});

export default DrawingSelectionToolbar;
