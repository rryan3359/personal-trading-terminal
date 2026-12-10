/**
 * chart-appearance.ts — user-customisable chart appearance.
 *
 * AppearanceSettings is the single source of truth for chart colours,
 * grid visibility and axis font size (desktop and mobile share it —
 * it lives in page.tsx state and is persisted in localStorage).
 *
 * Pure data + a Styles builder. Only a TYPE import from klinecharts,
 * so this module is safe to import from server-rendered code
 * (page.tsx): the klinecharts bundle itself is never touched at
 * import time. The client-only work (init / setStyles) happens in
 * Chart.tsx.
 *
 * Verified against klinecharts 10.1.1 (installed):
 * - candle.bar has separate up/down/noChange border + wick colours
 *   (upBorderColor / downBorderColor / upWickColor / downWickColor);
 *   the library defaults each to its fill colour, so the defaults
 *   below match the current look exactly.
 * - xAxis / yAxis tickText has a `size` field (library default 12).
 * - Styles has NO chart background field: the chart canvas is
 *   transparent, so the background colour is applied to the chart
 *   container div (Chart.tsx) instead of through Styles.
 * - setStyles is a recursive deep merge (bundle merge()), so
 *   applying the appearance styles never clobbers the candle type
 *   or the tooltip showRule set elsewhere.
 */

import type { DeepPartial, Styles } from 'klinecharts';

/** Y-axis scale type (klinecharts axis `name`): 'normal' = price,
 *  'percentage' = % change from the first visible bar's close,
 *  'logarithm' = log scale (the library's registered name is
 *  'logarithm', not 'log'). Applied via chart.overrideYAxis, NOT
 *  via setStyles — Styles has no y-axis-type field. */
export type YAxisType = 'normal' | 'percentage' | 'logarithm';

export const Y_AXIS_TYPES: { value: YAxisType; label: string }[] = [
  { value: 'normal', label: '一般' },
  { value: 'percentage', label: '百分比' },
  { value: 'logarithm', label: '對數' },
];

/** Last-price line colour mode: 'follow' = the last candle's body
 *  colour (close >= open -> up colour, close < open -> down
 *  colour, using the candle body colours above); 'fixed' = one
 *  chosen colour for the line and its axis tag. */
export type PriceLineColorMode = 'follow' | 'fixed';

export const PRICE_LINE_COLOR_MODES: {
  value: PriceLineColorMode;
  label: string;
}[] = [
  { value: 'follow', label: '跟隨K棒顏色' },
  { value: 'fixed', label: '固定顏色' },
];

export interface AppearanceSettings {
  /** Chart background (container div, klinecharts has no bg style). */
  background: string;
  /** Show horizontal grid lines. */
  gridShowH: boolean;
  /** Show vertical grid lines. */
  gridShowV: boolean;
  /** Grid line colour (horizontal + vertical). */
  gridColor: string;
  /** Candle colour rule: false = colour by open vs close (TV
   *  default off state), true = colour by close vs previous close
   *  (TV 商品「K線顏色基於前一收盤價」). */
  candleComparePreviousClose: boolean;
  /** Candle fill colour, up (close >= open). */
  candleUpColor: string;
  /** Candle fill colour, down. */
  candleDownColor: string;
  /** Candle border colour, up. */
  candleUpBorderColor: string;
  /** Candle border colour, down. */
  candleDownBorderColor: string;
  /** Candle wick colour, up. */
  candleUpWickColor: string;
  /** Candle wick colour, down. */
  candleDownWickColor: string;
  /** Show the candle body fill (TV 商品「主體」). */
  candleBodyShow: boolean;
  /** Show the candle border (TV 商品「邊框」). */
  candleBorderShow: boolean;
  /** Show the candle wick (TV 商品「燭芯」). */
  candleWickShow: boolean;
  /** Line-chart (線形圖) line colour. */
  areaLineColor: string;
  /** Axis tick text colour (x + y). */
  axisTextColor: string;
  /** Axis tick text size in px (x + y). */
  axisTextSize: number;
  /** Axis line + tick line colour (x + y). */
  axisLineColor: string;
  /** Crosshair line colour (horizontal + vertical). */
  crosshairColor: string;
  /** Pane separator colour. */
  separatorColor: string;
  /** Y-axis scale type (TV 比例和線條「坐標值」). */
  yAxisType: YAxisType;
  /** Show the visible-range high price mark (TV 比例和線條
   *  「高價和低價線」). */
  priceMarkHighShow: boolean;
  /** Show the visible-range low price mark. */
  priceMarkLowShow: boolean;
  /** Last-price line colour mode (follow candle / fixed colour). */
  priceLineColorMode: PriceLineColorMode;
  /** Last-price line + axis tag colour when mode is 'fixed'. */
  priceLineColor: string;
  /** Show the watermark overlay (TV 版面「浮水印」): a low-contrast
   *  DOM layer with the symbol name over the chart. */
  watermarkShow: boolean;
  /** Watermark text; empty = the current symbol. */
  watermarkText: string;
}

