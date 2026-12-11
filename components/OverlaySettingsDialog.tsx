'use client';

/**
 * OverlaySettingsDialog.tsx — TradingView-style settings dialog for one
 * drawing (Phase 2). Four tabs (樣式 / 文字 / 座標 / 可見性); the
 * fields switch by tool type. The dialog edits a draft and only writes
 * back on 確認 (Chart.tsx applies it with one overrideOverlay / one
 * history step). The bottom 範本 dropdown applies a saved template
 * (same list as the floating bar's template popover, Chart.tsx
 * loadTemplates); saving a template stays on the floating bar only.
 */

import { useEffect, useState } from 'react';
import ColorPicker from '@/components/ColorPicker';
import {
  GANN_FAN_ANGLES,
  fibHasLevels,
  isFibTool,
  isGannTool,
  isPatternTool,
  isPitchforkTool,
  isPositionTool,
} from '@/lib/chart-theme';
import {
  calcPosition,
  type PositionRiskMode,
  type PositionStatsMode,
} from '@/lib/position-calc';
import {
  LINE_STYLE_OPTIONS,
  TOOL_LABELS_BY_NAME,
  lineFamilyOf,
  type ExtendId,
  type LineEndMarker,
  type LineFamily,
  type LineStyleId,
  type StatsLabelMode,
} from '@/lib/chart-config';
import { DEFAULT_OVERLAY_TEXT, type OverlayText } from '@/lib/store';
import { INTERVALS, INTERVAL_LABELS } from '@/lib/types';

export type DialogTab = 'inputs' | 'style' | 'text' | 'coords' | 'visibility';

/** Complete editable state for one drawing. Built by Chart.tsx from the
 *  selected overlay; returned unchanged except for the user's edits. */
export interface OverlayDialogDraft {
  color: string;
  opacity: number;
  size: number;
  style: LineStyleId;
  extend: ExtendId;
  priceLabel: boolean;
  /** Rectangle: border / middle line / fill. */
  rectBorder: boolean;
  rectMiddleLine: boolean;
  rectFill: boolean;
  /** Closed geometry shapes (ellipse, triangle): fill on/off. */
  fill: boolean;
  fillOpacity: number;
  /** Stage F: explicit fill colour (null = the fill follows the
   *  line colour). Only rectangle / ellipse / triangle /
   *  fibonacciRetracement use it. */
  fillColor: string | null;
  /** Stage F: line-tool end markers / midpoint dot / stats label.
   *  Only segment / straightLine / rayLine / arrow use them. */
  markerStart: LineEndMarker;
  markerEnd: LineEndMarker;
  midDot: boolean;
  statsLabel: StatsLabelMode;
  /** Fibonacci: trend line, per-level colours, level extend, background. */
  fibTrendline: boolean;
  fibLevelColors: string[];
  fibExtend: 'left' | 'right' | 'both';
  fibBackground: boolean;
  /** Fibonacci: show the level price labels. */
  fibLevelText: boolean;
  /** Fibonacci levels (ratios, or sequence numbers for time zones). */
  fibLevels: number[];
  /** Fibonacci: per-level on/off, parallel to fibLevels. */
  fibLevelEnabled: boolean[];
  /** Pitchfork: line extension, median/outer visibility, median bold. */
  pitchExtend: 'none' | 'right' | 'both';
  showMedian: boolean;
  showOuter: boolean;
  medianBold: boolean;
  /** Gann fan: line extension, per-angle visibility, 1x1 bold, angle labels. */
  gannExtend: 'none' | 'right' | 'both';
  gannAnglesEnabled: boolean[];
  gannMainBold: boolean;
  gannAngleText: boolean;
  /** Gann square/box: grid divisions, diagonals, midlines, scale labels. */
  gannGrid: number;
  gannShowDiagonal: boolean;
  gannShowMidlines: boolean;
  gannShowLabels: boolean;
  /** Pattern tools: point labels, neckline, dashed AD/XD, ratios. */
  patternShowLabels: boolean;
  patternShowNeckline: boolean;
  patternShowDashed: boolean;
  patternShowRatios: boolean;
  /** Position tools: target/RR fallback for legacy 2-point saves. */
  posRR: number;
  /** Position tools: calculation inputs + display options. */
  posAccount: number;
  posRiskMode: PositionRiskMode;
  posRisk: number;
  posLeverage: number;
  posLotSize: number;
  posQtyPrecision: number;
  posProfitColor: string;
  posRiskColor: string;
  posTextSize: number;
  posStats: PositionStatsMode;
  posCompact: boolean;
  posShowStats: boolean;
  /** Attached text. null = no text. */
  text: OverlayText | null;
  /** simpleTag only: Y-axis tag text ('' = show the price). Written to
   *  extendData.tagText; the 文字 tab's attached text (ext.text) is a
   *  separate companion annotation — do not confuse the two. */
  tagText: string;
  points: Array<{ timestamp: number; value: number }>;
  /** undefined = shown on every interval. */
  visibleIntervals: string[] | undefined;
  /** Lock / visibility (moved here from the floating bar's lock,
   *  hide and ⋯ actions): draft fields, applied on 確認 with the
   *  rest of the draft (one history step, same override path as
   *  applyEdit). */
  lock: boolean;
  visible: boolean;
}

export interface OverlaySettingsDialogProps {
  /** Overlay name at open (e.g. 'segment', 'rectangle'). */
  toolName: string;
  initial: OverlayDialogDraft;
  /** Loaded candles (for the coordinates tab: bar number -> date). */
  bars: Array<{ timestamp: number }>;
  initialTab?: DialogTab;
  onConfirm: (draft: OverlayDialogDraft) => void;
  onClose: () => void;
  /** One-shot actions (shown in a 更多操作 section below the tab
   *  content, on every tab — the section is not tied to the 樣式
   *  tab so text annotations reach it too). Each runs then closes
   *  the dialog. */
  onCopy?: () => void;
  onBringToFront?: () => void;
  onSendToBack?: () => void;
  onDelete?: () => void;
  /** Saved templates for this tool type (same list as the floating
   *  bar's template popover). The dialog only APPLIES them; saving a
   *  template stays on the floating bar. */
  templates?: Array<{ name: string }>;
  /** Apply a template by name, then close the dialog. */
  onApplyTemplate?: (name: string) => void;
}

const TABS: Array<{ id: DialogTab; label: string }> = [
  { id: 'style', label: '樣式' },
  { id: 'text', label: '文字' },
  { id: 'coords', label: '座標' },
  { id: 'visibility', label: '可見性' },
];

/** Position tools put the Inputs tab first (TV behaviour). */
const POSITION_TABS: Array<{ id: DialogTab; label: string }> = [
  { id: 'inputs', label: '輸入' },
  ...TABS,
];

const TEXT_SIZES = [10, 11, 12, 14, 16, 18, 20, 24];