/**
 * Defaults = the current DARK_STYLES look (lib/chart-theme.ts):
 * grid #1e222d, candles #26a69a / #ef5350, axis text #787b86,
 * crosshair #758696, separator/axis lines #2a2e39, container
 * background #000000 (2026-12-05, Ryan: whole background black —
 * was #131722), axis text size 12 (the library default).
 * An old user with no saved appearance sees no change at all.
 * NOTE: a saved appearance background is kept as-is by
 * normalizeAppearance below; this default only applies when no
 * valid saved value exists.
 */
export const DEFAULT_APPEARANCE: AppearanceSettings = {
  background: '#000000',
  gridShowH: true,
  gridShowV: true,
  gridColor: '#1e222d',
  candleComparePreviousClose: false,
  candleUpColor: '#26a69a',
  candleDownColor: '#ef5350',
  candleUpBorderColor: '#26a69a',
  candleDownBorderColor: '#ef5350',
  candleUpWickColor: '#26a69a',
  candleDownWickColor: '#ef5350',
  candleBodyShow: true,
  candleBorderShow: true,
  candleWickShow: true,
  areaLineColor: '#2962ff',
  axisTextColor: '#787b86',
  axisTextSize: 12,
  axisLineColor: '#2a2e39',
  crosshairColor: '#758696',
  separatorColor: '#2a2e39',
  yAxisType: 'normal',
  priceMarkHighShow: false,
  priceMarkLowShow: false,
  priceLineColorMode: 'follow',
  priceLineColor: '#ff9800',
  watermarkShow: false,
  watermarkText: '',
};

/** Font sizes offered in the appearance dialog. */
export const APPEARANCE_FONT_SIZES = [10, 11, 12, 13, 14];

const HEX_RE = /^#[0-9a-f]{6}$/i;

/** Clamp a loaded value to a valid appearance: bad hex falls back to
 *  the default, the font size is clamped to the offered range, and a
 *  non-boolean grid flag falls back to true. Unknown extra fields are
 *  dropped, so a future field never breaks an old save.
 *  Back-compat: saves from before the H/V grid split carry a single
 *  `gridShow` boolean — when neither gridShowH nor gridShowV is
 *  present, both inherit it. */
export function normalizeAppearance(
  saved: Partial<AppearanceSettings>,
): AppearanceSettings {
  const color = (v: unknown, fallback: string): string =>
    typeof v === 'string' && HEX_RE.test(v.trim())
      ? v.trim().toLowerCase()
      : fallback;
  const bool = (v: unknown, fallback: boolean): boolean =>
    typeof v === 'boolean' ? v : fallback;
  // Legacy single grid flag (pre item-6 saves).
  const legacyGridShow = (saved as { gridShow?: unknown }).gridShow;
  const gridFallback =
    typeof legacyGridShow === 'boolean'
      ? legacyGridShow
      : DEFAULT_APPEARANCE.gridShowH;
  const yAxisType =
    saved.yAxisType === 'percentage' || saved.yAxisType === 'logarithm'
      ? saved.yAxisType
      : DEFAULT_APPEARANCE.yAxisType;
  const size =
    typeof saved.axisTextSize === 'number' &&
    Number.isFinite(saved.axisTextSize)
      ? Math.max(
          APPEARANCE_FONT_SIZES[0],
          Math.min(
            APPEARANCE_FONT_SIZES[APPEARANCE_FONT_SIZES.length - 1],
            Math.round(saved.axisTextSize),
          ),
        )
      : DEFAULT_APPEARANCE.axisTextSize;
  return {
    background: color(saved.background, DEFAULT_APPEARANCE.background),
    gridShowH: bool(saved.gridShowH, gridFallback),
    gridShowV: bool(saved.gridShowV, gridFallback),
    gridColor: color(saved.gridColor, DEFAULT_APPEARANCE.gridColor),
    candleComparePreviousClose: bool(
      saved.candleComparePreviousClose,
      DEFAULT_APPEARANCE.candleComparePreviousClose,
    ),
    candleUpColor: color(
      saved.candleUpColor,
      DEFAULT_APPEARANCE.candleUpColor,
    ),
    candleDownColor: color(
      saved.candleDownColor,
      DEFAULT_APPEARANCE.candleDownColor,
    ),
    candleUpBorderColor: color(
      saved.candleUpBorderColor,
      DEFAULT_APPEARANCE.candleUpBorderColor,
    ),
    candleDownBorderColor: color(
      saved.candleDownBorderColor,
      DEFAULT_APPEARANCE.candleDownBorderColor,
    ),
    candleUpWickColor: color(
      saved.candleUpWickColor,
      DEFAULT_APPEARANCE.candleUpWickColor,
    ),
    candleDownWickColor: color(
      saved.candleDownWickColor,
      DEFAULT_APPEARANCE.candleDownWickColor,
    ),
    candleBodyShow: bool(
      saved.candleBodyShow,
      DEFAULT_APPEARANCE.candleBodyShow,
    ),
    candleBorderShow: bool(
      saved.candleBorderShow,
      DEFAULT_APPEARANCE.candleBorderShow,
    ),
    candleWickShow: bool(
      saved.candleWickShow,
      DEFAULT_APPEARANCE.candleWickShow,
    ),
    areaLineColor: color(
      saved.areaLineColor,
      DEFAULT_APPEARANCE.areaLineColor,
    ),
    axisTextColor: color(
      saved.axisTextColor,
      DEFAULT_APPEARANCE.axisTextColor,
    ),
    axisTextSize: size,
    axisLineColor: color(
      saved.axisLineColor,
      DEFAULT_APPEARANCE.axisLineColor,
    ),
    crosshairColor: color(
      saved.crosshairColor,
      DEFAULT_APPEARANCE.crosshairColor,
    ),
    separatorColor: color(
      saved.separatorColor,
      DEFAULT_APPEARANCE.separatorColor,
    ),
    yAxisType,
    priceMarkHighShow: bool(
      saved.priceMarkHighShow,
      DEFAULT_APPEARANCE.priceMarkHighShow,
    ),
    priceMarkLowShow: bool(
      saved.priceMarkLowShow,
      DEFAULT_APPEARANCE.priceMarkLowShow,
    ),
    priceLineColorMode:
      saved.priceLineColorMode === 'follow' ||
      saved.priceLineColorMode === 'fixed'
        ? saved.priceLineColorMode
        : DEFAULT_APPEARANCE.priceLineColorMode,
    priceLineColor: color(
      saved.priceLineColor,
      DEFAULT_APPEARANCE.priceLineColor,
    ),
    watermarkShow: bool(
      saved.watermarkShow,
      DEFAULT_APPEARANCE.watermarkShow,
    ),
    watermarkText:
      typeof saved.watermarkText === 'string'
        ? saved.watermarkText.slice(0, 40)
        : DEFAULT_APPEARANCE.watermarkText,
  };
}