function formatBarDate(timestamp: number): string {
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const FIELD_LABEL = 'mb-1 block text-xs text-tv-text-2';
const INPUT =
  'w-full rounded border border-tv-border bg-tv-app px-2 py-1.5 text-base text-tv-text outline-none focus:border-[#2962ff]';
const SELECT = `${INPUT} cursor-pointer`;
const CHECK_ROW = 'flex cursor-pointer items-center gap-2 text-sm';

/** One endpoint row in the coordinates tab: price + bar number inputs
 *  with the bar's date shown for cross-checking. Inputs commit on blur
 *  (typing an intermediate value never moves the point). */
function CoordRow({
  label,
  point,
  bars,
  onPointChange,
  priceReadOnly,
  barReadOnly,
}: {
  label: string;
  point: { timestamp: number; value: number };
  bars: Array<{ timestamp: number }>;
  // Partial patch: the parent merges it into the CURRENT draft point
  // (functional setState), so two rapid blurs — e.g. price then bar
  // number in the same tick — cannot clobber each other through a
  // stale point/draft closure.
  onPointChange: (patch: Partial<{ timestamp: number; value: number }>) => void;
  /** Price input is shown disabled: the value is derived from
   *  another point (position p3 = entry price) and editing it
   *  would be a no-op — the time (bar number) stays editable. */
  priceReadOnly?: boolean;
  /** Bar-number input is shown disabled alongside the price: the
   *  point is derived from other points (rectangle midpoints) and
   *  editing either field would be a no-op. */
  barReadOnly?: boolean;
}) {
  const index = bars.findIndex((b) => b.timestamp === point.timestamp);
  const [priceText, setPriceText] = useState(String(point.value));
  const [indexText, setIndexText] = useState(index >= 0 ? String(index) : '');
  const dateText =
    index >= 0
      ? formatBarDate(bars[index].timestamp)
      : `${formatBarDate(point.timestamp)}（未載入）`;
  return (
    <div className="rounded border border-tv-border p-2">
      <div className="mb-2 text-sm font-semibold text-tv-text-strong">{label}</div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className={FIELD_LABEL}>價格</label>
          <input
            type="number"
            step="any"
            value={priceText}
            disabled={priceReadOnly}
            onChange={(e) => setPriceText(e.target.value)}
            onBlur={() => {
              const v = Number(priceText);
              if (!Number.isNaN(v) && Number.isFinite(v)) {
                onPointChange({ value: v });
                setPriceText(String(v));
              } else {
                setPriceText(String(point.value));
              }
            }}
            className={`${INPUT} disabled:opacity-50`}
          />
        </div>
        <div>
          <label className={FIELD_LABEL}>
            K 棒編號（0–{Math.max(0, bars.length - 1)}）
          </label>
          <input
            type="number"
            min={0}
            max={Math.max(0, bars.length - 1)}
            step={1}
            value={indexText}
            disabled={barReadOnly}
            onChange={(e) => setIndexText(e.target.value)}
            onBlur={() => {
              const n = Number(indexText);
              if (
                Number.isInteger(n) &&
                n >= 0 &&
                n < bars.length
              ) {
                onPointChange({ timestamp: bars[n].timestamp });
                setIndexText(String(n));
              } else {
                setIndexText(index >= 0 ? String(index) : '');
              }
            }}
            className={`${INPUT} disabled:opacity-50`}
          />
        </div>
      </div>
      <div className="mt-1 text-xs text-tv-muted">該 K 棒：{dateText}</div>
    </div>
  );
}

/** Endpoint label for the coordinates tab: corner / role per tool. */
function coordLabel(toolName: string, i: number): string {
  if (toolName === 'crossLine') return `#${i + 1}（交點）`;
  // Stage G: the line tools take 起點 / 終點; the range tools take
  // two opposite corners, like the rectangle.
  if (toolName === 'infoLine' || toolName === 'trendAngle')
    return `#${i + 1}（${['起點', '終點'][i] ?? '點'}）`;
  if (
    toolName === 'priceRange' ||
    toolName === 'dateRange' ||
    toolName === 'datePriceRange'
  )
    return `#${i + 1}（角 ${i + 1}）`;
  if (toolName === 'rectangle')
    return `#${i + 1}（${['角 1', '角 2', '上邊中點', '右邊中點', '下邊中點', '左邊中點'][i] ?? '點'}）`;
  if (toolName === 'triangle')
    return `#${i + 1}（角 ${i + 1}）`;
  if (toolName === 'arc')
    return `#${i + 1}（${['起點', '終點', '弧上點'][i] ?? '點'}）`;
  if (toolName === 'curve')
    return `#${i + 1}（${['起點', '控制點', '終點'][i] ?? '點'}）`;
  if (
    toolName === 'fibChannel' ||
    toolName === 'fibFan' ||
    toolName === 'fibArc' ||
    toolName === 'fibSpiral'
  )
    return `#${i + 1}（${['起點', '終點'][i] ?? '點'}）`;
  if (toolName === 'fibTimeZones')
    return `#${i + 1}（${['起點', '間距點'][i] ?? '點'}）`;
  if (toolName === 'fibWedge')
    return `#${i + 1}（${['頂點', '邊界 1', '邊界 2'][i] ?? '點'}）`;
  if (isPitchforkTool(toolName))
    return `#${i + 1}（${['P0', 'P1', 'P2'][i] ?? '點'}）`;
  if (toolName === 'gannFan')
    return `#${i + 1}（${['起點', '方向點'][i] ?? '點'}）`;
  if (toolName === 'gannSquare' || toolName === 'gannBox')
    return `#${i + 1}（${['角 1', '角 2'][i] ?? '點'}）`;
  if (toolName === 'headShoulders')
    return `#${i + 1}（${['左肩', '頭', '右肩', '頸線左', '頸線右'][i] ?? '點'}）`;
  if (toolName === 'elliottImpulse')
    return `#${i + 1}（${['0', '1', '2', '3', '4', '5'][i] ?? '點'}）`;
  if (toolName === 'elliottCorrection')
    return `#${i + 1}（${['0', 'A', 'B', 'C'][i] ?? '點'}）`;
  if (toolName === 'abcdPattern')
    return `#${i + 1}（${['A', 'B', 'C', 'D'][i] ?? '點'}）`;
  if (toolName === 'xabcdPattern')
    return `#${i + 1}（${['X', 'A', 'B', 'C', 'D'][i] ?? '點'}）`;
  if (toolName === 'threeDrives')
    return `#${i + 1}（${['驅動 1', '回調', '驅動 2', '回調', '驅動 3', '終點'][i] ?? '點'}）`;
  if (toolName === 'path' || toolName === 'pen')
    return `#${i + 1}（點 ${i + 1}）`;
  if (isPositionTool(toolName))
    return `#${i + 1}（${['入場左端', '目標', '停損', '入場右端'][i] ?? '點'}）`;
  return `#${i + 1}（價格，K棒）`;
}

/**
 * Number input that commits on blur (typing an intermediate value
 * never touches the draft). The text follows the value prop when it
 * changes from outside (e.g. the derived target after the entry or
 * stop is edited).
 */
function NumberField({
  label,
  value,
  onCommit,
  step = 'any',
  min,
  max,
  ariaLabel,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  step?: string | number;
  min?: number;
  max?: number;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(String(value));
  // No useEffect sync: the parent passes key={`${field}-${value}`},
  // so an external value change remounts the field with the new text.
  // The field-name prefix keeps sibling keys distinct even when two
  // fields hold the same value (e.g. leverage 1 and risk 1), which
  // previously collided as key={1} and made React warn once per
  // dialog open.
  // The wrapper is flex-1 min-w-0: the risk field sits in a flex row
  // next to the %/amount select, and without a grow the flex item
  // collapsed to its min-content width (18px: padding 16px + border
  // 2px, 0px left for the digits), so the value rendered blank even
  // though the DOM value was "1". In the grid cells flex-1 is inert
  // (grid items ignore flex sizing) and min-w-0 only prevents
  // min-content blowout, so the other seven fields are unaffected.
  // A remount never steals focus mid-typing — the value only changes
  // on this field's own blur commit (focus already left) or, for the
  // derived target price, while the user edits another field.
  return (
    <div className="min-w-0 flex-1">
      {label !== '' && <label className={FIELD_LABEL}>{label}</label>}
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        value={text}
        aria-label={ariaLabel ?? label}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const v = Number(text);
          if (!Number.isNaN(v) && Number.isFinite(v)) {
            onCommit(v);
            setText(String(v));
          } else {
            setText(String(value));
          }
        }}
        className={INPUT}
      />
    </div>
  );
}

export default function OverlaySettingsDialog({
  toolName,
  initial,
  bars,
  initialTab = 'style',
  onConfirm,
  onClose,
  onCopy,
  onBringToFront,
  onSendToBack,
  onDelete,
  templates,
  onApplyTemplate,
}: OverlaySettingsDialogProps) {
  const [tab, setTab] = useState<DialogTab>(initialTab);
  const [draft, setDraft] = useState<OverlayDialogDraft>(initial);
  const family: LineFamily | null = lineFamilyOf(toolName);
  /** Stage F: line tools with end markers / midpoint dot / stats
   *  label (the 'line' family plus arrow). */
  const isLineTool = family === 'line' || toolName === 'arrow';
  const isFib = isFibTool(toolName);
  const isPitchfork = isPitchforkTool(toolName);
  const isGann = isGannTool(toolName);
  const isPattern = isPatternTool(toolName);
  const isGannFan = toolName === 'gannFan';
  /** Gann square / box: grid + diagonals + midlines + labels. */
  const isGannGrid = toolName === 'gannSquare' || toolName === 'gannBox';
  const isRetracement = toolName === 'fibonacciRetracement';
  const isTimeZones = toolName === 'fibTimeZones';
  /** Fib tools with editable levels (all except the spiral). */
  const hasFibLevels = fibHasLevels(toolName);
  /** Fib tools whose level lines extend horizontally (channel, fan). */
  const hasFibExtend =
    toolName === 'fibChannel' || toolName === 'fibFan';
  /** Levels editor text (comma-separated); committed on blur. */
  const [levelsText, setLevelsText] = useState(
    initial.fibLevels.join(', '),
  );
  /** Grid divisions editor text; committed on blur (clamped 1–8). */
  const [gridText, setGridText] = useState(String(initial.gannGrid));
  /** ColorPicker open state for the rows that used to be raw
   *  <input type="color"> (Ryan 2026-12-07: every picker is the
   *  palette-grid + hex-input ColorPicker). Each row is a swatch
   *  button that toggles its picker below the row. */
  const [fillPickerOpen, setFillPickerOpen] = useState(false);
  const [openFibColor, setOpenFibColor] = useState<number | null>(null);
  const [openPosColor, setOpenPosColor] = useState<'tp' | 'sl' | null>(
    null,
  );
  const [textPickerOpen, setTextPickerOpen] = useState(false);
  const commitGrid = () => {
    const n = Math.floor(Number(gridText));
    if (!Number.isFinite(n)) {
      setGridText(String(draft.gannGrid));
      return;
    }
    const clamped = Math.max(1, Math.min(8, n));
    setGridText(String(clamped));
    if (clamped !== draft.gannGrid) patch({ gannGrid: clamped });
  };
  const commitLevels = () => {
    const parsed = levelsText
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    const uniq = [...new Set(parsed)].sort((a, b) => a - b).slice(0, 12);
    if (uniq.length === 0) {
      setLevelsText(draft.fibLevels.join(', '));
      return;
    }
    setLevelsText(uniq.join(', '));
    // Keep each surviving level's on/off flag (matched by value);
    // new levels default to on.
    const nextEnabled = uniq.map((v) => {
      const j = draft.fibLevels.indexOf(v);
      return j >= 0 ? (draft.fibLevelEnabled[j] ?? true) : true;
    });
    patch({ fibLevels: uniq, fibLevelEnabled: nextEnabled });
  };
  const isRect = toolName === 'rectangle';
  /** Closed geometry shapes with a fill switch (ellipse, triangle). */
  const isShape = toolName === 'ellipse' || toolName === 'triangle';
  /** Freehand strokes have too many points for per-point editing.
   *  path / pen are multi-point too, but with at most 50 click-placed
   *  control points they do get a CoordRow each (G-10). */
  const isMultiPoint = toolName === 'brush';
  /** A standalone text annotation has no line to style. */
  const isTextTool = toolName === 'textAnnotation';
  /** Its own Y-axis tag already shows the price. */
  const isSimpleTag = toolName === 'simpleTag';
  const isPriceLine = toolName === 'priceLine';
  /** Long/short position tools: Inputs tab + position style section. */
  const isPosition = isPositionTool(toolName);
  const isLongPosition = toolName === 'longPosition';
  const tabs = isPosition ? POSITION_TABS : TABS;
  /** Signed money, same format as the on-chart position labels:
   *  +$340.21 / -$170.10 (2 decimals, ASCII sign). The preview shows
   *  the final TP/SL P&L from calcPosition (leverage-capped qty). */
  const fmtSignedMoney = (v: number) =>
    `${v < 0 ? '-' : '+'}$${Math.abs(v).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  /** Live quantity preview for the Inputs tab (last close unknown
   *  here, so open P&L is not shown in the dialog). */
  const posPreview =
    isPosition && draft.points.length >= 2
      ? (() => {
          const entry = draft.points[0].value;
          // v2: points[1] = target, points[2] = stop; the fallback
          // covers a legacy 2-point draft (points[1] = stop).
          const hasTarget = draft.points.length >= 3;
          const stop = hasTarget
            ? draft.points[2].value
            : draft.points[1].value;
          const target = hasTarget
            ? draft.points[1].value
            : isLongPosition
              ? entry + draft.posRR * Math.abs(entry - stop)
              : entry - draft.posRR * Math.abs(entry - stop);
          return calcPosition(draft, isLongPosition, entry, stop, target, null);
        })()
      : null;
  /** Update one point's price in the draft (inputs tab price fields). */
  const patchPointValue = (i: number, value: number) => {
    setDraft((d) => {
      const points = d.points.map((p) => ({ ...p }));
      if (i < points.length) {
        points[i] = { ...points[i], value };
      }
      return { ...d, points };
    });
  };
  /** Derived target for a legacy 2-point position (inputs tab display). */
  const derivedTarget =
    isPosition && draft.points.length >= 2
      ? isLongPosition
        ? draft.points[0].value +
          draft.posRR *
            Math.abs(
              draft.points[0].value -
                (draft.points[2]?.value ?? draft.points[1].value),
            )
        : draft.points[0].value -
          draft.posRR *
            Math.abs(
              draft.points[0].value -
                (draft.points[2]?.value ?? draft.points[1].value),
            )
      : 0;
  /** Coordinates tab rows: positions show a 4th derived row
   *  (entry-right end = tEnd at the entry price). */
  const coordRows = isPosition
    ? [
        ...draft.points,
        {
          timestamp:
            draft.points[1]?.timestamp ??
            draft.points[0]?.timestamp ??
            0,
          value: draft.points[0]?.value ?? 0,
        },
      ]
    : draft.points;
  const title = TOOL_LABELS_BY_NAME[toolName] ?? toolName;

  // Escape closes the dialog even when focus is outside it (e.g. on the
  // chart after a double-click opened it — such a keydown never bubbles
  // through the dialog root). The chart's own window handler is a no-op
  // while the dialog is open, so there is no double handling.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const patch = (p: Partial<OverlayDialogDraft>) =>
    setDraft((d) => ({ ...d, ...p }));
  const patchText = (p: Partial<OverlayText>) =>
    setDraft((d) => ({
      ...d,
      text: d.text ? { ...d.text, ...p } : { ...DEFAULT_OVERLAY_TEXT, ...p },
    }));

  /** Stage F: fill colour row, shown inside the rect / shape /
   *  retracement fill sections while the fill is on. Null =
   *  the fill follows the line colour. */
  const fillColorRow = (
    <div>
      <label className={FIELD_LABEL}>填色顏色</label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="dialog-fill-color"
          onClick={() => setFillPickerOpen((v) => !v)}
          aria-label={`填色顏色：${draft.fillColor ?? draft.color}`}
          aria-expanded={fillPickerOpen}
          className={`flex items-center gap-2 rounded border px-2 py-1 ${
            fillPickerOpen
              ? 'border-[#2962ff] bg-[#2962ff]/20'
              : 'border-tv-border hover:bg-tv-elevated'
          }`}
        >
          <span
            className="block h-5 w-5 rounded-[3px] border border-tv-border"
            style={{ backgroundColor: draft.fillColor ?? draft.color }}
          />
          <span className="font-mono text-xs uppercase">
            {draft.fillColor ?? draft.color}
          </span>
        </button>
        {draft.fillColor !== null && (
          <button
            onClick={() => patch({ fillColor: null })}
            className="rounded border border-tv-border px-2 py-0.5 text-xs hover:bg-tv-elevated"
          >
            跟隨線條顏色
          </button>
        )}
      </div>
      {fillPickerOpen && (
        <div className="mt-2">
          <ColorPicker
            color={draft.fillColor ?? draft.color}
            showOpacity={false}
            onColorChange={(c) => patch({ fillColor: c })}
          />
        </div>
      )}
      {draft.fillColor === null && (
        <p className="mt-1 text-xs leading-relaxed text-tv-muted">
          目前跟隨線條顏色。
        </p>
      )}
    </div>
  );

  /** Root key handling: Escape closes; Delete/Backspace/Ctrl+Z must not
   *  reach the chart's global shortcuts while the dialog is open.
   *  Events from editable targets are left alone (typing must work). */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    const editable =
      !!t &&
      (t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable);
    if (editable) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (
      e.key === 'Delete' ||
      e.key === 'Backspace' ||
      ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z'))
    ) {
      e.stopPropagation();
    }
  };

  const extendOptions: Array<{ id: ExtendId; label: string }> =
    family === 'vertical'
      ? [
          { id: 'none', label: '不要延長' },
          { id: 'up', label: '向上' },
          { id: 'down', label: '向下' },
          { id: 'both', label: '雙向' },
        ]
      : [
          { id: 'none', label: '不要延長' },
          { id: 'left', label: '向左' },
          { id: 'right', label: '向右' },
          { id: 'both', label: '雙向' },
        ];

  const toggleInterval = (iv: string) => {
    const current = draft.visibleIntervals ?? [...INTERVALS];
    const next = current.includes(iv)
      ? current.filter((x) => x !== iv)
      : [...current, iv];
    if (next.length === 0) return; // keep at least one interval
    patch({
      visibleIntervals:
        next.length === INTERVALS.length ? undefined : next,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 max-md:items-end max-md:p-0"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={`${title}設定`}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-lg border border-tv-border bg-tv-app text-sm text-tv-text shadow-2xl max-md:max-w-none max-md:rounded-b-none max-md:rounded-t-2xl"
      >
        {/* Bottom-sheet drag handle (mobile only). */}
        <div
          aria-hidden="true"
          className="sticky top-2 z-10 mx-auto mt-2 hidden h-1 w-10 shrink-0 rounded-full bg-white/25 max-md:block"
        />
        <div className="flex items-center justify-between border-b border-tv-border px-4 py-3">
          <div className="flex items-center gap-2 text-base font-semibold text-tv-text-strong">
            {title}
            <svg
              width="16"
              height="16"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" />
            </svg>
          </div>
          <button
            onClick={onClose}
            aria-label="關閉"
            className="rounded px-2 py-0.5 text-lg leading-none text-tv-text-2 hover:bg-tv-elevated hover:text-tv-text-strong"
          >
            ✕
          </button>
        </div>

        <div className="flex border-b border-tv-border px-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-3 py-2 text-sm ${
                tab === t.id
                  ? 'border-b-2 border-[#2962ff] font-semibold text-tv-text-strong'
                  : 'text-tv-text-2 hover:text-tv-text-strong'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="space-y-4 px-4 py-4">
          {tab === 'inputs' && isPosition && (
            <>
              <p className="text-xs leading-relaxed text-tv-muted">
                倉位計算（TradingView 公式）：數量取風險數量與槓桿數量的較小值；確認後會成為下一個新倉位的預設值。帳戶資金為中性預設 10,000
                USDT，請填入實際帳戶。
              </p>
              <div className="grid grid-cols-2 gap-2">
                <NumberField
                  key={`acct-${draft.posAccount}`}
                  label="帳戶資金（USDT）"
                  value={draft.posAccount}
                  onCommit={(v) =>
                    patch({ posAccount: Math.max(0, v) })
                  }
                />
                <NumberField
                  key={`lev-${draft.posLeverage}`}
                  label="槓桿"
                  value={draft.posLeverage}
                  onCommit={(v) => patch({ posLeverage: Math.max(1, v) })}
                />
                <div>
                  <label className={FIELD_LABEL}>風險</label>
                  <div className="flex gap-2">
                    <NumberField
                      key={`risk-${draft.posRisk}`}
                      label=""
                      value={draft.posRisk}
                      ariaLabel="風險"
                      onCommit={(v) => patch({ posRisk: Math.max(0, v) })}
                    />
                    {/* SELECT already contains w-full (via INPUT); w-20!
                        (Tailwind v4 trailing-! important) is needed so
                        the 80px width wins, otherwise the select takes
                        the whole flex row and squeezes the risk input
                        to its 18px min-content width (value invisible). */}
                    <select
                      value={draft.posRiskMode}
                      aria-label="風險單位"
                      onChange={(e) =>
                        patch({
                          posRiskMode: e.target.value as PositionRiskMode,
                        })
                      }
                      className={`${SELECT} w-20! shrink-0`}
                    >
                      <option value="percent">%</option>
                      <option value="amount">金額</option>
                    </select>
                  </div>
                </div>
                <NumberField
                  key={`lot-${draft.posLotSize}`}
                  label="手數"
                  value={draft.posLotSize}
                  onCommit={(v) => patch({ posLotSize: Math.max(0, v) })}
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <NumberField
                  key={`entry-${draft.points[0]?.value ?? 0}`}
                  label="入場價"
                  value={draft.points[0]?.value ?? 0}
                  onCommit={(v) => patchPointValue(0, v)}
                />
                <NumberField
                  key={`stop-${draft.points[2]?.value ?? 0}`}
                  label="停損價"
                  value={draft.points[2]?.value ?? 0}
                  onCommit={(v) => patchPointValue(2, v)}
                />
                <NumberField
                  key={`target-${draft.points[1]?.value ?? derivedTarget}`}
                  label="目標價"
                  value={draft.points[1]?.value ?? derivedTarget}
                  onCommit={(v) => patchPointValue(1, v)}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <NumberField
                  key={`prec-${draft.posQtyPrecision}`}
                  label="數量精度（0–8 位小數）"
                  value={draft.posQtyPrecision}
                  step={1}
                  min={0}
                  max={8}
                  onCommit={(v) =>
                    patch({
                      posQtyPrecision: Math.max(
                        0,
                        Math.min(8, Math.floor(v)),
                      ),
                    })
                  }
                />
                <div>
                  <span className={FIELD_LABEL}>預估</span>
                  <div className="rounded border border-tv-border bg-tv-app px-2 py-1.5 text-sm text-tv-text">
                    {posPreview !== null
                      ? `數量 ${posPreview.qty.toFixed(draft.posQtyPrecision)} · TP ${fmtSignedMoney(posPreview.pnlTp)} · SL ${fmtSignedMoney(posPreview.pnlSl)} · R:R ${posPreview.rr.toFixed(2)}`
                      : '—'}
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === 'style' && (
            <>
              {isTextTool ? (
                <p className="text-xs leading-relaxed text-tv-muted">
                  文字標註沒有線條樣式，文字的顏色、字號與對齊請到「文字」頁籤設定。
                </p>
              ) : (
                <>
              <div>
                <span className={FIELD_LABEL}>顏色 / 不透明度</span>
                <ColorPicker
                  color={draft.color}
                  opacity={draft.opacity}
                  onColorChange={(c) => patch({ color: c })}
                  onOpacityChange={(op) => patch({ opacity: op })}
                />
              </div>
              <div>
                <span className={FIELD_LABEL}>粗細</span>
                <div className="flex gap-1">
                  {[1, 2, 3, 4].map((w) => (
                    <button
                      key={w}
                      title={`線寬 ${w}`}
                      onClick={() => patch({ size: w })}
                      className={`flex h-7 flex-1 items-center justify-center rounded border ${
                        draft.size === w
                          ? 'border-[#2962ff] bg-[#2962ff]/20 text-tv-accent'
                          : 'border-tv-border hover:bg-tv-elevated'
                      }`}
                    >
                      <span
                        className="block rounded-full bg-current"
                        style={{ height: Math.min(w, 3), width: 20 }}
                      />
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className={FIELD_LABEL}>線形</span>
                <div className="flex gap-1">
                  {LINE_STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => patch({ style: opt.id })}
                      className={`flex flex-1 items-center justify-center gap-2 rounded border px-2 py-1.5 ${
                        draft.style === opt.id
                          ? 'border-[#2962ff] bg-[#2962ff]/20 text-tv-accent'
                          : 'border-tv-border hover:bg-tv-elevated'
                      }`}
                    >
                      <span
                        className="block w-8 border-t-2"
                        style={{
                          borderTopColor: 'var(--color-tv-text)',
                          borderTopStyle:
                            opt.id === 'solid'
                              ? 'solid'
                              : opt.id === 'dashed'
                                ? 'dashed'
                                : 'dotted',
                        }}
                      />
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              {family !== null && (
                <div>
                  <label className={FIELD_LABEL}>延伸</label>
                  <select
                    value={draft.extend}
                    onChange={(e) =>
                      patch({ extend: e.target.value as ExtendId })
                    }
                    className={SELECT}
                  >
                    {extendOptions.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {isLineTool && (
                <div className="space-y-2 rounded border border-tv-border p-2">
                  <div>
                    <label className={FIELD_LABEL}>起點標記</label>
                    <select
                      value={draft.markerStart}
                      onChange={(e) =>
                        patch({
                          markerStart: e.target.value as LineEndMarker,
                        })
                      }
                      className={SELECT}
                      data-testid="dialog-marker-start"
                    >
                      <option value="none">無</option>
                      <option value="arrow">箭頭</option>
                    </select>
                  </div>
                  <div>
                    <label className={FIELD_LABEL}>終點標記</label>
                    <select
                      value={draft.markerEnd}
                      onChange={(e) =>
                        patch({
                          markerEnd: e.target.value as LineEndMarker,
                        })
                      }
                      className={SELECT}
                      data-testid="dialog-marker-end"
                    >
                      <option value="none">無</option>
                      <option value="arrow">箭頭</option>
                    </select>
                  </div>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.midDot}
                      onChange={(e) => patch({ midDot: e.target.checked })}
                      className="accent-[#2962ff]"
                    />
                    中點圓點
                  </label>
                  <div>
                    <label className={FIELD_LABEL}>統計標籤</label>
                    <select
                      value={draft.statsLabel}
                      onChange={(e) =>
                        patch({
                          statsLabel: e.target.value as StatsLabelMode,
                        })
                      }
                      className={SELECT}
                      data-testid="dialog-stats-label"
                    >
                      <option value="never">不顯示</option>
                      <option value="hover">懸停／選取時顯示</option>
                      <option value="always">總是顯示</option>
                    </select>
                  </div>
                </div>
              )}
              {(family !== null || isRect || isFib || isPriceLine) &&
                !isSimpleTag && (
                <label className={CHECK_ROW}>
                  <input
                    type="checkbox"
                    checked={draft.priceLabel}
                    onChange={(e) => patch({ priceLabel: e.target.checked })}
                    className="accent-[#2962ff]"
                  />
                  價格標籤（在右側價格軸顯示）
                </label>
              )}
              {isRect && (
                <div className="space-y-2 rounded border border-tv-border p-2">
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.rectBorder}
                      onChange={(e) =>
                        patch({ rectBorder: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    邊框
                  </label>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.rectMiddleLine}
                      onChange={(e) =>
                        patch({ rectMiddleLine: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    中線
                  </label>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.rectFill}
                      onChange={(e) => patch({ rectFill: e.target.checked })}
                      className="accent-[#2962ff]"
                    />
                    填色
                  </label>
                  {draft.rectFill && (
                    <div>
                      <label className={FIELD_LABEL}>
                        填色不透明度 {Math.round(draft.fillOpacity * 100)}%
                      </label>
                      <input
                        type="range"
                        min={0.05}
                        max={0.4}
                        step={0.05}
                        value={draft.fillOpacity}
                        onChange={(e) =>
                          patch({ fillOpacity: Number(e.target.value) })
                        }
                        className="w-full accent-[#2962ff]"
                      />
                    </div>
                  )}
                  {draft.rectFill && fillColorRow}
                </div>
              )}
              {isShape && (
                <div className="space-y-2 rounded border border-tv-border p-2">
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.fill}
                      onChange={(e) => patch({ fill: e.target.checked })}
                      className="accent-[#2962ff]"
                    />
                    填色
                  </label>
                  {draft.fill && (
                    <div>
                      <label className={FIELD_LABEL}>
                        填色不透明度 {Math.round(draft.fillOpacity * 100)}%
                      </label>
                      <input
                        type="range"
                        min={0.05}
                        max={0.4}
                        step={0.05}
                        value={draft.fillOpacity}
                        onChange={(e) =>
                          patch({ fillOpacity: Number(e.target.value) })
                        }
                        className="w-full accent-[#2962ff]"
                      />
                    </div>
                  )}
                  {draft.fill && fillColorRow}
                </div>
              )}
              {isFib &&
                (isRetracement || hasFibLevels || hasFibExtend) && (
                <div className="space-y-3 rounded border border-tv-border p-2">
                  {isRetracement && (
                    <label className={CHECK_ROW}>
                      <input
                        type="checkbox"
                        checked={draft.fibTrendline}
                        onChange={(e) =>
                          patch({ fibTrendline: e.target.checked })
                        }
                        className="accent-[#2962ff]"
                      />
                      趨勢線（連接兩端點的斜線）
                    </label>
                  )}
                  {hasFibLevels && (
                    <>
                      <div>
                        <label className={FIELD_LABEL}>
                          層級（以逗號分隔
                          {isTimeZones
                            ? '，數列序號'
                            : '，比例 0–4.236'}）
                        </label>
                        <input
                          type="text"
                          value={levelsText}
                          onChange={(e) => setLevelsText(e.target.value)}
                          onBlur={commitLevels}
                          className={INPUT}
                        />
                        <p className="mt-1 text-xs leading-relaxed text-tv-muted">
                          修改後按其他處確認；空白或無效值會恢復原層級。
                        </p>
                      </div>
                      <div>
                        <span className={FIELD_LABEL}>各層級線色</span>
                        <div className="space-y-1">
                          {draft.fibLevels.map((level, i) => {
                            const levelColor =
                              draft.fibLevelColors[i] ?? '#787b86';
                            const colorOpen = openFibColor === i;
                            return (
                              <div key={`${level}-${i}`}>
                                <div
                                  className={`flex items-center gap-2 ${
                                    draft.fibLevelEnabled[i] === false
                                      ? 'opacity-40'
                                      : ''
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    title="顯示此層級"
                                    aria-label={`顯示層級 ${level}`}
                                    checked={
                                      draft.fibLevelEnabled[i] !== false
                                    }
                                    onChange={(e) => {
                                      const next = [...draft.fibLevelEnabled];
                                      next[i] = e.target.checked;
                                      patch({ fibLevelEnabled: next });
                                    }}
                                    className="accent-[#2962ff]"
                                  />
                                  <span className="w-16 text-xs text-tv-text-2">
                                    {isTimeZones
                                      ? `×${level}`
                                      : `${(level * 100).toFixed(1)}%`}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setOpenFibColor(colorOpen ? null : i)
                                    }
                                    aria-label={`層級 ${level} 線色：${levelColor}`}
                                    aria-expanded={colorOpen}
                                    className={`flex items-center gap-2 rounded border px-2 py-1 ${
                                      colorOpen
                                        ? 'border-[#2962ff] bg-[#2962ff]/20'
                                        : 'border-tv-border hover:bg-tv-elevated'
                                    }`}
                                  >
                                    <span
                                      className="block h-5 w-5 rounded-[3px] border border-tv-border"
                                      style={{
                                        backgroundColor: levelColor,
                                      }}
                                    />
                                    <span className="font-mono text-xs uppercase">
                                      {levelColor}
                                    </span>
                                  </button>
                                </div>
                                {colorOpen && (
                                  <div className="mt-1">
                                    <ColorPicker
                                      color={levelColor}
                                      showOpacity={false}
                                      onColorChange={(c) => {
                                        const next = [
                                          ...draft.fibLevelColors,
                                        ];
                                        next[i] = c;
                                        patch({ fibLevelColors: next });
                                      }}
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-tv-muted">
                          取消勾選只隱藏該層級的線，數值與顏色會保留。
                        </p>
                      </div>
                    </>
                  )}
                  {(isRetracement || hasFibExtend) && (
                    <div>
                      <label className={FIELD_LABEL}>層級線延伸</label>
                      <select
                        value={draft.fibExtend}
                        onChange={(e) =>
                          patch({
                            fibExtend: e.target.value as
                              | 'left'
                              | 'right'
                              | 'both',
                          })
                        }
                        className={SELECT}
                      >
                        <option value="left">向左</option>
                        <option value="right">向右</option>
                        <option value="both">雙向</option>
                      </select>
                    </div>
                  )}
                  {isRetracement && (
                    <label className={CHECK_ROW}>
                      <input
                        type="checkbox"
                        checked={draft.fibBackground}
                        onChange={(e) =>
                          patch({ fibBackground: e.target.checked })
                        }
                        className="accent-[#2962ff]"
                      />
                      背景填色（0–100% 區間）
                    </label>
                  )}
                  {isRetracement && draft.fibBackground && fillColorRow}
                </div>
              )}
              {isPitchfork && (
                <div className="space-y-3 rounded border border-tv-border p-2">
                  <div>
                    <label className={FIELD_LABEL}>線條延伸</label>
                    <select
                      value={draft.pitchExtend}
                      onChange={(e) =>
                        patch({
                          pitchExtend: e.target.value as
                            | 'none'
                            | 'right'
                            | 'both',
                        })
                      }
                      className={SELECT}
                    >
                      <option value="none">不要延長</option>
                      <option value="right">向右</option>
                      <option value="both">雙向</option>
                    </select>
                  </div>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.showMedian}
                      onChange={(e) =>
                        patch({ showMedian: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    中線
                  </label>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.showOuter}
                      onChange={(e) =>
                        patch({ showOuter: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    外線
                  </label>
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.medianBold}
                      onChange={(e) =>
                        patch({ medianBold: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    中線加粗
                  </label>
                </div>
              )}
              {isGann && (
                <div className="space-y-3 rounded border border-tv-border p-2">
                  {isGannFan && (
                    <>
                      <div>
                        <label className={FIELD_LABEL}>角度線延伸</label>
                        <select
                          value={draft.gannExtend}
                          onChange={(e) =>
                            patch({
                              gannExtend: e.target.value as
                                | 'none'
                                | 'right'
                                | 'both',
                            })
                          }
                          className={SELECT}
                        >
                          <option value="none">不要延長</option>
                          <option value="right">向右</option>
                          <option value="both">雙向</option>
                        </select>
                      </div>
                      <div>
                        <span className={FIELD_LABEL}>角度線</span>
                        <div className="space-y-1">
                          {GANN_FAN_ANGLES.map((a, i) => (
                            <label
                              key={a.label}
                              className={`${CHECK_ROW} ${
                                draft.gannAnglesEnabled[i] === false
                                  ? 'opacity-40'
                                  : ''
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={
                                  draft.gannAnglesEnabled[i] !== false
                                }
                                onChange={(e) => {
                                  const next = [
                                    ...draft.gannAnglesEnabled,
                                  ];
                                  next[i] = e.target.checked;
                                  patch({ gannAnglesEnabled: next });
                                }}
                                className="accent-[#2962ff]"
                              />
                              {a.label}
                              {a.ratio === 1 ? '（主線）' : ''}
                            </label>
                          ))}
                        </div>
                      </div>
                      <label className={CHECK_ROW}>
                        <input
                          type="checkbox"
                          checked={draft.gannMainBold}
                          onChange={(e) =>
                            patch({ gannMainBold: e.target.checked })
                          }
                          className="accent-[#2962ff]"
                        />
                        1x1 主線加粗
                      </label>
                      <label className={CHECK_ROW}>
                        <input
                          type="checkbox"
                          checked={draft.gannAngleText}
                          onChange={(e) =>
                            patch({ gannAngleText: e.target.checked })
                          }
                          className="accent-[#2962ff]"
                        />
                        顯示角度文字（角度與價格）
                      </label>
                    </>
                  )}
                  {isGannGrid && (
                    <>
                      <div>
                        <label className={FIELD_LABEL}>
                          網格分割（每邊 1–8）
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={8}
                          step={1}
                          value={gridText}
                          onChange={(e) => setGridText(e.target.value)}
                          onBlur={commitGrid}
                          className={INPUT}
                        />
                      </div>
                      <label className={CHECK_ROW}>
                        <input
                          type="checkbox"
                          checked={draft.gannShowDiagonal}
                          onChange={(e) =>
                            patch({ gannShowDiagonal: e.target.checked })
                          }
                          className="accent-[#2962ff]"
                        />
                        對角線
                      </label>
                      <label className={CHECK_ROW}>
                        <input
                          type="checkbox"
                          checked={draft.gannShowMidlines}
                          onChange={(e) =>
                            patch({ gannShowMidlines: e.target.checked })
                          }
                          className="accent-[#2962ff]"
                        />
                        中線（十字）
                      </label>
                      <label className={CHECK_ROW}>
                        <input
                          type="checkbox"
                          checked={draft.gannShowLabels}
                          onChange={(e) =>
                            patch({ gannShowLabels: e.target.checked })
                          }
                          className="accent-[#2962ff]"
                        />
                        刻度標示（價格／日期）
                      </label>
                    </>
                  )}
                </div>
              )}
              {isPattern && (
                <div className="space-y-3 rounded border border-tv-border p-2">
                  <label className={CHECK_ROW}>
                    <input
                      type="checkbox"
                      checked={draft.patternShowLabels}
                      onChange={(e) =>
                        patch({ patternShowLabels: e.target.checked })
                      }
                      className="accent-[#2962ff]"
                    />
                    顯示點位標籤
                  </label>
                  {toolName === 'headShoulders' && (
                    <label className={CHECK_ROW}>
                      <input
                        type="checkbox"
                        checked={draft.patternShowNeckline}
                        onChange={(e) =>
                          patch({
                            patternShowNeckline: e.target.checked,
                          })
                        }
                        className="accent-[#2962ff]"
                      />
                      頸線（虛線）
                    </label>
                  )}
                  {(toolName === 'abcdPattern' ||
                    toolName === 'xabcdPattern') && (
                    <label className={CHECK_ROW}>
                      <input
                        type="checkbox"
                        checked={draft.patternShowDashed}
                        onChange={(e) =>
                          patch({ patternShowDashed: e.target.checked })
                        }
                        className="accent-[#2962ff]"
                      />
                      {toolName === 'abcdPattern' ? 'AD 虛線' : 'XD 虛線'}
                    </label>
                  )}
                  {toolName === 'xabcdPattern' && (
                    <label className={CHECK_ROW}>
                      <input
                        type="checkbox"
                        checked={draft.patternShowRatios}
                        onChange={(e) =>
                          patch({ patternShowRatios: e.target.checked })
                        }
                        className="accent-[#2962ff]"
                      />
                      回撤比例標示（各段中點）
                    </label>
                  )}
                </div>
              )}
              {isPosition && (
                <div className="space-y-3 rounded border border-tv-border p-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className={FIELD_LABEL}>目標顏色</label>
                      <button
                        type="button"
                        onClick={() =>
                          setOpenPosColor(
                            openPosColor === 'tp' ? null : 'tp',
                          )
                        }
                        aria-label={`目標顏色：${draft.posProfitColor}`}
                        aria-expanded={openPosColor === 'tp'}
                        className={`flex items-center gap-2 rounded border px-2 py-1 ${
                          openPosColor === 'tp'
                            ? 'border-[#2962ff] bg-[#2962ff]/20'
                            : 'border-tv-border hover:bg-tv-elevated'
                        }`}
                      >
                        <span
                          className="block h-5 w-5 rounded-[3px] border border-tv-border"
                          style={{
                            backgroundColor: draft.posProfitColor,
                          }}
                        />
                        <span className="font-mono text-xs uppercase">
                          {draft.posProfitColor}
                        </span>
                      </button>
                    </div>
                    <div>
                      <label className={FIELD_LABEL}>停損顏色</label>
                      <button
                        type="button"
                        onClick={() =>
                          setOpenPosColor(
                            openPosColor === 'sl' ? null : 'sl',
                          )
                        }
                        aria-label={`停損顏色：${draft.posRiskColor}`}
                        aria-expanded={openPosColor === 'sl'}
                        className={`flex items-center gap-2 rounded border px-2 py-1 ${
                          openPosColor === 'sl'
                            ? 'border-[#2962ff] bg-[#2962ff]/20'
                            : 'border-tv-border hover:bg-tv-elevated'
                        }`}
                      >
                        <span
                          className="block h-5 w-5 rounded-[3px] border border-tv-border"
                          style={{ backgroundColor: draft.posRiskColor }}
                        />
                        <span className="font-mono text-xs uppercase">
                          {draft.posRiskColor}
                        </span>
                      </button>
                    </div>
                  </div>
                  {openPosColor !== null && (
                    <div className="mt-2">
                      <ColorPicker
                        color={
                          openPosColor === 'tp'
                            ? draft.posProfitColor
                            : draft.posRiskColor
                        }
                        showOpacity={false}
                        onColorChange={(c) =>
                          patch(
                            openPosColor === 'tp'
                              ? { posProfitColor: c }
                              : { posRiskColor: c },
                          )
                        }
                      />
                    </div>
                  )}
                  <div>
                    <label className={FIELD_LABEL}>文字大小</label>
                    <select
                      value={draft.posTextSize}
                      onChange={(e) =>
                        patch({ posTextSize: Number(e.target.value) })
                      }
                      className={SELECT}
                    >
                      {TEXT_SIZES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
                </>
              )}
            </>
          )}

          {tab === 'text' && (!isFib || toolName === 'fibSpiral') && (
            <>
              {isSimpleTag && (
                <div>
                  <label className={FIELD_LABEL}>
                    Y 軸標籤文字（留空顯示價格）
                  </label>
                  <input
                    type="text"
                    value={draft.tagText}
                    onChange={(e) => patch({ tagText: e.target.value })}
                    placeholder="例如：支撐"
                    aria-label="Y 軸標籤文字"
                    className={INPUT}
                  />
                  <p className="mt-1 text-xs leading-relaxed text-tv-muted">
                    顯示在右側價格軸的標籤上；留空時顯示該價位。下方「顯示文字」是伴隨標註（畫在圖上的文字），與此標籤不同。
                  </p>
                </div>
              )}
              <label className={CHECK_ROW}>
                <input
                  type="checkbox"
                  checked={draft.text !== null}
                  onChange={(e) =>
                    patch({
                      text: e.target.checked
                        ? (draft.text ?? { ...DEFAULT_OVERLAY_TEXT })
                        : null,
                    })
                  }
                  className="accent-[#2962ff]"
                />
                顯示文字
              </label>
              <div>
                <div className="flex items-end gap-2">
                  <div>
                    <label className={FIELD_LABEL}>文字顏色</label>
                    <button
                      type="button"
                      disabled={draft.text === null}
                      onClick={() => setTextPickerOpen((v) => !v)}
                      aria-label={`文字顏色：${draft.text?.color ?? '#d1d4dc'}`}
                      aria-expanded={textPickerOpen}
                      className={`flex items-center gap-2 rounded border px-2 py-1 disabled:opacity-30 ${
                        textPickerOpen
                          ? 'border-[#2962ff] bg-[#2962ff]/20'
                          : 'border-tv-border hover:bg-tv-elevated'
                      }`}
                    >
                      <span
                        className="block h-5 w-5 rounded-[3px] border border-tv-border"
                        style={{
                          backgroundColor: draft.text?.color ?? '#d1d4dc',
                        }}
                      />
                      <span className="font-mono text-xs uppercase">
                        {draft.text?.color ?? '#d1d4dc'}
                      </span>
                    </button>
                  </div>
                  <div>
                    <label className={FIELD_LABEL}>字號</label>
                    <select
                      value={draft.text?.size ?? 12}
                      disabled={draft.text === null}
                      onChange={(e) =>
                        patchText({ size: Number(e.target.value) })
                      }
                      className={SELECT}
                    >
                      {TEXT_SIZES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    title="粗體"
                    aria-label="粗體"
                    disabled={draft.text === null}
                    onClick={() =>
                      patchText({ bold: !(draft.text?.bold ?? false) })
                    }
                    className={`flex h-8 w-8 items-center justify-center rounded border text-base font-bold ${
                      draft.text?.bold
                        ? 'border-[#2962ff] bg-[#2962ff]/20 text-tv-accent'
                        : 'border-tv-border hover:bg-tv-elevated'
                    } disabled:opacity-30`}
                  >
                    B
                  </button>
                  <button
                    title="斜體"
                    aria-label="斜體"
                    disabled={draft.text === null}
                    onClick={() =>
                      patchText({ italic: !(draft.text?.italic ?? false) })
                    }
                    className={`flex h-8 w-8 items-center justify-center rounded border text-base italic ${
                      draft.text?.italic
                        ? 'border-[#2962ff] bg-[#2962ff]/20 text-tv-accent'
                        : 'border-tv-border hover:bg-tv-elevated'
                    } disabled:opacity-30`}
                  >
                    I
                  </button>
                </div>
                {textPickerOpen && draft.text !== null && (
                  <div className="mt-2">
                    <ColorPicker
                      color={draft.text?.color ?? '#d1d4dc'}
                      showOpacity={false}
                      onColorChange={(c) => patchText({ color: c })}
                    />
                  </div>
                )}
              </div>
              <div>
                <label className={FIELD_LABEL}>文字內容</label>
                <textarea
                  rows={3}
                  value={draft.text?.content ?? ''}
                  disabled={draft.text === null}
                  placeholder="新增文字"
                  onChange={(e) => patchText({ content: e.target.value })}
                  className={`${INPUT} resize-y disabled:opacity-30`}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={FIELD_LABEL}>文字對齊（垂直）</label>
                  <select
                    value={draft.text?.alignV ?? 'middle'}
                    disabled={draft.text === null}
                    onChange={(e) =>
                      patchText({
                        alignV: e.target.value as
                          | 'top'
                          | 'middle'
                          | 'bottom',
                      })
                    }
                    className={SELECT}
                  >
                    <option value="top">頂部</option>
                    <option value="middle">中間</option>
                    <option value="bottom">底部</option>
                  </select>
                </div>
                <div>
                  <label className={FIELD_LABEL}>文字對齊（水平）</label>
                  <select
                    value={draft.text?.alignH ?? 'center'}
                    disabled={draft.text === null}
                    onChange={(e) =>
                      patchText({
                        alignH: e.target.value as
                          | 'left'
                          | 'center'
                          | 'right',
                      })
                    }
                    className={SELECT}
                  >
                    <option value="left">左</option>
                    <option value="center">中心</option>
                    <option value="right">右</option>
                  </select>
                </div>
              </div>
            </>
          )}

          {tab === 'text' && isFib && toolName !== 'fibSpiral' && (
            <>
              <label className={CHECK_ROW}>
                <input
                  type="checkbox"
                  checked={draft.fibLevelText}
                  onChange={(e) =>
                    patch({ fibLevelText: e.target.checked })
                  }
                  className="accent-[#2962ff]"
                />
                顯示層級文字（各層級的價格與百分比）
              </label>
              <p className="text-xs leading-relaxed text-tv-muted">
                斐波那契的文字即各層級標籤；自由文字請用趨勢線等線型工具。
              </p>
            </>
          )}

          {tab === 'coords' && (
            <>
              {isMultiPoint ? (
                <p className="text-xs leading-relaxed text-tv-muted">
                  徒手畫線由多個點組成，不支援逐點編輯；拖曳整條線可移動它。
                </p>
              ) : (
                <>
              <p className="text-xs leading-relaxed text-tv-muted">
                K 棒編號為已載入 K 線的順序（0＝最舊一根）；修改後端點會
                移到該 K 棒的開盤時間與輸入的價格。
              </p>
              {coordRows.map((p, i) => {
                // Rectangle midpoints are derived from the two
                // diagonal corners: the displayed point follows the
                // draft corners (not the stored midpoint, which goes
                // stale when a corner is edited in this dialog), and
                // the row remounts when the derived values change.
                // Both inputs are read-only — editing a midpoint
                // would be a no-op, the figure callback re-derives
                // it from the corners on the next render.
                const isRectMid = toolName === 'rectangle' && i >= 2;
                const rectMid = (() => {
                  if (!isRectMid) return null;
                  const c0 = draft.points[0];
                  const c1 = draft.points[1];
                  if (
                    c0?.timestamp === undefined ||
                    c0?.value === undefined ||
                    c1?.timestamp === undefined ||
                    c1?.value === undefined
                  ) {
                    return null;
                  }
                  const leftTs = Math.min(c0.timestamp, c1.timestamp);
                  const rightTs = Math.max(c0.timestamp, c1.timestamp);
                  const topVal = Math.max(c0.value, c1.value);
                  const botVal = Math.min(c0.value, c1.value);
                  const midTs = (leftTs + rightTs) / 2;
                  const midVal = (topVal + botVal) / 2;
                  return (
                    [
                      { timestamp: midTs, value: topVal },
                      { timestamp: rightTs, value: midVal },
                      { timestamp: midTs, value: botVal },
                      { timestamp: leftTs, value: midVal },
                    ][i - 2] ?? null
                  );
                })();
                return (
                  <CoordRow
                    // Position p3 (entry-right) shows the entry price:
                    // its displayed value follows draft.points[0], so
                    // the row remounts when the entry changes (the
                    // price input is read-only; the bar number stays
                    // editable and syncs the right edge).
                    key={
                      isPosition && i === 3
                        ? `p3-${draft.points[0]?.value ?? ''}`
                        : isRectMid && rectMid
                          ? `rect-mid-${i}-${rectMid.timestamp}-${rectMid.value}`
                          : i
                    }
                    label={coordLabel(toolName, i)}
                    point={
                      isPosition && i === 3
                        ? { ...p, value: draft.points[0]?.value ?? p.value }
                        : (rectMid ?? p)
                    }
                    bars={bars}
                    priceReadOnly={(isPosition && i === 3) || isRectMid}
                    barReadOnly={isRectMid}
                    onPointChange={(patchPt) => {
                      // Position entry-right row (i === 3): the bar
                      // number edits tEnd — p1/p2 timestamps sync
                      // (p1 wins on confirm). The price is read-only
                      // here, so patchPt.value is ignored.
                      if (isPosition && i === 3) {
                        setDraft((d) => {
                          const points = d.points.map((q) => ({ ...q }));
                          if (patchPt.timestamp !== undefined) {
                            if (points[1]) {
                              points[1] = {
                                ...points[1],
                                timestamp: patchPt.timestamp,
                              };
                            }
                            if (points[2]) {
                              points[2] = {
                                ...points[2],
                                timestamp: patchPt.timestamp,
                              };
                            }
                          }
                          return { ...d, points };
                        });
                        return;
                      }
                      setDraft((d) => ({
                        ...d,
                        points: d.points.map((q, j) =>
                          j === i ? { ...q, ...patchPt } : q,
                        ),
                      }));
                    }}
                  />
                );
              })}
                </>
              )}
            </>
          )}

          {tab === 'visibility' && (
            <>
              <p className="text-xs leading-relaxed text-tv-muted">
                勾選此畫線要顯示的週期；未勾選的週期不會顯示（至少保留一個）。
              </p>
              <div className="grid grid-cols-4 gap-2">
                {INTERVALS.map((iv) => {
                  const checked =
                    draft.visibleIntervals === undefined ||
                    draft.visibleIntervals.includes(iv);
                  return (
                    <label
                      key={iv}
                      className={`flex cursor-pointer items-center justify-center gap-1 rounded border px-2 py-2 ${
                        checked
                          ? 'border-[#2962ff] bg-[#2962ff]/20 text-tv-accent'
                          : 'border-tv-border hover:bg-tv-elevated'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleInterval(iv)}
                        className="accent-[#2962ff]"
                      />
                      {INTERVAL_LABELS[iv]}
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>
        {/* 更多操作：顯示於所有頁籤（不在任何 tab 內），所以文字
            標註（文字頁籤）與其他工具都用得到。鎖定／隱藏是草稿
            欄位，隨 確認 一起寫回（一個 history step）；複製／
            移到最前／移到最後／刪除是即時動作，執行後關閉對話框。
            （原浮動列的鎖定、隱藏、⋯ 選單已併入此處。） */}
        <div className="space-y-2 border-t border-tv-border px-4 py-3">
          <span className={FIELD_LABEL}>更多操作</span>
          <label className={CHECK_ROW}>
            <input
              type="checkbox"
              checked={draft.lock}
              onChange={(e) => patch({ lock: e.target.checked })}
              className="accent-[#2962ff]"
              data-testid="dialog-lock"
            />
            鎖定{draft.lock ? '（已鎖定，無法拖曳）' : '（鎖定後無法拖曳）'}
          </label>
          <label className={CHECK_ROW}>
            <input
              type="checkbox"
              checked={!draft.visible}
              onChange={(e) => patch({ visible: !e.target.checked })}
              className="accent-[#2962ff]"
              data-testid="dialog-hide"
            />
            隱藏
          </label>
          {(onCopy !== undefined ||
            onBringToFront !== undefined ||
            onSendToBack !== undefined ||
            onDelete !== undefined) && (
            <div className="flex gap-2 pt-1">
              {onCopy !== undefined && (
                <button
                  type="button"
                  onClick={onCopy}
                  data-testid="dialog-copy"
                  className="flex-1 rounded border border-tv-border px-2 py-2 text-sm hover:bg-tv-elevated"
                >
                  複製
                </button>
              )}
              {onBringToFront !== undefined && (
                <button
                  type="button"
                  onClick={onBringToFront}
                  data-testid="dialog-front"
                  className="flex-1 rounded border border-tv-border px-2 py-2 text-sm hover:bg-tv-elevated"
                >
                  移到最前
                </button>
              )}
              {onSendToBack !== undefined && (
                <button
                  type="button"
                  onClick={onSendToBack}
                  data-testid="dialog-back"
                  className="flex-1 rounded border border-tv-border px-2 py-2 text-sm hover:bg-tv-elevated"
                >
                  移到最後
                </button>
              )}
              {onDelete !== undefined && (
                <button
                  type="button"
                  onClick={onDelete}
                  data-testid="dialog-delete"
                  className="flex-1 rounded border border-tv-border px-2 py-2 text-sm text-[#ef5350] hover:bg-tv-elevated"
                >
                  刪除
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer sticks to the dialog's bottom edge while the
            content scrolls, so 確認 stays reachable without
            scrolling to the end (900px viewport). */}
        <div className="sticky bottom-0 z-10 flex items-center justify-between border-t border-tv-border bg-tv-app px-4 py-3">
          <select
            title={
              onApplyTemplate === undefined ||
              (templates ?? []).length === 0
                ? '尚無已儲存範本（由浮動列的範本按鈕儲存）'
                : '套用範本'
            }
            aria-label="範本"
            value=""
            disabled={
              onApplyTemplate === undefined ||
              (templates ?? []).length === 0
            }
            onChange={(e) => {
              if (e.target.value !== '') onApplyTemplate?.(e.target.value);
            }}
            className="w-32 cursor-pointer rounded border border-tv-border bg-tv-app px-2 py-1.5 text-base text-tv-text outline-none disabled:cursor-default disabled:opacity-40"
          >
            <option value="" disabled>
              {(templates ?? []).length === 0
                ? '範本（尚無儲存）'
                : '套用範本…'}
            </option>
            {(templates ?? []).map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="rounded-md border border-tv-border px-4 py-1.5 text-sm hover:bg-tv-elevated max-md:py-2.5"
            >
              取消
            </button>
            <button
              onClick={() => onConfirm(draft)}
              className="rounded-md bg-[#2962ff] px-4 py-1.5 text-sm font-semibold text-white hover:bg-[#1e5bf0] max-md:py-2.5"
            >
              確認
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