/**
 * Appearance -> klinecharts Styles (DeepPartial). Covers grid, candle
 * bar/area/priceMark, both axes, crosshair and separator — every
 * field DARK_STYLES sets in those sections, plus border/wick colours
 * and the axis text size. Deliberately does NOT include candle.type
 * (the chart-type effect owns it), the y-axis scale type
 * (yAxisType is an axis `name`, applied via chart.overrideYAxis in
 * Chart.tsx / chart-engine.ts — Styles has no such field), or the
 * overlay styles (DARK_STYLES owns them; init spreads both,
 * setStyles deep-merges).
 * The background colour is NOT in Styles — Chart.tsx puts it on the
 * container div.
 */
export function buildAppearanceStyles(
  s: AppearanceSettings,
): DeepPartial<Styles> {
  // Two separate objects (not one shared reference): the library
  // holds the Styles object and must never see xAxis === yAxis.
  const axis = () => ({
    axisLine: { color: s.axisLineColor },
    tickLine: { color: s.axisLineColor },
    tickText: { color: s.axisTextColor, size: s.axisTextSize },
  });
  return {
    grid: {
      // Master switch: the library draws nothing when show is
      // false, even if a direction is on — so it is the OR of both.
      show: s.gridShowH || s.gridShowV,
      horizontal: { show: s.gridShowH, color: s.gridColor },
      vertical: { show: s.gridShowV, color: s.gridColor },
    },
    candle: {
      bar: {
        compareRule: s.candleComparePreviousClose
          ? 'previous_close'
          : 'current_open',
        // A hidden part draws transparent (TV 商品主體／邊框／燭芯
        // checkboxes): the configured colour is kept, so
        // re-checking restores it exactly. The price-mark follow
        // colours below still use the configured body colours.
        upColor: s.candleBodyShow ? s.candleUpColor : 'transparent',
        downColor: s.candleBodyShow ? s.candleDownColor : 'transparent',
        noChangeColor: s.candleBodyShow ? '#888888' : 'transparent',
        upBorderColor: s.candleBorderShow
          ? s.candleUpBorderColor
          : 'transparent',
        downBorderColor: s.candleBorderShow
          ? s.candleDownBorderColor
          : 'transparent',
        noChangeBorderColor: s.candleBorderShow ? '#888888' : 'transparent',
        upWickColor: s.candleWickShow ? s.candleUpWickColor : 'transparent',
        downWickColor: s.candleWickShow
          ? s.candleDownWickColor
          : 'transparent',
        noChangeWickColor: s.candleWickShow ? '#888888' : 'transparent',
      },
      // 線形圖 (klinecharts 'area'): plain line, no fill — same as
      // DARK_STYLES, only the line colour is user-settable.
      area: {
        lineSize: 1,
        lineColor: s.areaLineColor,
        backgroundColor: 'transparent',
      },
      priceMark: {
        // High/low marks use the axis text colour (no separate
        // colour control — TV shows them in the axis text colour).
        high: { show: s.priceMarkHighShow, color: s.axisTextColor },
        low: { show: s.priceMarkLowShow, color: s.axisTextColor },
        last: {
          upColor: s.candleUpColor,
          downColor: s.candleDownColor,
          noChangeColor: '#888888',
          // Follow mode: compareRule current_open + null colours ->
          // getCompareColor falls back to the up/down colours above
          // (close >= open -> up, close < open -> down), i.e. the
          // last candle's body colour; the line repaints on every
          // new last candle because setStyles runs on each
          // appearance change and the library re-resolves the
          // compare colour per data update. Fixed mode: line AND
          // tag both use the chosen colour (Ryan's screenshot:
          // orange line + orange tag) — the line style (dashed)
          // is untouched in both modes.
          compareRule: 'current_open',
          line: {
            color:
              s.priceLineColorMode === 'fixed' ? s.priceLineColor : null,
          },
          text: {
            backgroundColor:
              s.priceLineColorMode === 'fixed' ? s.priceLineColor : null,
          },
        },
      },
    },
    xAxis: axis(),
    yAxis: axis(),
    crosshair: {
      show: true,
      horizontal: { line: { color: s.crosshairColor } },
      vertical: { line: { color: s.crosshairColor } },
    },
    separator: {
      color: s.separatorColor,
    },
  };
}
