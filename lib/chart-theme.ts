/**
 * klinecharts dark theme + the custom rectangle overlay.
 *
 * CLIENT-ONLY module: importing klinecharts touches `window` at import
 * time, so this file must only be imported from client-only code
 * (Chart.tsx, loaded with ssr: false). Pure constants live in
 * lib/chart-config.ts instead.
 *
 * Verified against klinecharts 10.1.1 (installed):
 * - Built-in indicators: MA, EMA, SMA, RSI, MACD, BOLL, VOL, …
 * - Built-in overlays: straightLine, segment, rayLine,
 *   horizontalStraightLine, horizontalRayLine, verticalStraightLine,
 *   parallelStraightLine, fibonacciLine, … — but NO rectangle.
 *   (Stage F: `segment` / `straightLine` / `rayLine` are
 *   re-registered below under the same names — same geometry as
 *   the built-ins, plus end markers / midpoint dot / stats labels.)
 * - The built-in fibonacciLine hardcodes levels [1, 0.786, 0.618, 0.5,
 *   0.382, 0.236, 0] and draws every level with one shared line style,
 *   so per-level colours need the custom `fibonacciRetracement` below.
 * - Figures available for custom overlays include "rect" with attrs
 *   { x, y, width, height } and styles { style, color, borderSize,
 *   borderColor, borderStyle, borderRadius, borderDashedValue }.
 *
 * Custom overlays registered here (two points unless noted):
 *   rectangle            -> opposite corners, styles read from the overlay
 *   fibonacciRetracement -> per-level colours, levels via extendData.levels
 *   measure              -> two points, stats text, never persisted
 *   textAnnotation       -> one point, text label from extendData.text;
 *                           as a companion (id `${mainId}:text`) it is
 *                           never persisted and its label uses the
 *                           "textNoHit" figure so clicks pass through to
 *                           the main line; as a standalone drawing tool
 *                           it IS persisted and gets a point figure.
 *   simpleTag            -> re-registration of the built-in: same
 *                           full-width line + Y-axis tag, but the tag
 *                           reads extendData.tagText (else the price)
 *                           instead of the raw extendData object, and
 *                           the point figure is on so it is selectable.
 *   Line tools (Stage F: re-registrations of the built-ins under
 *   the same names — same geometry, plus extendData options):
 *   segment / straightLine / rayLine -> end markers (markerStart /
 *                           markerEnd: 'none' | 'arrow'), midpoint
 *                           dot (midDot), stats label (statsLabel:
 *                           'always' | 'hover' | 'never'); arrow
 *                           shares the same builder (its head is the
 *                           default right-end marker).
 *   Prediction / measurement batch (Stage G: TV-only tools, no
 *   klinecharts built-ins):
 *   infoLine             -> 2 points, line + always-on stats box
 *                           (Stage F stats: price, %, bars, dates,
 *                           distance, angle)
 *   trendAngle           -> 2 points, line + angle label only
 *   priceRange           -> 2 points, shaded rect + price stats
 *                           (price change, %, ticks)
 *   dateRange            -> 2 points, shaded rect + date stats
 *                           (bar count, days, date range)
 *   datePriceRange       -> 2 points, shaded rect + price and date
 *                           stats
 *   Geometry batch (TV-only tools, no klinecharts built-ins):
 *   ellipse              -> 2 points (bounding-box corners), polygon-
 *                           sampled ellipse, optional fill
 *   triangle             -> 3 points, polygon, optional fill
 *   arc                  -> 3 points (start, end, on-arc), circumcircle
 *                           arc figure, straight-line fallback when
 *                           the points are collinear
 *   curve                -> 3 points (start, control, end), quadratic
 *                           bezier sampled into a line figure
 *   path                 -> up to 50 points, polyline; double-click
 *                           (or Esc, see Chart.tsx) finishes
 *   pen                  -> like path but the line figure smooths
 *                           through the points
 *   arrow                -> 2 points, line + filled triangular head
 *   Fibonacci batch (TV-only tools, share the retracement's level
 *   options in extendData — levels / levelColors / fibExtend /
 *   fibLevelText; see the section header):
 *   fibChannel           -> 2 points, parallel lines at fib ratios
 *                           of the price move, extendable left/right
 *   fibTimeZones         -> 2 points (anchor + unit), vertical lines
 *                           at fib sequence numbers of the unit
 *   fibFan               -> 2 points, rays from the first point at
 *                           fib ratios of the price move
 *   fibArc               -> 2 points, semicircles centred on the
 *                           first point at fib ratios of the distance
 *   fibSpiral            -> 2 points (centre + radius point),
 *                           logarithmic spiral growing by φ per
 *                           quarter turn
 *   fibWedge             -> 3 points (apex + two boundary points),
 *                           rays splitting the wedge angle at fib
 *                           ratios, extended to the pane edge
 *   Pitchfork batch (TV-only tools, median + two parallel outer
 *   lines in pixel space; options in extendData — pitchExtend /
 *   showMedian / showOuter / medianBold):
 *   pitchfork            -> 3 points (P0, P1, P2), median from P0
 *                           through the P1-P2 midpoint; outer lines
 *                           through P1 and P2, parallel to the median
 *   schiffPitchfork      -> median origin at the midpoint of P0 and
 *                           the P1-P2 midpoint (50% from P0 toward M)
 *   modifiedSchiffPitchfork -> median origin at 25% from P0 toward M
 *                           (halfway between P0 and the Schiff origin)
 *   insidePitchfork      -> median origin at M itself; P0 only sets
 *                           the direction
 *   Gann batch (TV-only tools; options in extendData —
 *   gannExtend / gannAnglesEnabled / gannMainBold / gannAngleText /
 *   gannGrid / gannShowDiagonal / gannShowMidlines / gannShowLabels):
 *   gannFan              -> 2 points (anchor + direction point). The
 *                           P0->P1 line IS the 1x1 line; the other 6
 *                           angle lines are rays from P0 whose pixel
 *                           slope is k * the 1x1 pixel slope
 *                           (k = 1/8, 1/4, 1/2, 2, 4, 8), so the fan
 *                           is exact in data space (price per bar)
 *                           whatever the axis scale is
 *   gannSquare           -> 2 points (opposite corners), 4x4 grid +
 *                           diagonals + price / date scale labels
 *   gannBox              -> 2 points (opposite corners), 3x3 grid +
 *                           diagonals + midlines + scale labels
 *   Pattern batch (TV-only tools; options in extendData —
 *   patternShowLabels / patternShowNeckline / patternShowDashed /
 *   patternShowRatios):
 *   headShoulders        -> 5 points (LS, H, RS, neckline L, neckline
 *                           R): polyline LS-H-RS + dashed neckline
 *   elliottImpulse       -> 6 points (0-5): 5-segment polyline
 *   elliottCorrection    -> 4 points (0, A, B, C): 3-segment polyline
 *   abcdPattern          -> 4 points (A, B, C, D): AB, BC, CD +
 *                           dashed AD
 *   xabcdPattern         -> 5 points (X, A, B, C, D): XA, AB, BC, CD
 *                           + dashed XD + optional retracement % at
 *                           each segment midpoint
 *   threeDrives          -> 6 points (drive, retrace x3): polyline,
 *                           the three drive points labelled 1/2/3
 */

import {
  registerFigure,
  registerOverlay,
  type Bounding,
  type Chart,
  type DeepPartial,
  type Overlay,
  type OverlayCreateFiguresCallback,
  type OverlayEvent,
  type Styles,
  type TextAttrs,
  type TextStyle,
} from 'klinecharts';
import {
  MULTI_POINT_MAX_POINTS,
  type LineEndMarker,
  type StatsLabelMode,
} from '@/lib/chart-config';
import { calcPosition, readPositionSettings } from '@/lib/position-calc';
import { continuousPointsToPixels } from '@/lib/continuous-x';
import type { ResolvedTheme } from '@/lib/theme';
import {
  positionDrawTargets,
  resolveTickSize,
  type PositionControlId,
} from '@/lib/position-v2';

/**
 * G-18 (Phase 2 Step 4): klinecharts 10.1.1 deletes an overlay on
 * right-click unless the overlay's onRightClick calls preventDefault()
 * (OverlayView._figureMouseRightClickEvent -> store removeOverlay, no
 * undo, no immediate persist). Every custom overlay template below
 * carries this handler so a right-click opens the app's context menu
 * instead of silently deleting the drawing. Built-in overlays have no
 * template here; Chart.tsx's overlayCreate carries the same handler
 * for them — except segment / straightLine / rayLine, which Stage F
 * re-registers here under the same names (their templates carry the
 * handler too).
 */
const preventOverlayRightClickDelete = (e: OverlayEvent<unknown>): void => {
  e.preventDefault?.();
};

export const DARK_STYLES: DeepPartial<Styles> = {
  grid: {
    show: true,
    horizontal: { color: '#1e222d' },
    vertical: { color: '#1e222d' },
  },
  candle: {
    bar: {
      upColor: '#26a69a',
      downColor: '#ef5350',
      noChangeColor: '#888888',
    },
    // 線形圖 (klinecharts 'area'): plain line, no fill, so it reads as a
    // TradingView-style line chart instead of an area chart.
    area: {
      lineSize: 1,
      lineColor: '#2962ff',
      backgroundColor: 'transparent',
    },
    priceMark: {
      last: {
        upColor: '#26a69a',
        downColor: '#ef5350',
        noChangeColor: '#888888',
      },
    },
  },
  xAxis: {
    axisLine: { color: '#2a2e39' },
    tickLine: { color: '#2a2e39' },
    tickText: { color: '#787b86' },
  },
  yAxis: {
    axisLine: { color: '#2a2e39' },
    tickLine: { color: '#2a2e39' },
    tickText: { color: '#787b86' },
  },
  crosshair: {
    show: true,
    horizontal: { line: { color: '#758696' } },
    vertical: { line: { color: '#758696' } },
  },
  overlay: {
    point: {
      color: '#2962ff',
      borderColor: '#ffffff',
      activeColor: '#2962ff',
      activeBorderColor: '#ffffff',
      // P8 (TV Parity Audit Phase C): control-point hit area.
      // Library defaults are radius 5 / activeRadius 5 (audit R8);
      // the point figure's hit circle is radius + borderSize
      // (borderSize 1), i.e. 6px idle / 6px active before this
      // change. 6 / 7 gives a 7px idle / 8px active grab radius.
      // TV Parity Step 1 (2026-11-30, probe-proven H1): radius 10 /
      // borderSize 2 / activeRadius 10 / activeBorderSize 4 — hit
      // 12px idle / 14px active, so a press ~9px off a point still
      // grabs it. Applies to every tool still on default points
      // (position overlays use custom points with their own r=13
      // hit circle). Rendered styles are not persisted
      // (toSavedOverlay only stores line colour/size/style), so no
      // migration: all tools and old saves pick this up at once.
      radius: 10,
      borderSize: 2,
      activeRadius: 10,
      activeBorderSize: 4,
    },
    line: { color: '#2962ff' },
    rect: {
      style: 'stroke_fill',
      color: 'rgba(41, 98, 255, 0.08)',
      borderColor: '#2962ff',
      borderSize: 1,
    },
  },
  separator: {
    color: '#2a2e39',
  },
};

/**
 * Colour (hex #rrggbb, or rgb()/rgba()) -> rgba() with the given
 * alpha. UI-drawn overlays store the line colour as rgba (the
 * opacity is folded in by stylesForOverlay), so a fill computed
 * from it must replace the alpha instead of passing the opaque
 * rgba through — otherwise the fill comes out solid and hides the
 * candles underneath (and the arrows drawn in the same colour).
 * Hex input keeps the existing behaviour; anything else is
 * returned unchanged.
 */
export function hexToRgba(hex: string, alpha: number): string {
  const s = hex.trim();
  const m = /^#?([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  const rgb =
    /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*[\d.]+\s*)?\)$/i.exec(
      s,
    );
  if (rgb) {
    return `rgba(${Number(rgb[1])}, ${Number(rgb[2])}, ${Number(rgb[3])}, ${alpha})`;
  }
  return hex;
}

/**
 * Overlay-figure theme (2026-12-10, light theme). Most overlay
 * colours come from the overlay's own stored style (default blue
 * #2962ff — readable on both backgrounds) or from coloured fills
 * with white text (position pills, stats boxes — the fill is the
 * contrast, so they read on white too). The exceptions are the
 * light-grey `#d1d4dc` literals drawn straight onto the chart
 * background: the position entry line, the position drag guide,
 * and the text-annotation default colour. Those read the resolved
 * theme through this module-level flag, set by Chart's appearance
 * effect (setOverlayTheme) next to the setStyles call that
 * triggers the redraw — figure callbacks run on every render, so
 * the new colour applies with the same frame. Default 'dark':
 * an old caller that never sets the theme renders exactly as
 * before.
 */
let overlayTheme: ResolvedTheme = 'dark';

export function setOverlayTheme(theme: ResolvedTheme): void {
  overlayTheme = theme;
}

/** Light-grey line / text drawn on the chart background: pale
 *  grey on black, mid grey on white. */
function themedChartLineColor(): string {
  return overlayTheme === 'light' ? '#6b7280' : '#d1d4dc';
}

/**
 * Stage F: explicit fill colour for a closed shape, from
 * extendData.fillColor. Absent (or not a #rrggbb hex) = the fill
 * follows the line colour, so old saves and new drawings without an
 * explicit pick render exactly like before.
 */
function fillColorOf(
  overlay: { extendData?: unknown },
  lineColor: string,
): string {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  const c = ext.fillColor;
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : lineColor;
}

let rectangleRegistered = false;
let crossLineRegistered = false;

/**
 * Stage E: register the custom "crossLine" overlay once per page
 * load (TV's Cross Line tool; klinecharts 10.1.1 has no built-in).
 * One point (the click) -> a full-width horizontal line + a
 * full-height vertical line through it, same figure pattern as the
 * built-in horizontalStraightLine / verticalStraightLine (bounding
 * width / height). Colour / size / line style come from the
 * overlay itself (styles.line), so the edit bar can change them per
 * overlay. The Y-axis price label and X-axis time label are the
 * library's default axis figures (needDefault* true, shown for the
 * clicked overlay like every other line tool); the controller turns
 * the price label on by default for this tool (defaultPriceLabel).
 */
export function registerCrossLineOverlay(): void {
  if (crossLineRegistered) return;
  crossLineRegistered = true;

  registerOverlay({
    name: 'crossLine',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      if (coordinates.length < 1) return [];
      const c = coordinates[0];
      const line = overlay.styles?.line;
      const color = line?.color ?? '#2962ff';
      const size = line?.size ?? 1;
      const style = line?.style ?? 'solid';
      return [
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x: 0, y: c.y },
              { x: bounding.width, y: c.y },
            ],
          },
          styles: { color, size, style },
        },
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x: c.x, y: 0 },
              { x: c.x, y: bounding.height },
            ],
          },
          styles: { color, size, style },
        },
      ] as never;
    },
  });
}

/**
 * Register the custom "rectangle" overlay once per page load.
 * Six stored points: p0/p1 are the two diagonal corners (click
 * order) and p2..p5 are the edge midpoints (top / right / bottom /
 * left), derived values that carry no independent geometry (same
 * pattern as the position p3 — see normalizeRectanglePoints). Eight
 * draggable controls: the six stored points plus the two derived
 * corners (6 top, 7 bottom — see computeRectanglePoints: dragging
 * one writes back into the stored diagonal, so the save format
 * stays two diagonals). Colours come
 * from the overlay itself (styles.line = border, fill = border
 * colour at extendData.fillOpacity), so the edit bar can change
 * them per overlay. Control points are custom figures (the
 * position Step 2 pattern): a visible dot plus a transparent r=13
 * hit circle, always visible on coarse pointers, hover/selected-
 * only on desktop — the library's default points are off for this
 * overlay (needDefaultPointFigure false) because the defaults are
 * only drawn when hovered/selected, which a phone's single-gesture
 * point grab can never satisfy. extendData options (Phase 2
 * dialog): rectBorder (default true), rectFill (default true),
 * rectMiddleLine (default false), text (OverlayText-like, rendered
 * as an in-box label).
 */
/**
 * Whether the rectangle's axis labels should draw: the same rule
 * the library defaults used (only for the clicked/selected
 * overlay), via the controller's selected-id mirror plus the
 * library click info as a fallback. Guarded like lineStatsVisible.
 */
function rectangleAxisLabelsVisible(
  chart: Chart,
  overlay: Overlay,
): boolean {
  if (selectedOverlayIdForPoints === overlay.id) return true;
  try {
    const store = (
      chart as unknown as {
        getChartStore?: () => {
          getClickOverlayInfo?: () => { overlay?: { id?: string } | null };
        };
      }
    ).getChartStore?.();
    return store?.getClickOverlayInfo?.()?.overlay?.id === overlay.id;
  } catch {
    return false;
  }
}

export function registerRectangleOverlay(): void {
  if (rectangleRegistered) return;
  rectangleRegistered = true;
  registerTextNoHitFigure();

  registerOverlay({
    name: 'rectangle',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: false,
    // Axis labels are custom (below), NOT the library defaults: the
    // default figures draw one label per stored point, and a
    // rectangle stores six points (2 corners + 4 edge midpoints),
    // so the price axis showed up to six stacked blue labels at
    // three heights and the time axis six garbled dates at three
    // x positions (Ryan's video 2026-12-12 23:33). The custom
    // figures draw only the two edge prices / two edge dates.
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createYAxisFigures: ({ chart, overlay, coordinates, bounding, yAxis }) => {
      const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
      if (ext.priceLabel === false) return [];
      if (!rectangleAxisLabelsVisible(chart, overlay)) return [];
      const values = overlay.points
        .map((pt) => pt.value)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (values.length < 2 || coordinates.length < 2) return [];
      const topValue = Math.max(...values);
      const bottomValue = Math.min(...values);
      const ys = coordinates.map((c) => c.y);
      const topY = Math.min(...ys);
      const bottomY = Math.max(...ys);
      const isFromZero = yAxis?.isFromZero() ?? false;
      const align = isFromZero ? 'left' : 'right';
      const x = isFromZero ? 0 : bounding.width;
      const precision = chart.getSymbol()?.pricePrecision ?? 2;
      const fmt = (v: number) =>
        v.toLocaleString('en-US', {
          minimumFractionDigits: precision,
          maximumFractionDigits: precision,
        });
      const figures: Array<Record<string, unknown>> = [
        {
          type: 'rect',
          attrs: { x: 0, y: topY, width: bounding.width, height: bottomY - topY },
          ignoreEvent: true,
        },
        {
          type: 'text',
          attrs: { x, y: topY, text: fmt(topValue), align, baseline: 'middle' },
          ignoreEvent: true,
        },
      ];
      if (bottomY - topY > 1) {
        figures.push({
          type: 'text',
          attrs: { x, y: bottomY, text: fmt(bottomValue), align, baseline: 'middle' },
          ignoreEvent: true,
        });
      }
      return figures as never;
    },
    createXAxisFigures: ({ chart, overlay, coordinates, bounding }) => {
      if (!rectangleAxisLabelsVisible(chart, overlay)) return [];
      const stamps = overlay.points
        .map((pt) => pt.timestamp)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (stamps.length < 2 || coordinates.length < 2) return [];
      const leftTs = Math.min(...stamps);
      const rightTs = Math.max(...stamps);
      const xs = coordinates.map((c) => c.x);
      const leftX = Math.min(...xs);
      const rightX = Math.max(...xs);
      const fmt = (ts: number) => {
        const d = new Date(ts);
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      };
      const figures: Array<Record<string, unknown>> = [
        {
          type: 'rect',
          attrs: { x: leftX, y: 0, width: rightX - leftX, height: bounding.height },
          ignoreEvent: true,
        },
        {
          type: 'text',
          attrs: { x: leftX, y: 0, text: fmt(leftTs), align: 'center' },
          ignoreEvent: true,
        },
      ];
      if (rightX - leftX > 1) {
        figures.push({
          type: 'text',
          attrs: { x: rightX, y: 0, text: fmt(rightTs), align: 'center' },
          ignoreEvent: true,
        });
      }
      return figures as never;
    },
    createPointFigures: ({ chart, coordinates, bounding, overlay }) => {
      // ---- Same-frame draft coordinates. `coordinates` is computed
      // by the library BEFORE this callback runs, so the write-backs
      // below (Step 0 / cancel pin) only show on the NEXT render:
      // during a point drag the library re-translates the whole box
      // on every mousemove, so the preview drew a whole-box move
      // and the correct resize only appeared on release (the
      // ghost). When a write-back ran this invocation, recompute
      // the coordinates from the updated points so THIS render
      // already draws the draft.
      let effectiveCoords = coordinates;
      // Live cursor data coords during a point drag (Step 0). The
      // stored control index re-seats onto the opposite edge after
      // a flip, so the drag guide lines below must anchor to the
      // cursor — the point on the dragged edge — not to the stored
      // control's pixel. Null outside a point drag; the guides
      // fall back to the control pixel.
      let dragCursor: { timestamp: number; value: number } | null = null;
      // Eight control-point pixels from a coordinate array (stored
      // 0..5 + derived corners 6/7) — shared by the point figures
      // and the drag guide lines, so both always agree on the draft
      // geometry.
      const controlPixelPositions = (
        coords: Array<{ x: number; y: number }>,
      ): Array<{ x: number; y: number } | null> => {
        const positions: Array<{ x: number; y: number } | null> = [];
        for (let i = 0; i < 8; i++) positions.push(null);
        coords.forEach((c, i) => {
          if (i < 6) positions[i] = { x: c.x, y: c.y };
        });
        if (coords.length >= 2) {
          const a = coords[0];
          const b = coords[1];
          const leftX = Math.min(a.x, b.x);
          const rightX = Math.max(a.x, b.x);
          const topY = Math.min(a.y, b.y);
          const botY = Math.max(a.y, b.y);
          const storedTopIsLeft =
            a.y === topY ? a.x === leftX : b.x === leftX;
          const storedBotIsLeft =
            a.y === botY ? a.x === leftX : b.x === leftX;
          positions[6] = {
            x: storedTopIsLeft ? rightX : leftX,
            y: topY,
          };
          positions[7] = {
            x: storedBotIsLeft ? rightX : leftX,
            y: botY,
          };
        }
        return positions;
      };
      // ---- Step 2 control points (custom figures; same pattern as
      // the position Step 2). One visible dot + one transparent hit
      // circle per point, appended LAST to every return below so
      // the hit circles win the library's reverse-order hit test.
      // Visibility: drawn / hovered / selected only, desktop and
      // mobile alike (showCustomPoints). The hit circle is transparent but
      // hit-testing is geometric only (checkCoordinateOnCircle), so
      // it still grabs; its key makes the controller treat the press
      // as a control-point (Resizing) drag. The visible dot
      // replicates the default point look (white ring + coloured
      // centre, r=5/6, active = hovered point) and carries
      // ignoreEvent so it can never steal a press from its own hit
      // circle. positionPointStyles / hoveredPositionPointIndex are
      // the position helpers' names, but both are generic (global
      // overlay.point styles + the hover figure's key) and shared.
      const buildPointFigures = (): Array<Record<string, unknown>> => {
        const showPoints = showCustomPoints(
          chart,
          overlay,
          coordinates.length < 2,
        );
        if (!showPoints) return [];
        const pts = positionPointStyles(chart, overlay);
        const hovered = hoveredPositionPointIndex(chart, overlay);
        // Eight controls: the six stored points plus the two derived
        // corners (6 top, 7 bottom). The derived corners' pixels
        // come from the stored corners' pixels: the four corner
        // pixels are (minX, minY) / (maxX, minY) / (maxX, maxY) /
        // (minX, maxY); the derived top corner is the top pixel on
        // the side the stored top corner is not on, same for the
        // bottom. Control ids are stable (a derived corner is always
        // 6/7, even while the draw has only two coordinates), so the
        // keys never shift under the controller's point-index parse.
        const positions = controlPixelPositions(effectiveCoords);
        const out: Array<Record<string, unknown>> = [];
        positions.forEach((c, i) => {
          if (c === null) return;
          const active = hovered === i;
          const fill = active ? pts.activeColor : pts.color;
          const border = active ? pts.activeBorderColor : pts.borderColor;
          const rOuter = active ? 7 : 6;
          const rInner = active ? 6 : 5;
          out.push({
            type: 'circle',
            attrs: { x: c.x, y: c.y, r: rOuter },
            styles: { color: border },
            ignoreEvent: true,
          });
          out.push({
            type: 'circle',
            attrs: { x: c.x, y: c.y, r: rInner },
            styles: { color: fill },
            ignoreEvent: true,
          });
          out.push({
            key: `overlay_figure_point_${i}`,
            type: 'circle',
            attrs: { x: c.x, y: c.y, r: 13 },
            styles: { color: 'rgba(0,0,0,0)' },
          });
        });
        return out;
      };
      if (coordinates.length < 2) return buildPointFigures() as never;
      const pts = overlay.points;
      const p0 = pts[0];
      const p1 = pts[1];
      // True when a write-back below changed the points this
      // invocation (Step 0 / cancel pin) — the coordinates must
      // then be recomputed from the updated points (see the
      // same-frame note at the top of this callback).
      let draftWritten = false;
      // ---- Cancelled drag (Esc/blur): pin the live points to the
      // mousedown snapshot on every render until the mouseup
      // consumes it (see cancelRectangleDrag). The library keeps
      // moving the points from its press anchor on each mousemove,
      // so without the pin the mouseup would see moved points and
      // push a history step for a cancelled drag.
      if (rectangleDragCancelled.has(overlay.id)) {
        const start = rectangleDragStartPoints.get(overlay.id);
        if (start !== undefined) {
          start.forEach((p, i) => {
            const cur = pts[i];
            if (cur) {
              cur.timestamp = p.timestamp;
              cur.value = p.value;
            }
          });
          draftWritten = true;
        }
      }
      // ---- Step 0: live point-drag translation (position-v2
      // pattern). Custom point figures route through
      // eventPressedOtherMove, which moves ALL points by (pointer -
      // snapped press anchor) — a single-point drag would move the
      // whole box. Rebuild the geometry from the mousedown snapshot
      // + the live dragged control (computeRectanglePoints), so the
      // render shows the intended shape every frame. The dragged
      // control's live position IS the cursor after the library's
      // move (for a derived corner 6/7 it is computed from the live
      // stored corners); the other controls come from the snapshot,
      // so nothing accumulates across frames. Runs only while a
      // rectangle point drag is marked; a body drag (pointIndex
      // null) skips it — the library's whole-box move is already
      // the rigid translate, corrected at move end by the
      // whole-points compensation. The write-back is picked up
      // same-frame by the coordinate recompute below (see the
      // same-frame note at the top of this callback); without it,
      // the write-back would only take effect on the next render
      // and the preview would draw the library-translated box.
      if (
        rectangleDraggingId === overlay.id &&
        rectangleDraggingPoint !== null &&
        rectangleDraggingPoint >= 0 &&
        rectangleDraggingPoint <= 7
      ) {
        const start = rectangleDragStartPoints.get(overlay.id);
        const liveCursor =
          start !== undefined
            ? rectangleControlPoint(
                pts as Array<{ timestamp: number; value: number }>,
                rectangleDraggingPoint,
              )
            : null;
        if (start !== undefined && liveCursor !== null) {
          // Keep the cursor for the drag guide lines below: after
          // a flip the stored control below is the opposite edge,
          // but liveCursor is still the point on the dragged edge.
          dragCursor = liveCursor;
          const next = computeRectanglePoints(
            start,
            rectangleDraggingPoint,
            liveCursor,
          );
          next.forEach((p, i) => {
            const cur = pts[i];
            if (cur) {
              cur.timestamp = p.timestamp;
              cur.value = p.value;
            }
          });
          draftWritten = true;
        }
      }
      // ---- Step 2: re-derive the midpoints from the corners.
      // Midpoints are derived values: a corner drag, a dialog edit
      // of a corner, a restore or a paste all flow through here, so
      // the stored midpoints can never go stale. When this actually
      // rewrites a midpoint (normalizeRectanglePoints returns a new
      // array), the recompute below picks it up same-frame, so a
      // dialog edit never leaves a midpoint drawn one frame stale.
      if (
        p0?.value !== undefined &&
        p1?.value !== undefined &&
        p0?.timestamp !== undefined &&
        p1?.timestamp !== undefined
      ) {
        const next = normalizeRectanglePoints(
          pts as Array<{ timestamp: number; value: number }>,
        );
        if (next !== pts) draftWritten = true;
        for (let i = 2; i < 6 && i < next.length; i++) {
          pts[i] = next[i];
        }
      }
      // ---- Same-frame draft (see the note at the top of this
      // callback): if Step 0 / the cancel pin rewrote the points
      // above, recompute the coordinates from them now, so the box,
      // the guide lines and the control points below all draw the
      // draft on THIS render instead of the library-translated
      // geometry. No write-back ran on an ordinary render, so the
      // library's coordinates are already exact there and this is
      // skipped.
      if (draftWritten) {
        // Continuous X (2026-12-13): convertToPixel quantizes the
        // timestamp to the nearest bar; the draft points are
        // sub-bar during a drag, so interpolate or the box edge
        // jumps candle to candle while the points move smoothly.
        const arr = continuousPointsToPixels(
          chart,
          pts as Array<{ timestamp: number; value: number }>,
        ).filter(
          (c): c is { x: number; y: number } =>
            typeof c?.x === 'number' &&
            typeof c?.y === 'number' &&
            Number.isFinite(c.x) &&
            Number.isFinite(c.y),
        );
        if (arr.length >= 2) effectiveCoords = arr;
      }
      // ---- Box figures. Built from the effective coordinates
      // (the draft when a point drag rewrote the points this
      // render). A degenerate box (zero width or height) draws no
      // rect / midline / text, but its points still render below,
      // so it stays grabbable.
      const [a, b] = effectiveCoords;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const width = Math.abs(b.x - a.x);
      const height = Math.abs(b.y - a.y);
      const hasBox = width >= 1 && height >= 1;
      const line = overlay.styles?.line;
      const border =
        line?.color ?? overlay.styles?.rect?.borderColor ?? '#2962ff';
      const size = line?.size ?? overlay.styles?.rect?.borderSize ?? 1;
      const borderStyle = line?.style ?? 'solid';
      const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
      const fillOpacity =
        typeof ext.fillOpacity === 'number' ? ext.fillOpacity : 0.08;
      const showBorder = ext.rectBorder !== false;
      const showFill = ext.rectFill !== false;
      const showMiddleLine = ext.rectMiddleLine === true;
      const figures: Array<Record<string, unknown>> = [];
      if (hasBox && (showBorder || showFill)) {
        figures.push({
          type: 'rect',
          attrs: { x, y, width, height },
          styles: {
            style:
              showBorder && showFill
                ? 'stroke_fill'
                : showBorder
                  ? 'stroke'
                  : 'fill',
            color: hexToRgba(fillColorOf(overlay, border), fillOpacity),
            borderColor: border,
            borderSize: size,
            borderStyle,
          },
        });
      }
      if (hasBox && showMiddleLine) {
        figures.push({
          type: 'line',
          attrs: {
            coordinates: [
              { x, y: y + height / 2 },
              { x: x + width, y: y + height / 2 },
            ],
          },
          styles: { color: border, size: 1, style: borderStyle },
        });
      }
      const text = ext.text as OverlayTextLike | undefined;
      if (
        hasBox &&
        text &&
        typeof text.content === 'string' &&
        text.content.length > 0
      ) {
        const tx =
          text.alignH === 'left'
            ? x + 6
            : text.alignH === 'right'
              ? x + width - 6
              : x + width / 2;
        const ty =
          text.alignV === 'top'
            ? y + 6
            : text.alignV === 'bottom'
              ? y + height - 6
              : y + height / 2;
        figures.push(...textFigures(text.content, tx, ty, text));
      }
      // ---- Drag guide lines (TV feedback). While a control point
      // is being dragged, dashed guides run from the dragged edge /
      // point to the axes at the draft geometry: a horizontal line
      // at the dragged top/bottom edge's price to the price axis, a
      // vertical line at the dragged left/right edge's time to the
      // time axis; corner drags get both. ignoreEvent so the guides
      // never steal a press meant for empty space.
      if (
        hasBox &&
        rectangleDraggingId === overlay.id &&
        rectangleDraggingPoint !== null &&
        rectangleDraggingPoint >= 0 &&
        rectangleDraggingPoint <= 7
      ) {
        const dp = rectangleDraggingPoint;
        // Guide anchor: the cursor's pixel, not the stored
        // control's. After a flip the stored control has re-seated
        // onto the opposite edge, so its pixel would anchor the
        // guides to the far edge while the hand is on the near one.
        // The live cursor (Step 0) sits on the dragged edge in
        // every frame — the box corner / edge IS the cursor, so
        // this matches the control pixel exactly before a flip. A
        // horizontal-only drag (3/5) keeps the vertical guide's
        // start at the edge midpoint, as before: the cursor's y is
        // free there and must not move the guide's start point.
        let dragPos = controlPixelPositions(effectiveCoords)[dp];
        if (dragCursor !== null) {
          const c = continuousPointsToPixels(chart, [dragCursor])[0];
          if (
            c !== undefined &&
            typeof c.x === 'number' &&
            typeof c.y === 'number' &&
            Number.isFinite(c.x) &&
            Number.isFinite(c.y)
          ) {
            dragPos = {
              x: c.x,
              y: dp === 3 || dp === 5 ? y + height / 2 : c.y,
            };
          }
        }
        if (dragPos !== null) {
          if (
            (dp === 2 ||
              dp === 4 ||
              dp === 0 ||
              dp === 1 ||
              dp === 6 ||
              dp === 7) &&
            x + width < bounding.width
          ) {
            figures.push({
              type: 'line',
              attrs: {
                coordinates: [
                  { x: x + width, y: dragPos.y },
                  { x: bounding.width, y: dragPos.y },
                ],
              },
              styles: { color: border, size: 1, style: 'dashed' },
              ignoreEvent: true,
            });
          }
          if (
            (dp === 3 ||
              dp === 5 ||
              dp === 0 ||
              dp === 1 ||
              dp === 6 ||
              dp === 7) &&
            dragPos.y < bounding.height
          ) {
            figures.push({
              type: 'line',
              attrs: {
                coordinates: [
                  { x: dragPos.x, y: dragPos.y },
                  { x: dragPos.x, y: bounding.height },
                ],
              },
              styles: { color: border, size: 1, style: 'dashed' },
              ignoreEvent: true,
            });
          }
        }
      }
      return [...figures, ...buildPointFigures()] as never;
    },
  });
}

let horizontalRayRegistered = false;

/**
 * Last rendered anchor/direction timestamps per horizontal-ray id,
 * for the drag hook's follow logic (G2, Phase A). Updated in the
 * ray figure callback (runs every render) and in the hook itself
 * after it adjusts a point, so consecutive hook calls without an
 * intervening render stay consistent. Entries are tiny and live
 * for the page session; a deleted overlay's entry is never read
 * again (same snapshot pattern as the position code).
 */
const rayLastPoints = new Map<string, { anchorTs: number; dirTs: number }>();

/**
 * Ray point-drag mark (G2): set by the controller's
 * onPressedMoveStart for a horizontal-ray control-point press,
 * cleared on onPressedMoveEnd. The drag hook only translates the
 * direction point while this is set: a dialog edit / restore /
 * preset write changes the same points but is not a drag, so it
 * must never translate (same shape as the position/rectangle
 * marks). Only one overlay can be dragged at a time, so a single
 * id is enough; a stale id is harmless because it only ever
 * enables the translate for that one (deleted) overlay.
 */
let rayDraggingId: string | null = null;
let rayDraggingPoint: number | null = null;

/**
 * Mousedown snapshot per horizontal-ray overlay id, for Esc / blur
 * restore (the rectangle snapshot pattern). Written at press start
 * by markRayDragStart, cleared at move end (or when a cancelled
 * drag is consumed). Only a snapshot restores the price on cancel
 * (there is no live timestamp pin any more — removed 2026-12-09
 * per Ryan, the ray must move left/right).
 */
const rayDragStartPoints = new Map<
  string,
  Array<{ timestamp: number; value: number }>
>();

/**
 * Overlay ids whose horizontal-ray drag was cancelled by Esc / blur.
 * The snapshot stays in rayDragStartPoints until the mouseup
 * consumes it: the controller holds the press snapshot on every
 * move frame while the id is here, and move end restores it
 * explicitly and skips the release snap / compensation.
 */
const rayDragCancelled = new Set<string>();

export function markRayDragStart(
  id: string,
  pointIndex: number | null,
  points?: Array<{ timestamp?: number; value?: number }>,
): void {
  rayDraggingId = id;
  rayDraggingPoint = pointIndex;
  // A new drag supersedes any cancelled drag left behind by a blur
  // whose mouseup never arrived.
  rayDragCancelled.delete(id);
  // Snapshot the live points for Esc / blur restore. Both points
  // must carry timestamp + value; otherwise no snapshot and move
  // end falls back to the timestamp-only restore.
  if (points !== undefined && points.length >= 2) {
    const p0 = points[0];
    const p1 = points[1];
    if (
      p0?.timestamp !== undefined &&
      p0?.value !== undefined &&
      p1?.timestamp !== undefined &&
      p1?.value !== undefined
    ) {
      rayDragStartPoints.set(id, [
        { timestamp: p0.timestamp, value: p0.value },
        { timestamp: p1.timestamp, value: p1.value },
      ]);
    }
  }
}

/**
 * Clears the drag mark for an overlay. Returns the point index
 * that was being dragged (null for a body drag, or when no drag
 * was marked). Called first in the controller's onPressedMoveEnd
 * so the early returns there never leave it set. The snapshot is
 * cleared too: a normal move end has no further use for it. A
 * cancelled drag's mark was already cleared by cancelRayDrag, so
 * this is a no-op there and the snapshot survives for the consume.
 */
export function markRayDragEnd(id: string): number | null {
  if (rayDraggingId === id) {
    const pointIndex = rayDraggingPoint;
    rayDraggingId = null;
    rayDraggingPoint = null;
    rayDragStartPoints.delete(id);
    return pointIndex;
  }
  return null;
}

/**
 * Esc / blur mid-drag: restore the mousedown snapshot and clear the
 * drag mark, but keep the snapshot + a cancelled mark so the
 * controller holds the press snapshot on every move frame until
 * the mouseup (consumeRayDragCancelled) and move end can restore
 * it explicitly. Returns true when a ray drag was in progress and
 * restored. A no-op when no ray drag is marked. Mirrors
 * cancelRectangleDrag.
 */
export function cancelRayDrag(chart: Chart): boolean {
  if (rayDraggingId === null) return false;
  const id = rayDraggingId;
  const start = rayDragStartPoints.get(id);
  rayDraggingId = null;
  rayDraggingPoint = null;
  if (start === undefined) return false;
  rayDragCancelled.add(id);
  const live = chart.getOverlays({ id })[0];
  if (!live) {
    rayDragCancelled.delete(id);
    rayDragStartPoints.delete(id);
    return false;
  }
  chart.overrideOverlay({
    id,
    points: start.map((p) => ({ ...p })),
  });
  return true;
}

/**
 * Whether this overlay's horizontal-ray drag was cancelled by
 * Esc / blur and not yet consumed by the mouseup.
 */
export function isRayDragCancelled(id: string): boolean {
  return rayDragCancelled.has(id);
}

/**
 * Consume a cancelled horizontal-ray drag (called by the
 * controller's onPressedMoveEnd). Returns the mousedown snapshot
 * when this overlay's drag was cancelled by Esc/blur, so move end
 * can restore it explicitly before the history comparison; null
 * otherwise. Cleans up the cancelled mark + snapshot either way.
 */
export function consumeRayDragCancelled(
  id: string,
): Array<{ timestamp: number; value: number }> | null {
  if (!rayDragCancelled.has(id)) return null;
  rayDragCancelled.delete(id);
  const start = rayDragStartPoints.get(id) ?? null;
  rayDragStartPoints.delete(id);
  return start;
}

/**
 * Register the custom "horizontalRayLine" overlay once per page
 * load. It REPLACES the klinecharts built-in of the same name:
 * registerOverlay overwrites by name (the `overlays` map is keyed
 * on it, no guard), and the terminal already overrides built-ins
 * this way for rectangle / position / geometry tools. The built-in
 * takes TWO clicks to place (totalStep 3: anchor, then a direction
 * point that decides whether the ray extends left or right);
 * TradingView places a horizontal ray with ONE click at the price,
 * extending right from the click point. The custom template is
 * single-click (totalStep 2, like the position v2): the click sets
 * the anchor, and onDrawEnd appends the direction point one hundred
 * bars to the right (controller) — far enough that the library's
 * click selection (p0->p1 segment only) covers the visible ray.
 * verbatim: the ray figure (anchor to the pane edge), the
 * pointer-following drag (both points follow the pointer in
 * time and value, TV-like) and a p0-only anchor handle
 * (rayLine pattern — the library's default points draw one
 * dot per coordinate, so they are off).
 * No X-axis figures: the direction point's date is anchor+100
 * bars, not a real date, so its axis label and the p0->p1 range
 * rect are noise. A saved ray whose
 * direction point sits LEFT of its anchor keeps extending left —
 * the old two-click direction is preserved, not flipped.
 */
export function registerHorizontalRayOverlay(): void {
  if (horizontalRayRegistered) return;
  horizontalRayRegistered = true;

  registerOverlay({
    name: 'horizontalRayLine',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 2,
    // 2026-12-08 (Ryan: ray shows two dots + bottom red box):
    // needDefaultPointFigure off — the library draws one big dot
    // per coordinate and cannot be limited to p0, so the anchor
    // handle is drawn by hand below (rayLine pattern, p0 only).
    // needDefaultXAxisFigure off — the library draws one date
    // label per point plus a rect spanning them on the time axis;
    // the direction point's date is anchor+100 bars (not real),
    // so both the labels and the rect are noise. The Y-axis price
    // label stays (both points share the price, so it is one).
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, coordinates, bounding, overlay }) => {
      if (coordinates.length < 1) return [];
      // G2 baseline: remember the rendered anchor/direction
      // timestamps so the drag hook can tell how far the anchor
      // moved since the last render. Only with two points: during
      // the draw preview there is just the anchor.
      const rp0 = overlay.points?.[0];
      const rp1 = overlay.points?.[1];
      if (
        typeof overlay.id === 'string' &&
        rp0?.timestamp !== undefined &&
        rp1?.timestamp !== undefined
      ) {
        rayLastPoints.set(overlay.id, {
          anchorTs: rp0.timestamp,
          dirTs: rp1.timestamp,
        });
      }
      // During the draw preview there is only the anchor: extend
      // right from the cursor (TV shows the ray extending right
      // before the click). With two points, the direction point
      // decides: right of the anchor -> right edge, left -> left
      // edge (the built-in's rule, so old saves keep their side).
      const anchor = coordinates[0];
      const endX =
        coordinates.length >= 2 &&
        coordinates[1] !== undefined &&
        coordinates[0].x >= coordinates[1].x
          ? 0
          : bounding.width;
      return [
        {
          type: 'line',
          attrs: {
            coordinates: [anchor, { x: endX, y: anchor.y }],
          },
        },
        // p0-only anchor handle, shared with rayLine
        // (rayLinePointFigures: white ring r=6 + line-coloured
        // centre r=5 + transparent r=13 hit circle keyed
        // `overlay_figure_point_0`, which is what the controller
        // recognises as a point drag for markRayDragStart). The
        // direction point gets no handle and can never be grabbed.
        // A handle press routes through eventPressedOtherMove
        // (rigid translate of both points), so the p0->p1 offset
        // is preserved and the ray can never flip; the G2 hook in
        // performEventPressedMove only runs for default-point
        // presses and dialog/restore overrides now. The handle
        // goes last so its hit circle wins the library's
        // reverse-order hit test over the line itself.
        ...rayLinePointFigures(chart, overlay, coordinates),
      ] as never;
    },
    performEventPressedMove: ({ points, performPoint }) => {
      // Both points take the pointer's value (the built-in's
      // rule): a horizontal ray has one price. Timestamps are
      // left alone here — they follow the pointer via the
      // library's rigid translate (the anchor pin was removed
      // 2026-12-09 per Ryan: the ray must move left/right).
      if (performPoint.value === undefined) return;
      if (points[0] !== undefined) points[0].value = performPoint.value;
      if (points[1] !== undefined) points[1].value = performPoint.value;
      // G2: keep the ray extending right. The library rigid-
      // translates both points on a drag, so the direction
      // point already follows the anchor and the ray cannot
      // flip (the figure rule draws to the left edge when the
      // direction sits left of the anchor). The direction
      // point itself is a shadow point: it stays pinned to the
      // anchor plus its last rendered offset, so a zoomed-out
      // direction dot can never flip the ray. (The anchor
      // timestamp pin that used to sit here — "the anchor is
      // a price-only control" — was removed 2026-12-09 per
      // Ryan: the ray must move left/right, TV-like.) Only
      // while a point drag is marked (controller): this hook
      // also runs on override (dialog edit / restore / preset
      // write), which must never translate. An old
      // left-extending save keeps its (negative) offset, so
      // its direction is preserved, not flipped.
      if (rayDraggingId === null) return;
      const last = rayLastPoints.get(rayDraggingId);
      if (last === undefined) return;
      const p0 = points[0];
      const p1 = points[1];
      if (p0 === undefined || p1 === undefined) return;
      if (p0.timestamp === undefined) return;
      if (rayDraggingPoint === 0) {
        // Anchor: no timestamp restore any more — it follows
        // the pointer in time. Nothing to do here; the rigid
        // translate already moved both points together.
      } else if (rayDraggingPoint === 1) {
        p1.timestamp = p0.timestamp + (last.dirTs - last.anchorTs);
      } else {
        return;
      }
      rayLastPoints.set(rayDraggingId, {
        anchorTs: p0.timestamp,
        dirTs: p1.timestamp ?? last.dirTs,
      });
    },
    performEventMoveForDrawing: ({ currentStep, points, performPoint }) => {
      // Step 2 never occurs with totalStep 2 (the draw ends on the
      // first click); kept for parity with the built-in.
      if (currentStep === 2 && points[0] !== undefined) {
        points[0].value = performPoint.value;
      }
    },
  });
}

let positionRegistered = false;

/**
/**
 * Mousedown snapshot per rectangle overlay id, for the figure
 * callback's drag rules (the position snapshot pattern, position-v2 style). The callback rebuilds the geometry
 * from this snapshot + the live dragged control every frame
 * (computeRectanglePoints), so a point drag can never accumulate
 * across frames and Esc / blur can restore it. Written at press
 * start, cleared at move end (or when a cancelled drag is
 * consumed). Entries are tiny and only live for the page session;
 * a deleted overlay's entry is simply never read again.
 */
const rectangleDragStartPoints = new Map<
  string,
  Array<{ timestamp: number; value: number }>
>();

/**
 * Overlay ids whose rectangle drag was cancelled by Esc / blur.
 * The snapshot stays in rectangleDragStartPoints until the mouseup
 * consumes it: the figure callback pins the live points back to the
 * snapshot on every render while the id is here (the library keeps
 * moving the points from its press anchor on each mousemove, so
 * without the pin the mouseup would see moved points and push a
 * history step for a cancelled drag).
 */
const rectangleDragCancelled = new Set<string>();

/**
 * Overlay id the user is currently pressing/dragging on a rectangle
 * (set by the controller's onPressedMoveStart, cleared on
 * onPressedMoveEnd), plus the control-point index when the press
 * grabbed a point (null for a body press). Same shape as the
 * position mark: the figure callback only translates a point drag
 * while this is set, so a dialog edit / restore / preset write —
 * which changes the same points but is not a drag — never
 * translates. Only one overlay can be dragged at a time, so a
 * single id is enough; a stale id is harmless because it only ever
 * enables the translate for that one (deleted) overlay.
 */
let rectangleDraggingId: string | null = null;
let rectangleDraggingPoint: number | null = null;

export function markRectangleDragStart(
  id: string,
  pointIndex: number | null,
  points?: Array<{ timestamp?: number; value?: number }>,
): void {
  rectangleDraggingId = id;
  rectangleDraggingPoint = pointIndex;
  // A new drag supersedes any cancelled drag left behind by a blur
  // whose mouseup never arrived.
  rectangleDragCancelled.delete(id);
  // Snapshot the live points for the figure callback's per-frame
  // recompute (computeRectanglePoints) and for Esc / blur restore.
  // Normalised first: a legacy 2-point save must already have its
  // midpoints here (overlayCreate normalises on restore), but
  // normalise defensively so the snapshot is always six points.
  // No snapshot when the points are unusable: the figure callback
  // then skips its translation and move end falls back to the
  // library's whole-box move + the release compensation.
  if (points !== undefined) {
    const norm = normalizeRectanglePoints(
      points as Array<{ timestamp: number; value: number }>,
    );
    if (
      norm.length >= 6 &&
      norm.every(
        (p) => p.timestamp !== undefined && p.value !== undefined,
      )
    ) {
      rectangleDragStartPoints.set(
        id,
        norm.map((p) => ({
          timestamp: p.timestamp as number,
          value: p.value as number,
        })),
      );
    }
  }
}

/**
 * Clears the drag mark for an overlay. Returns the point index that
 * was being dragged (null for a body drag, or when no drag was
 * marked) so the controller's move-end handler can tell a point
 * drag from a body drag when it applies the release compensation
 * and the Shift shape constrain. The snapshot is cleared too: a
 * normal move end has no further use for it.
 */
export function markRectangleDragEnd(id: string): number | null {
  if (rectangleDraggingId === id) {
    const pointIndex = rectangleDraggingPoint;
    rectangleDraggingId = null;
    rectangleDraggingPoint = null;
    rectangleDragStartPoints.delete(id);
    return pointIndex;
  }
  return null;
}

/**
 * Esc / blur mid-drag: restore the mousedown snapshot and clear the
 * drag mark, but keep the snapshot + a cancelled mark so the figure
 * callback pins the live points back to it on every render until
 * the mouseup (consumeRectangleDragCancelled) and move end can
 * restore it explicitly. Returns true when a rectangle drag was in
 * progress and restored. A no-op when no rectangle drag is marked.
 */
export function cancelRectangleDrag(chart: Chart): boolean {
  if (rectangleDraggingId === null) return false;
  const id = rectangleDraggingId;
  const start = rectangleDragStartPoints.get(id);
  rectangleDraggingId = null;
  rectangleDraggingPoint = null;
  if (start === undefined) return false;
  rectangleDragCancelled.add(id);
  const live = chart.getOverlays({ id })[0];
  if (!live) {
    rectangleDragCancelled.delete(id);
    rectangleDragStartPoints.delete(id);
    return false;
  }
  chart.overrideOverlay({
    id,
    points: start.map((p) => ({ ...p })),
  });
  return true;
}

/**
 * Consume a cancelled rectangle drag (called by the controller's
 * onPressedMoveEnd). Returns the mousedown snapshot when this
 * overlay's drag was cancelled by Esc/blur, so move end can restore
 * it explicitly before the history comparison; null otherwise.
 * Cleans up the cancelled mark + snapshot either way.
 */
export function consumeRectangleDragCancelled(
  id: string,
): Array<{ timestamp: number; value: number }> | null {
  if (!rectangleDragCancelled.has(id)) return null;
  rectangleDragCancelled.delete(id);
  const start = rectangleDragStartPoints.get(id) ?? null;
  rectangleDragStartPoints.delete(id);
  return start;
}

/**
 * Rectangle point layout. p0/p1 are the two diagonal corners (click
 * order, never re-sorted); p2..p5 are the edge midpoints, derived
 * values that carry no independent geometry (same pattern as the
 * position p3): p2 = top midpoint, p3 = right midpoint, p4 = bottom
 * midpoint, p5 = left midpoint. The midpoint timestamp is the
 * arithmetic mean of the two corner timestamps and the midpoint
 * value the mean of the two corner values — the pixel midpoint and
 * the (timestamp, value) midpoint agree to within half a candle,
 * and the figure callback re-derives them every render, so any
 * residual offset never persists. Shared by the figure callback
 * (live, during drags), the draw-end / restore normaliser in the
 * controller, and the Shift move-end hook. Returns the input array
 * unchanged when nothing needs deriving.
 */
export function normalizeRectanglePoints(
  points: Array<{ timestamp: number; value: number }>,
): Array<{ timestamp: number; value: number }> {
  if (points.length < 2) return points;
  const p0 = points[0];
  const p1 = points[1];
  if (
    p0?.timestamp === undefined ||
    p0?.value === undefined ||
    p1?.timestamp === undefined ||
    p1?.value === undefined
  ) {
    return points;
  }
  const leftTs = Math.min(p0.timestamp, p1.timestamp);
  const rightTs = Math.max(p0.timestamp, p1.timestamp);
  const topVal = Math.max(p0.value, p1.value);
  const botVal = Math.min(p0.value, p1.value);
  const midTs = (leftTs + rightTs) / 2;
  const midVal = (topVal + botVal) / 2;
  const derived = [
    { timestamp: midTs, value: topVal },
    { timestamp: rightTs, value: midVal },
    { timestamp: midTs, value: botVal },
    { timestamp: leftTs, value: midVal },
  ];
  let changed = points.length !== 6;
  if (!changed) {
    for (let i = 0; i < 4; i++) {
      const cur = points[2 + i];
      if (
        cur?.timestamp !== derived[i].timestamp ||
        cur?.value !== derived[i].value
      ) {
        changed = true;
        break;
      }
    }
  }
  if (!changed) return points;
  return [p0, p1, ...derived];
}

/**
 * The rectangle's four edges + the stored diagonal's orientation,
 * from a six-point array. Null when the corners are unusable.
 * Ties (a degenerate zero-width / zero-height box) fall to p0 so
 * the two stored corners always stay diagonal opposites.
 */
function rectangleEdges(points: Array<{ timestamp: number; value: number }>): {
  leftTs: number;
  rightTs: number;
  topVal: number;
  botVal: number;
  p0IsLeft: boolean;
  p0IsTop: boolean;
} | null {
  const p0 = points[0];
  const p1 = points[1];
  if (
    p0 === undefined ||
    p1 === undefined ||
    p0.timestamp === undefined ||
    p0.value === undefined ||
    p1.timestamp === undefined ||
    p1.value === undefined
  ) {
    return null;
  }
  return {
    leftTs: Math.min(p0.timestamp, p1.timestamp),
    rightTs: Math.max(p0.timestamp, p1.timestamp),
    topVal: Math.max(p0.value, p1.value),
    botVal: Math.min(p0.value, p1.value),
    p0IsLeft: p0.timestamp <= p1.timestamp,
    p0IsTop: p0.value >= p1.value,
  };
}

/**
 * The (timestamp, value) of any of the eight rectangle controls,
 * from a six-point array. Corners 0/1 and midpoints 2..5 are
 * stored; 6/7 are the derived corners (6 top, 7 bottom), computed
 * from the edges: the derived top corner sits on the side the
 * stored top corner is NOT on, same for the bottom. Null for an
 * unknown control id or unusable corners.
 */
export function rectangleControlPoint(
  points: Array<{ timestamp: number; value: number }>,
  controlId: number,
): { timestamp: number; value: number } | null {
  const e = rectangleEdges(points);
  if (e === null) return null;
  if (controlId >= 0 && controlId <= 5) {
    const p = points[controlId];
    if (p === undefined) return null;
    return { timestamp: p.timestamp, value: p.value };
  }
  if (controlId === 6 || controlId === 7) {
    // The stored top corner is p0 when p0 is top, else p1; the
    // derived top corner is on the other side. Same for bottom.
    const storedTopIsLeft = e.p0IsTop ? e.p0IsLeft : !e.p0IsLeft;
    const storedBotIsLeft = e.p0IsTop ? !e.p0IsLeft : e.p0IsLeft;
    if (controlId === 6) {
      return {
        timestamp: storedTopIsLeft ? e.rightTs : e.leftTs,
        value: e.topVal,
      };
    }
    return {
      timestamp: storedBotIsLeft ? e.rightTs : e.leftTs,
      value: e.botVal,
    };
  }
  return null;
}

/**
 * Pure rectangle geometry: the six stored points after dragging one
 * control to `cursor`, from the mousedown snapshot. The single
 * source of truth for a rectangle point drag — the figure callback
 * (live, per frame), the move-end compensation (final, from the raw
 * press -> release delta) and the Shift hook all derive from it, so
 * preview and commit can never disagree (position-v2 rule 3).
 *
 * The rectangle is its four edges. A corner drag moves one end of
 * a diagonal: the new edges are the bounding box of (cursor,
 * diagonal opposite) — the opposite corner stays, the two adjacent
 * corners follow their shared edge. A midpoint drag moves one edge
 * only. The stored diagonal keeps the snapshot's orientation (p0
 * keeps its left/right + top/bottom role), so the dialog's 角 1 /
 * 角 2 stay with the same physical corners — except a drag that
 * flips the box past the opposite edge, where the dragged corner
 * changes geometric role and the stored points re-seat onto the
 * new diagonal (the box itself stays correct; only the 角 labels
 * swap). Flips are allowed: dragging a corner past the opposite
 * edge inverts the box, TradingView-style.
 */
export function computeRectanglePoints(
  startPoints: Array<{ timestamp: number; value: number }>,
  controlId: number,
  cursor: { timestamp: number; value: number },
): Array<{ timestamp: number; value: number }> {
  const e = rectangleEdges(startPoints);
  if (e === null) return startPoints;
  let { leftTs, rightTs, topVal, botVal } = e;
  if (controlId === 0 || controlId === 1) {
    const opp = rectangleControlPoint(
      startPoints,
      controlId === 0 ? 1 : 0,
    );
    if (opp === null) return startPoints;
    leftTs = Math.min(cursor.timestamp, opp.timestamp);
    rightTs = Math.max(cursor.timestamp, opp.timestamp);
    topVal = Math.max(cursor.value, opp.value);
    botVal = Math.min(cursor.value, opp.value);
  } else if (controlId === 2) {
    topVal = cursor.value;
  } else if (controlId === 4) {
    botVal = cursor.value;
  } else if (controlId === 3) {
    rightTs = cursor.timestamp;
  } else if (controlId === 5) {
    leftTs = cursor.timestamp;
  } else if (controlId === 6 || controlId === 7) {
    const opp = rectangleControlPoint(
      startPoints,
      controlId === 6 ? 7 : 6,
    );
    if (opp === null) return startPoints;
    leftTs = Math.min(cursor.timestamp, opp.timestamp);
    rightTs = Math.max(cursor.timestamp, opp.timestamp);
    topVal = Math.max(cursor.value, opp.value);
    botVal = Math.min(cursor.value, opp.value);
  } else {
    return startPoints;
  }
  // Rebuild the stored diagonal from the new edges, keeping the
  // snapshot's orientation (p0 keeps its left/right + top/bottom
  // role). A flipped box re-seats: p0 becomes whichever geometric
  // corner its role now names.
  const p0 = {
    timestamp: e.p0IsLeft ? leftTs : rightTs,
    value: e.p0IsTop ? topVal : botVal,
  };
  const p1 = {
    timestamp: e.p0IsLeft ? rightTs : leftTs,
    value: e.p0IsTop ? botVal : topVal,
  };
  return normalizeRectanglePoints([p0, p1]);
}

/**
 * Position drag mark (Phase B §4.3): set by the controller's
 * onPressedMoveStart for a position control-point press, cleared on
 * onPressedMoveEnd (and on Esc/blur cancel). The figure callback
 * only draws drag guide lines while this is set: a dialog edit /
 * restore / preset write changes the same points but is not a drag,
 * so it must never draw guides (same shape as the rectangle/ray
 * marks). This is a fresh Phase B mark — NOT the deleted v2
 * markPositionDragStart/End, which were figure-callback write-back
 * hooks the pure renderer no longer needs.
 */
let positionDraggingId: string | null = null;
let positionDraggingControl: PositionControlId | null = null;

export function markPositionDragStart(
  id: string,
  control: PositionControlId | null,
): void {
  positionDraggingId = id;
  positionDraggingControl = control;
}

/**
 * Clears the drag mark for an overlay. Returns the control point
 * that was being dragged (null for a body drag, or when no drag
 * was marked). Called first in the controller's onPressedMoveEnd
 * so the early returns there never leave it set.
 */
export function markPositionDragEnd(id: string): PositionControlId | null {
  if (positionDraggingId === id) {
    const control = positionDraggingControl;
    positionDraggingId = null;
    positionDraggingControl = null;
    return control;
  }
  return null;
}

/**
 * Visible price range (min low / max high of the candles in view),
 * for the draw preview's default stop — the same window the
 * controller's getVisiblePriceRange reads at draw end, so the
 * preview stop and the committed stop agree. Null when no data is
 * loaded (the preview then falls back to 3% of the entry price,
 * same as the commit path).
 */
function visiblePriceRange(chart: Chart): { min: number; max: number } | null {
  try {
    const range = chart.getVisibleRange();
    const list = chart.getDataList() ?? [];
    const from = Math.max(0, Math.floor(range.realFrom));
    const to = Math.min(list.length - 1, Math.ceil(range.realTo));
    let min = Infinity;
    let max = -Infinity;
    for (let i = from; i <= to; i++) {
      const k = list[i];
      if (!k) continue;
      if (k.low < min) min = k.low;
      if (k.high > max) max = k.high;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    return { min, max };
  } catch {
    return null;
  }
}

/**
 * Register the custom "longPosition" / "shortPosition" overlays once
 * per page load. Three stored points (v2): p0 = entry (tStart),
 * p1 = target (tEnd), p2 = stop (tEnd); side is sign(target − entry).
 * Four rendered control points: key 0 entry-line left end, key 1
 * target-line midpoint, key 2 stop-line midpoint, key 3 entry-line
 * right end (derived, not stored). The draw takes two clicks
 * (totalStep 3, Phase B §4.2): the first sets the entry, the second
 * (or a press-drag release) sets the target; the stop is appended
 * at draw end at the 3% visible-range default, and the target is
 * the second point as clicked (snapped to tick). During step 2 the
 * figure callback draws the provisional position (entry / TP /
 * default-SL lines, zones, labels) from the live preview point.
 * Drags (Phase B §4.3): dragging a target/stop midpoint moves that
 * price only; dragging the entry line moves only the entry price;
 * dragging an entry end moves its time AND the entry price (the
 * other end's time and TP/SL never move); a body drag moves the
 * whole box in time and price with R:R unchanged. The entry price
 * is clamped between TP/SL ± 1 tick and can never flip the box.
 * The entry price is also editable in the dialog, with the arrow
 * keys, by multi-select follow or by paste. Zones use the
 * per-overlay profit/risk colours (extendData.posProfitColor /
 * posRiskColor); the entry line uses the overlay line colour.
 * Labels (Ryan 2026-12-10, TV-style pills): shown only while the
 * position is being drawn, hovered, or selected — idle positions
 * stay clean (zones + entry line only). Stop pill (risk colour)
 * straddles the stop line, target pill (profit colour) the target
 * line, middle pill (profit colour) the entry line: open P&L +
 * qty + R:R. P&L sign (§4.4): TP always +, SL always −, either
 * side. The zone the last price is in goes more solid (alpha 0.18
 * → 0.38); colours unchanged. Control points are custom
 * figures (Step 2): a visible dot plus a transparent r=13 hit
 * circle, always visible on coarse pointers, hover/selected-only
 * on desktop — the library's default points are off for these
 * overlays (needDefaultPointFigure false) because the defaults are
 * only drawn when hovered/selected, which a phone's single-gesture
 * point grab can never satisfy.
 */
export function registerPositionOverlays(): void {
  if (positionRegistered) return;
  positionRegistered = true;
  registerTextNoHitFigure();

  const makeFigures: OverlayCreateFiguresCallback<unknown> = ({
    chart,
    coordinates,
    bounding,
    overlay,
  }) => {
      // ---- Position v2: pure renderer (no point write-backs).
      // The controller owns every point mutation (computePoints);
      // this callback only draws from the stored points.
      //
      // 3 stored points: [0] entry (tStart), [1] target (tEnd),
      // [2] stop (tEnd). 4 control points are rendered:
      //   key 0 — entry line left end  (tStart, entry)
      //   key 1 — target line midpoint ((tStart+tEnd)/2, target)
      //   key 2 — stop line midpoint   ((tStart+tEnd)/2, stop)
      //   key 3 — entry line right end (tEnd, entry) — derived, not stored
      // The library's default points are off for these overlays
      // (needDefaultPointFigure false): the defaults are only drawn
      // when hovered/selected. Visibility: drawn / hovered /
      // selected only, desktop and mobile alike (showCustomPoints).
      // The hit circle
      // is transparent but hit-testing is geometric only
      // (checkCoordinateOnCircle), so it still grabs; its key makes
      // the controller treat the press as a control-point (Resizing)
      // drag. The visible dot replicates the default point look
      // (white ring + coloured centre, r=5/6, active = hovered
      // point) and carries ignoreEvent so it can never steal a
      // press from its own hit circle. forceShow is for the fully
      // degenerate path only (entry == target == stop): there is no
      // box or line to hover/click, so without forced points there
      // is nothing hit-testable on desktop when unselected.
      const buildPointFigures = (
        renderPts: Array<{ x: number; y: number; key: number }>,
        forceShow = false,
      ): Array<Record<string, unknown>> => {
        const showPoints =
          forceShow ||
          showCustomPoints(chart, overlay, coordinates.length < 3);
        if (!showPoints) return [];
        const pts = positionPointStyles(chart, overlay);
        const hovered = hoveredPositionPointIndex(chart, overlay);
        const out: Array<Record<string, unknown>> = [];
        renderPts.forEach(({ x, y, key }) => {
          const active = hovered === key;
          const fill = active ? pts.activeColor : pts.color;
          const border = active ? pts.activeBorderColor : pts.borderColor;
          const rOuter = active ? 7 : 6;
          const rInner = active ? 6 : 5;
          out.push({
            type: 'circle',
            attrs: { x, y, r: rOuter },
            styles: { color: border },
            ignoreEvent: true,
          });
          out.push({
            type: 'circle',
            attrs: { x, y, r: rInner },
            styles: { color: fill },
            ignoreEvent: true,
          });
          out.push({
            key: `overlay_figure_point_${key}`,
            type: 'circle',
            attrs: { x, y, r: 13 },
            styles: { color: 'rgba(0,0,0,0)' },
          });
        });
        return out;
      };
      const fallbackPts = (): Array<{
        x: number;
        y: number;
        key: number;
      }> => coordinates.map((c, i) => ({ x: c.x, y: c.y, key: i }));
      if (coordinates.length < 2) {
        return buildPointFigures(fallbackPts()) as never;
      }
      const precision = chart.getSymbol?.()?.pricePrecision ?? 2;
      const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
      const settings = readPositionSettings(ext);
      const tickSize = resolveTickSize(
        chart.getSymbol?.()?.ticker ?? '',
        precision,
      );
      let entry: number;
      let target: number;
      let stop: number;
      let entryY: number;
      let tpY: number;
      let stopY: number;
      let x0: number;
      let x1: number;
      if (coordinates.length === 2) {
        // ---- Draw preview (Phase B §4.2 step 2): entry = the
        // committed first click, TP = the live preview point, SL =
        // entry ∓ (TP−entry)/2 (default 1:2R) — the same
        // positionDrawTargets the draw-end commit uses, so the
        // preview and the committed position can never disagree.
        // The stop pixel is derived from the price scale
        // (convertToPixel at the entry timestamp; only the y is used).
        const p0 = overlay.points[0];
        const p1 = overlay.points[1];
        if (p0?.value === undefined || p1?.value === undefined) {
          return buildPointFigures(fallbackPts()) as never;
        }
        const drawn = positionDrawTargets(
          p0.value,
          p1.value,
          visiblePriceRange(chart),
          tickSize,
        );
        entry = drawn.entry;
        target = drawn.target;
        stop = drawn.stop;
        entryY = coordinates[0].y;
        tpY = coordinates[1].y;
        x0 = coordinates[0].x;
        // A TP candidate left of the entry commits clamped to
        // tStart + 1 bar (right of the entry); never draw an
        // inverted preview box.
        x1 = Math.max(coordinates[1].x, x0 + 1);
        const stopPx = chart.convertToPixel({
          timestamp: p0.timestamp,
          value: stop,
        });
        const stopRaw = Array.isArray(stopPx) ? stopPx[0] : stopPx;
        stopY =
          typeof stopRaw?.y === 'number' ? stopRaw.y : entryY;
      } else {
        const p0 = overlay.points[0];
        const p1 = overlay.points[1];
        const p2 = overlay.points[2];
        if (
          p0?.value === undefined ||
          p1?.value === undefined ||
          p2?.value === undefined
        ) {
          return buildPointFigures(fallbackPts()) as never;
        }
        entry = p0.value;
        target = p1.value;
        stop = p2.value;
        // Stored-point pixels are exact: entry = coordinates[0],
        // target = coordinates[1], stop = coordinates[2].
        entryY = coordinates[0].y;
        tpY = coordinates[1].y;
        stopY = coordinates[2].y;
        x0 = coordinates[0].x;
        x1 = Math.max(coordinates[1].x, coordinates[2].x);
      }
      const isLong = target >= entry;
      // Last price (last candle close) for the open-P&L label and
      // the zone-hit opacity. getDataList's last bar is the forming
      // candle, so its close is the live last price; null when no
      // data is loaded.
      let lastClose: number | null = null;
      try {
        const list = chart.getDataList() ?? [];
        const lastBar = list[list.length - 1];
        if (typeof lastBar?.close === 'number') lastClose = lastBar.close;
      } catch {
        lastClose = null;
      }
      const position = calcPosition(
        settings,
        isLong,
        entry,
        stop,
        target,
        lastClose,
      );
      // Zone the last price is in (Ryan 2026-12-10: the zone the
      // price has eaten into goes more solid). Long: above entry =
      // profit zone, below = risk zone; short mirrors it. At the
      // entry line, or with no last price, neither zone is hit.
      const zoneHit: 'tp' | 'sl' | null =
        lastClose === null || lastClose === entry
          ? null
          : isLong
            ? lastClose > entry
              ? 'tp'
              : 'sl'
            : lastClose < entry
              ? 'tp'
              : 'sl';
      const risk = Math.abs(entry - stop);
      const midX = (x0 + x1) / 2;
      const w = Math.max(1, x1 - x0);
      // Fully degenerate (entry == target == stop): no box at all;
      // force the points on so the position stays grabbable.
      const fullyDegenerate = risk === 0 && Math.abs(target - entry) === 0;
      const renderPts = [
        { x: x0, y: entryY, key: 0 },
        { x: midX, y: tpY, key: 1 },
        { x: midX, y: stopY, key: 2 },
        { x: x1, y: entryY, key: 3 },
      ];
      if (fullyDegenerate) {
        return buildPointFigures(renderPts, true) as never;
      }
      const profitTop = Math.min(entryY, tpY);
      const profitH = Math.max(1, Math.abs(tpY - entryY));
      const riskTop = Math.min(entryY, stopY);
      const riskH = Math.max(1, Math.abs(stopY - entryY));
      const profitColor = settings.posProfitColor;
      const riskColor = settings.posRiskColor;
      const textSize = settings.posTextSize;
      const fmt = (v: number) => v.toFixed(precision);
      // RR label (entry line centre). risk == 0 only when the stop
      // sits on the entry (migration/dialog clamp prevents it);
      // show 0.00 there instead of dividing by zero.
      const rr = risk > 0 ? Math.abs(target - entry) / risk : 0;
      // % / ticks with P&L sign (§4.4): the P&L direction, not the
      // price-change direction — TP is always a profit (positive),
      // SL always a loss (negative), long or short. ticks use the
      // exchange tickSize when the symbol list is loaded, else
      // 10^-precision.
      const pnlOf = (price: number) =>
        isLong ? price - entry : entry - price;
      const pctOf = (price: number) => {
        if (entry === 0) return '—';
        const pct = (pnlOf(price) / entry) * 100;
        return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
      };
      const ticksNum = (price: number) => {
        const n = Math.round(pnlOf(price) / tickSize);
        return `${n >= 0 ? '+' : ''}${n.toLocaleString('en-US')}`;
      };
      const moneyOf = (amount: number) =>
        `${amount >= 0 ? '+' : ''}${amount.toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;
      // Zone fills (Ryan 2026-12-10): default alpha 0.18; the zone
      // the last price is in goes to 0.38 — clearly visible, still
      // translucent so candles show through. Colours unchanged.
      const zoneAlpha = 0.18;
      const hitAlpha = 0.38;
      const figures: Array<Record<string, unknown>> = [
        {
          type: 'rect',
          attrs: { x: x0, y: profitTop, width: w, height: profitH },
          styles: {
            style: 'stroke_fill',
            color: hexToRgba(
              profitColor,
              zoneHit === 'tp' ? hitAlpha : zoneAlpha,
            ),
            borderColor: profitColor,
            borderSize: 1,
            borderStyle: 'solid',
          },
        },
        {
          type: 'rect',
          attrs: { x: x0, y: riskTop, width: w, height: riskH },
          styles: {
            style: 'stroke_fill',
            color: hexToRgba(
              riskColor,
              zoneHit === 'sl' ? hitAlpha : zoneAlpha,
            ),
            borderColor: riskColor,
            borderSize: 1,
            borderStyle: 'solid',
          },
        },
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x: x0, y: entryY },
              { x: x1, y: entryY },
            ],
          },
          styles: {
            color: themedChartLineColor(),
            size: 1,
            style: 'solid',
          },
        },
      ];
      // Labels (Ryan 2026-12-10, TV-style pills): shown only while
      // the position is being drawn, hovered, or selected — idle
      // positions stay clean (zones + entry line only). Stop pill
      // (risk colour) straddles the stop line, target pill (profit
      // colour) the target line, middle pill (profit colour) the
      // entry line: open P&L + qty + R:R. Content reuses the
      // existing calculations (price, P&L %, ticks, signed money);
      // the middle pill's open P&L comes from calcPosition's
      // openPnl (last close), '—' when there is no last price.
      // The pill rects are hittable on purpose: they sit on the
      // zone edges and keep hover alive when the mouse moves onto
      // them, and the controller classifies presses geometrically
      // (control point 13px / line 6px), so a pill press still
      // drags its line / control point. Control-point hit circles
      // are appended last, so they win hit-testing over the pills.
      if (showCustomPoints(chart, overlay, coordinates.length < 3)) {
        const pill = (
          lines: string[],
          cx: number,
          cy: number,
          bg: string,
        ): void => {
          const lh = Math.round(textSize * 1.4);
          const padX = 10;
          const padY = 5;
          const boxW =
            Math.max(
              ...lines.map((t) => textNoHitWidth(t, textSize, 'bold')),
            ) +
            padX * 2;
          const boxH = lines.length * lh + padY * 2;
          const x = Math.min(
            Math.max(cx, boxW / 2),
            Math.max(boxW / 2, bounding.width - boxW / 2),
          );
          const y = Math.min(
            Math.max(cy, boxH / 2),
            Math.max(boxH / 2, bounding.height - boxH / 2),
          );
          figures.push({
            type: 'rect',
            attrs: {
              x: x - boxW / 2,
              y: y - boxH / 2,
              width: boxW,
              height: boxH,
            },
            styles: { style: 'fill', color: bg, borderRadius: 5 },
          });
          lines.forEach((line, i) => {
            figures.push({
              type: 'textNoHit',
              attrs: {
                x,
                y: y - boxH / 2 + padY + i * lh,
                text: line,
                align: 'center',
                baseline: 'top',
              },
              styles: { color: '#ffffff', size: textSize, weight: 'bold' },
            });
          });
        };
        pill(
          [
            `停損：${fmt(stop)} (${pctOf(stop)}) ${ticksNum(stop)}, 金額：${moneyOf(position.pnlSl)}`,
          ],
          midX,
          stopY,
          riskColor,
        );
        pill(
          [
            `未平倉盈虧：${position.openPnl === null ? '—' : moneyOf(position.openPnl)}，數量：${position.qty.toFixed(settings.posQtyPrecision)}`,
            `風險／報酬比：${rr.toFixed(2)}`,
          ],
          midX,
          entryY,
          profitColor,
        );
        pill(
          [
            `目標：${fmt(target)} (${pctOf(target)}) ${ticksNum(target)}, 金額：${moneyOf(position.pnlTp)}`,
          ],
          midX,
          tpY,
          profitColor,
        );
      }
      // ---- Drag guide lines (Phase B §4.3, TV feedback, same shape
      // as the rectangle guides). While a control point is being
      // dragged, dashed guides run from the dragged control to the
      // axes at the draft geometry: a horizontal line at the dragged
      // price to the price axis, a vertical line at the dragged time
      // to the time axis; entryStart / entryEnd move both axes, so
      // they get both. A body drag has no guides. ignoreEvent so the
      // guides never steal a press meant for empty space. The
      // geometry comes from the live coordinates (the controller
      // overrides the draft points every frame), so the guides track
      // the drag with no extra state.
      if (
        positionDraggingId === overlay.id &&
        positionDraggingControl !== null &&
        positionDraggingControl !== 'body'
      ) {
        const ctrl = positionDraggingControl;
        const entryColor = themedChartLineColor();
        const hGuide = (y: number, color: string): void => {
          if (x1 < bounding.width) {
            figures.push({
              type: 'line',
              attrs: {
                coordinates: [
                  { x: x1, y },
                  { x: bounding.width, y },
                ],
              },
              styles: { color, size: 1, style: 'dashed' },
              ignoreEvent: true,
            });
          }
        };
        const vGuide = (x: number, y: number, color: string): void => {
          if (y < bounding.height) {
            figures.push({
              type: 'line',
              attrs: {
                coordinates: [
                  { x, y },
                  { x, y: bounding.height },
                ],
              },
              styles: { color, size: 1, style: 'dashed' },
              ignoreEvent: true,
            });
          }
        };
        if (ctrl === 'target') hGuide(tpY, profitColor);
        else if (ctrl === 'stop') hGuide(stopY, riskColor);
        else if (ctrl === 'entry') hGuide(entryY, entryColor);
        else if (ctrl === 'entryStart') {
          hGuide(entryY, entryColor);
          vGuide(x0, entryY, entryColor);
        } else if (ctrl === 'entryEnd') {
          hGuide(entryY, entryColor);
          vGuide(x1, entryY, entryColor);
        }
      }
      return [...figures, ...buildPointFigures(renderPts)] as never;
  };

  registerOverlay({
    name: 'longPosition',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: makeFigures,
  });
  registerOverlay({
    name: 'shortPosition',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: makeFigures,
  });
}

/** Default Fibonacci retracement levels (0–1). */
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

/** One colour per level, in FIB_LEVELS order. */
export const FIB_LEVEL_COLORS = [
  '#787b86',
  '#26a69a',
  '#2962ff',
  '#ff9800',
  '#ab47bc',
  '#ef5350',
  '#787b86',
];

type OverlayTextLike = {
  content: string;
  color?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  alignV?: string;
  alignH?: string;
};

/**
 * Canvas font weight slot for a text style. klinecharts builds the font
 * as `${weight} ${size}px ${family}` with no italic slot, so italic is
 * expressed through the weight string itself ('italic' / 'italic bold'
 * are valid CSS font shorthands).
 */
function textWeightOf(t: OverlayTextLike): string {
  if (t.bold && t.italic) return 'italic bold';
  if (t.bold) return 'bold';
  if (t.italic) return 'italic';
  return 'normal';
}

/**
 * Text figures for one (possibly multi-line) label, anchored at (x, y).
 * alignH/alignV place the whole block relative to the anchor: top puts
 * the block's top at y, middle centers it on y, bottom puts its bottom
 * at y. Lines stack downward at 1.4x the font size.
 * `hittable` uses the built-in "text" figure (clickable); otherwise
 * the "textNoHit" figure (purely visual). Standalone text annotations
 * need a hittable label — it is their only figure — while companion
 * labels must stay non-hittable so clicks reach the main line, and
 * rectangle labels likewise (the rect border is the hit target).
 */
function textFigures(
  content: string,
  x: number,
  y: number,
  t: OverlayTextLike,
  hittable = false,
): Array<Record<string, unknown>> {
  const lines = content.split('\n');
  const size = typeof t.size === 'number' && t.size > 0 ? t.size : 12;
  const lh = Math.round(size * 1.4);
  const blockH = lines.length * lh;
  const topY =
    t.alignV === 'top'
      ? y
      : t.alignV === 'bottom'
        ? y - blockH
        : y - blockH / 2;
  const align =
    t.alignH === 'left' || t.alignH === 'right' ? t.alignH : 'center';
  const styles = {
    color:
      typeof t.color === 'string' ? t.color : themedChartLineColor(),
    size,
    weight: textWeightOf(t),
  };
  return lines.map((line, i) => ({
    type: hittable ? 'text' : 'textNoHit',
    attrs: { x, y: topY + i * lh, text: line, align, baseline: 'top' },
    styles,
  }));
}

/**
 * "textNoHit": the built-in "text" figure, but never hit-testable.
 *
 * Why: v10.1.1's figure event system ignores `isCheckEvent: false`
 * (it only gates on `figure.ignoreEvent`, and even that does not stop
 * setClickOverlayInfo from selecting the overlay). A text annotation's
 * label sits on its main line's midpoint, so a hittable label steals
 * the main line's clicks: a single click deselects the main line and a
 * double-click never reaches the main line's onDoubleClick (verified
 * with a headless probe: click at the midpoint hid the floating bar,
 * click at 1/4 along the line kept it). checkEventOn: () => false
 * makes the label purely visual — clicks pass through to the drawing
 * underneath. draw is a faithful copy of the built-in text draw
 * (drawText / getTextRect / createFont / calcTextWidth in the
 * installed bundle); only the hit test differs.
 */
let textNoHitRegistered = false;

function textNoHitFont(
  size: number,
  weight: string | number,
  family?: string,
): string {
  return `${weight ?? 'normal'} ${size ?? 12}px ${family ?? 'Helvetica Neue'}`;
}

let textNoHitMeasureCtx: CanvasRenderingContext2D | null = null;

function textNoHitWidth(
  text: string,
  size: number,
  weight: string | number,
  family?: string,
): number {
  if (textNoHitMeasureCtx === null) {
    const canvas = document.createElement('canvas');
    textNoHitMeasureCtx = canvas.getContext('2d');
  }
  if (textNoHitMeasureCtx === null) return text.length * size * 0.6;
  textNoHitMeasureCtx.font = textNoHitFont(size, weight, family);
  return Math.round(textNoHitMeasureCtx.measureText(text).width);
}

function textNoHitRect(
  attrs: TextAttrs,
  styles: Partial<TextStyle>,
): { x: number; y: number; width: number; height: number } {
  const size = styles.size ?? 12;
  const weight = styles.weight ?? 'normal';
  const paddingLeft = styles.paddingLeft ?? 0;
  const paddingTop = styles.paddingTop ?? 0;
  const paddingRight = styles.paddingRight ?? 0;
  const paddingBottom = styles.paddingBottom ?? 0;
  const width =
    attrs.width ??
    paddingLeft +
      textNoHitWidth(attrs.text, size, weight, styles.family) +
      paddingRight;
  const height = attrs.height ?? paddingTop + size + paddingBottom;
  let startX = attrs.x;
  if (attrs.align === 'right' || attrs.align === 'end') {
    startX = attrs.x - width;
  } else if (attrs.align !== 'left' && attrs.align !== 'start') {
    startX = attrs.x - width / 2;
  }
  let startY = attrs.y;
  if (
    attrs.baseline === 'bottom' ||
    attrs.baseline === 'ideographic' ||
    attrs.baseline === 'alphabetic'
  ) {
    startY = attrs.y - height;
  } else if (attrs.baseline !== 'top' && attrs.baseline !== 'hanging') {
    startY = attrs.y - height / 2;
  }
  return { x: startX, y: startY, width, height };
}

export function registerTextNoHitFigure(): void {
  if (textNoHitRegistered) return;
  textNoHitRegistered = true;
  registerFigure<TextAttrs | TextAttrs[], Partial<TextStyle>>({
    name: 'textNoHit',
    checkEventOn: () => false,
    draw: (ctx, attrs, styles) => {
      const texts = Array.isArray(attrs) ? attrs : [attrs];
      const size = styles.size ?? 12;
      const weight = styles.weight ?? 'normal';
      const color = styles.color ?? 'currentColor';
      const paddingLeft = styles.paddingLeft ?? 0;
      const paddingTop = styles.paddingTop ?? 0;
      const paddingRight = styles.paddingRight ?? 0;
      const rects = texts.map((t) => textNoHitRect(t, styles));
      if (styles.backgroundColor !== undefined) {
        ctx.fillStyle = styles.backgroundColor;
        rects.forEach((r) => ctx.fillRect(r.x, r.y, r.width, r.height));
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = textNoHitFont(size, weight, styles.family);
      ctx.fillStyle = color;
      texts.forEach((text, i) => {
        const rect = rects[i];
        ctx.fillText(
          text.text,
          rect.x + paddingLeft,
          rect.y + paddingTop,
          rect.width - paddingLeft - paddingRight,
        );
      });
    },
  });
}

let textAnnotationRegistered = false;

/**
 * Register the custom "textAnnotation" overlay once per page load.
 * One point (the anchor) + a text label from extendData.text
 * ({content, color, size, bold, italic, alignV, alignH}). The label is
 * passive: no control points, no axis figures, and its text figure
 * ignores pointer events, so it can never be grabbed or selected.
 * The built-in simpleAnnotation cannot do this — it hardcodes a 50px
 * arrow + centered text above the point with no size/bold/italic/
 * alignment control — so the dialog's text rendering uses this custom
 * overlay instead, with the same lifecycle (same groupId as its main
 * line, rebuilt from the main line's text, never persisted on its own).
 */
export function registerTextAnnotationOverlay(): void {
  if (textAnnotationRegistered) return;
  textAnnotationRegistered = true;
  registerTextNoHitFigure();

  registerOverlay({
    name: 'textAnnotation',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 2,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 1) return [];
      const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
      const text = ext.text as OverlayTextLike | undefined;
      if (!text || typeof text.content !== 'string' || text.content.length === 0)
        return [];
      const anchor = coordinates[0];
      // Standalone annotations (groupId === own id) render a hittable
      // label: it is their only figure, so clicking the text is how
      // the annotation gets selected. Companions (groupId = main
      // line's id) keep the non-hittable label so clicks reach the
      // main line underneath.
      const hittable = overlay.groupId === overlay.id;
      return textFigures(text.content, anchor.x, anchor.y, text, hittable) as never;
    },
  });
}

let simpleTagRegistered = false;

/**
 * Register the custom "simpleTag" overlay once per page load. This
 * REPLACES the klinecharts built-in of the same name (registerOverlay
 * is a plain map assignment, so a later registration wins).
 *
 * Two built-in defects, both verified against the installed bundle:
 * 1. Its createYAxisFigures reads `overlay.extendData` as the tag
 *    text — a raw string or a function returning one. This app always
 *    persists extendData as an OBJECT (visibleIntervals, text, ...),
 *    so the built-in tag would render "[object Object]". The custom
 *    version reads an optional `extendData.tagText` string and falls
 *    back to the point's price.
 * 2. It sets no needDefaultPointFigure, and the OverlayImp default is
 *    false, so the built-in tag has no control point: it can never be
 *    selected, dragged, edited or deleted. The custom version turns
 *    the point figure on and leaves the line hittable (the built-in
 *    line is ignoreEvent, so the tag could never be hovered at all).
 *    Default point figures only render once an overlay is already
 *    hovered/selected, so a hittable line figure is what makes the
 *    tag reachable in the first place.
 */
export function registerSimpleTagOverlay(): void {
  if (simpleTagRegistered) return;
  simpleTagRegistered = true;

  registerOverlay({
    name: 'simpleTag',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    styles: {
      line: { style: 'dashed' },
    },
    createPointFigures: ({ bounding, coordinates }) => {
      if (coordinates.length < 1) return [];
      // The line stays hittable (no ignoreEvent): hovering it is how
      // the tag gets selected — its only other figure is the Y-axis
      // tag, and the default point figure only renders once the
      // overlay is already hovered/selected.
      return [
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x: 0, y: coordinates[0].y },
              { x: bounding.width, y: coordinates[0].y },
            ],
          },
        },
      ] as never;
    },
    createYAxisFigures: ({ chart, overlay, coordinates, bounding, yAxis }) => {
      const isFromZero = yAxis?.isFromZero() ?? false;
      const textAlign = isFromZero ? 'left' : 'right';
      const x = isFromZero ? 0 : bounding.width;
      const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
      const tagText =
        typeof ext.tagText === 'string' && ext.tagText.length > 0
          ? ext.tagText
          : null;
      const precision = chart.getSymbol()?.pricePrecision ?? 2;
      const value = overlay.points[0]?.value;
      const text =
        tagText ??
        (typeof value === 'number' ? value.toFixed(precision) : '');
      return {
        type: 'text',
        attrs: {
          x,
          y: coordinates[0].y,
          text,
          align: textAlign,
          baseline: 'middle',
        },
      } as never;
    },
  });
}

/** Data the `replayCursor` template reads from `extendData`. */
export interface ReplayCursorExtendData {
  /** Blue pill label on the time axis, e.g. `重播：週五 2026-12-04 20:05`
   *  (the replay START bar — fixed for the session). */
  labelText: string;
  /** Price the scissors sits at: the crosshair's price while it is
   *  over the main pane, else the last replay bar's close. A price,
   *  not a pixel — converted at draw time so it stays right on
   *  pan / zoom / axis rescale. */
  scissorsValue: number | null;
}

let replayCursorRegistered = false;

/** Measure a label's pixel width with the exact font its figure uses
 *  (klinecharts `createFont`: `normal 12px Helvetica Neue`). Cached
 *  per text — the replay label is one fixed string per session. */
let replayLabelMeasureCtx: CanvasRenderingContext2D | null = null;
const replayLabelWidthCache = new Map<string, number>();
function measureReplayLabelWidth(text: string): number {
  const cached = replayLabelWidthCache.get(text);
  if (cached !== undefined) return cached;
  if (replayLabelMeasureCtx === null) {
    replayLabelMeasureCtx = document
      .createElement('canvas')
      .getContext('2d');
  }
  let w = text.length * 12;
  if (replayLabelMeasureCtx !== null) {
    replayLabelMeasureCtx.font = 'normal 12px Helvetica Neue';
    w = replayLabelMeasureCtx.measureText(text).width;
  }
  replayLabelWidthCache.set(text, w);
  return w;
}

/**
 * Register the custom "replayCursor" overlay once per page load.
 * TV-style replay marker (2026-12-05, Ryan): a fixed blue vertical
 * line at the replay START bar + a blue `重播：週五 2026-12-04 20:05`
 * pill on the time axis + a scissors glyph that follows the
 * crosshair (else the last replay bar's close). The engine owns the
 * single instance (created after the init load, removed on exit);
 * this template only draws it.
 *
 * Why custom, not the built-in `verticalStraightLine`: the built-in
 * has no way to draw a persistent time-axis label or a scissors
 * marker. Its default x-axis figure only renders while the overlay
 * is clicked/selected (bundle: `OverlayXAxisView.getDefaultFigures`
 * gates on `overlay.id === clickOverlayInfo.overlay?.id`), and it
 * shows the raw time, not the TV `重播：…` pill — which is why the
 * live check saw no time tag on the old line. A custom template owns
 * all three pieces. `needDefault*Figure` are all false (no control
 * dot, no default axis tags); the line is `lock: true` on create, so
 * (per the Overlay type) it will not respond to events at all.
 */
export function registerReplayCursorOverlay(): void {
  if (replayCursorRegistered) return;
  replayCursorRegistered = true;
  registerTextNoHitFigure();

  registerOverlay({
    name: 'replayCursor',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 1,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, overlay, yAxis }) => {
      if (coordinates.length < 1) return [];
      const x = coordinates[0].x;
      // The start bar panned off-screen: no line, no scissors — a
      // scissors with no line would look broken.
      if (!Number.isFinite(x) || x < 0 || x > bounding.width) return [];
      const ext = (overlay.extendData ?? {}) as ReplayCursorExtendData;
      const figures: Array<Record<string, unknown>> = [
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x, y: 0 },
              { x, y: bounding.height },
            ],
          },
          ignoreEvent: true,
        },
      ];
      const sv = ext.scissorsValue;
      if (typeof sv === 'number' && Number.isFinite(sv) && yAxis !== null) {
        const y = yAxis.convertToPixel(sv);
        if (Number.isFinite(y) && y >= 0 && y <= bounding.height) {
          figures.push({
            type: 'textNoHit',
            attrs: {
              x,
              y,
              text: '✂',
              align: 'center',
              baseline: 'middle',
            },
            styles: {
              color: '#ffffff',
              size: 16,
              family: 'Helvetica Neue',
              weight: 'normal',
              backgroundColor: 'transparent',
            },
          });
        }
      }
      return figures as never;
    },
    createXAxisFigures: ({ coordinates, bounding, overlay }) => {
      if (coordinates.length < 1) return [];
      const x = coordinates[0].x;
      if (!Number.isFinite(x) || x < 0 || x > bounding.width) return [];
      const ext = (overlay.extendData ?? {}) as ReplayCursorExtendData;
      const labelText = ext.labelText;
      if (typeof labelText !== 'string' || labelText.length === 0)
        return [];
      // Centre the pill on the line, clamped so it never runs off the
      // axis edge (the label is ~170px wide on a 390px phone).
      const half = (measureReplayLabelWidth(labelText) + 6 + 6) / 2;
      const cx =
        bounding.width <= half * 2
          ? bounding.width / 2
          : Math.min(Math.max(x, half), bounding.width - half);
      return {
        type: 'text',
        attrs: {
          x: cx,
          y: bounding.height / 2,
          text: labelText,
          align: 'center',
          baseline: 'middle',
        },
        styles: {
          color: '#ffffff',
          size: 12,
          family: 'Helvetica Neue',
          weight: 'normal',
          backgroundColor: '#2962ff',
          borderRadius: 3,
          paddingLeft: 6,
          paddingRight: 6,
          paddingTop: 2,
          paddingBottom: 2,
        },
        ignoreEvent: true,
      } as never;
    },
  });
}

// ---- replay pick line (TV-style picking, 2026-12-05) ---------------

export interface ReplayPickLineExtendData {
  /** Price the handle sits at: the price at ~16px from the top of the
   *  candle pane, so the handle is at the top of the chart (like TV).
   *  A price, not a pixel — converted at draw time. */
  handleValue: number | null;
}

let replayPickLineRegistered = false;

/**
 * Register the custom "replayPickLine" overlay once per page load.
 * TV-style picking cursor (2026-12-05, Ryan): a blue vertical line at
 * the candidate start bar + a blue circle handle with a white scissors
 * glyph at the top, over the FULL chart (no truncation while picking).
 * The engine owns the single instance (created when picking starts,
 * moved on drag/tap, removed on confirm/cancel); this template only
 * draws it. No pill label — there is no confirmed time yet.
 *
 * Mirrors registerReplayCursorOverlay (same line, same lock, same
 * right-click guard); the handle is the new piece. The line spans the
 * main (candle) pane only, like the replayCursor line.
 */
export function registerReplayPickLineOverlay(): void {
  if (replayPickLineRegistered) return;
  replayPickLineRegistered = true;
  registerTextNoHitFigure();

  registerOverlay({
    name: 'replayPickLine',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 1,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding }) => {
      if (coordinates.length < 1) return [];
      const x = coordinates[0].x;
      // The pick bar panned off-screen: no line, no handle.
      if (!Number.isFinite(x) || x < 0 || x > bounding.width) return [];
      // The handle sits at a FIXED row, y=150, in the upper part of
      // the pane but BELOW the DOM overlays that cover the pane top:
      // on mobile the chart canvas starts at y=0 and the top bar
      // (y≈0-50) + legend (y≈50-130) sit on top of it, so a handle
      // at y=16 is hidden behind the (frosted) top bar — probe
      // 2026-12-05 showed only a faint sliver of it. y=150 clears
      // the legend on mobile and on desktop (legend ≈0-80 within
      // the pane), and stays in the upper quarter of the pane.
      // It must NOT use the point's pixel y (coordinates[0].y):
      // the point's value is the price at y=16 when the line is
      // first shown, but the price range moves (live bars, the user
      // dragging to another bar) and that price can leave the
      // visible range — the handle then lands off-screen (probe
      // 2026-12-05: it vanished after BTC fell ~7,000 during
      // picking, the line still drew).
      const cy = 150;
      return [
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x, y: 0 },
              { x, y: bounding.height },
            ],
          },
          ignoreEvent: true,
        },
        // Scissors handle (2026-12-05 replay-bar-image-style): r=8
        // (16px — shrunk from r=18 at Ryan's request: "這個球球
        // 還是一樣大ㄟ所小至少一半"). The grab zone in Chart.tsx
        // (nearPickLine) is measured from the LINE's x (touch
        // 30px / mouse 20px), not from this circle, so shrinking
        // the visual ball did not shrink the grab area.
        {
          type: 'circle',
          attrs: { x, y: cy, r: 8 },
          styles: { color: '#2962ff' },
          ignoreEvent: true,
        },
        {
          type: 'textNoHit',
          attrs: {
            x,
            y: cy,
            text: '✂',
            align: 'center',
            baseline: 'middle',
          },
          styles: {
            color: '#ffffff',
            size: 9,
            family: 'Helvetica Neue',
            weight: 'normal',
            backgroundColor: 'transparent',
          },
        },
      ] as never;
    },
  });
}

// ---- line tools batch (Stage F) -----------------------------------------

type LineToolKind = 'segment' | 'straightLine' | 'rayLine' | 'arrow';

/** Pixel Y of the line through p0-p1 at x (slope-intercept
 *  extrapolation — the built-in getLinearYFromCoordinates). */
function lineYAt(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  x: number,
): number {
  if (p1.x === p0.x) return p0.y;
  const k = (p1.y - p0.y) / (p1.x - p0.x);
  return p0.y + k * (x - p0.x);
}

/** The ray from p0 through p1, ending at the pane edge — the
 *  built-in getRayLine, verbatim in behaviour. */
function rayLineEnd(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  bounding: Bounding,
): { x: number; y: number } {
  if (p0.x === p1.x && p0.y !== p1.y) {
    return { x: p0.x, y: p0.y < p1.y ? bounding.height : 0 };
  }
  if (p0.x > p1.x) return { x: 0, y: lineYAt(p0, p1, 0) };
  return { x: bounding.width, y: lineYAt(p0, p1, bounding.width) };
}

/** Visible ends of a line tool's drawn segment: the two points for
 *  segment / arrow, the ray end for rayLine, the pane edges for a
 *  straight line (full height when vertical). */
function lineToolVisibleEnds(
  kind: LineToolKind,
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  bounding: Bounding,
): [{ x: number; y: number }, { x: number; y: number }] {
  if (kind === 'straightLine') {
    if (p0.x === p1.x) {
      return [
        { x: p0.x, y: 0 },
        { x: p0.x, y: bounding.height },
      ];
    }
    return [
      { x: 0, y: lineYAt(p0, p1, 0) },
      { x: bounding.width, y: lineYAt(p0, p1, bounding.width) },
    ];
  }
  if (kind === 'rayLine') return [p0, rayLineEnd(p0, p1, bounding)];
  return [p0, p1];
}

/** One extendData end-marker option, or the tool default. */
function lineMarkerOf(
  overlay: { extendData?: unknown },
  key: 'markerStart' | 'markerEnd',
  fallback: LineEndMarker,
): LineEndMarker {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  const v = ext[key];
  return v === 'arrow' || v === 'none' ? v : fallback;
}

/** Filled triangular head at `tip`, pointing along unit vector
 *  (ux, uy). Same geometry as the arrow tool (headLen 14,
 *  headHalf 5.5). */
function arrowHeadFigure(
  tip: { x: number; y: number },
  ux: number,
  uy: number,
  color: string,
): Record<string, unknown> {
  const nx = -uy;
  const ny = ux;
  const headLen = 14;
  const headHalf = 5.5;
  const bx = tip.x - ux * headLen;
  const by = tip.y - uy * headLen;
  return {
    type: 'polygon',
    attrs: {
      coordinates: [
        { x: tip.x, y: tip.y },
        { x: bx + nx * headHalf, y: by + ny * headHalf },
        { x: bx - nx * headHalf, y: by - ny * headHalf },
      ],
    },
    styles: { style: 'fill', color },
  };
}

/** `YYYY-MM-DD HH:mm` in local time (stats label date range). */
function formatLineDate(timestamp: number): string {
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Whether a stats label in `mode` is shown for this overlay right
 *  now. 'hover' = hovered or selected (the library's own rule for
 *  showing default point figures). Guarded like
 *  resetChartClickOverlay in the controller: getChartStore is not
 *  in the public types, so a missing internal silently means "not
 *  shown" instead of throwing. */
function lineStatsVisible(
  chart: Chart,
  overlay: Overlay,
  mode: StatsLabelMode,
): boolean {
  if (mode === 'always') return true;
  if (mode !== 'hover') return false;
  try {
    const store = (
      chart as unknown as {
        getChartStore?: () => {
          getHoverOverlayInfo?: () => { overlay?: { id?: string } | null };
          getClickOverlayInfo?: () => { overlay?: { id?: string } | null };
        };
      }
    ).getChartStore?.();
    const hoverId = store?.getHoverOverlayInfo?.()?.overlay?.id;
    const clickId = store?.getClickOverlayInfo?.()?.overlay?.id;
    return hoverId === overlay.id || clickId === overlay.id;
  } catch {
    return false;
  }
}

/**
 * The overlay the controller currently has selected (React selection),
 * mirrored here so the figure callbacks can see it. The library's
 * own hover/click info (lineStatsVisible) does not cover every
 * selected state: after a drag-draw (rectangle) the draw-end
 * selection exists in React but the library never set click info
 * for it, so without this mirror the points would stay hidden even
 * though the overlay is selected (floating bar open). The controller
 * writes this from its single setSelected choke point, so it cannot
 * go stale; the figure callbacks only read it.
 */
let selectedOverlayIdForPoints: string | null = null;

/** Mirror the controller's current selection for the point figures. */
export function setSelectedOverlayForPoints(id: string | null): void {
  selectedOverlayIdForPoints = id;
}

/**
 * Whether an overlay's custom control points should be drawn right
 * now. One rule for desktop and mobile (2026-12-09, Ryan: the
 * always-on mobile points are in the way — hide them once
 * deselected): show them while the overlay is being drawn,
 * hovered, or selected. The old rule also forced them on for every
 * coarse pointer, so on a phone they never disappeared after
 * deselect. `lineStatsVisible(..., 'hover')` is true for both hover
 * and selection (it checks the hover and click overlay info); the
 * selected-id mirror covers selection states the library does not
 * know about (drag-draw end).
 */
/**
 * Whether an overlay's custom control points are drawn. While a
 * draw is in progress they always show (the `drawing` proxy and
 * the in-progress check): touch has no hover, so without the
 * in-progress check the first point vanishes the moment the
 * preview point is set (coordinates.length reaches 2) and the
 * user aims the second point blind. Desktop already showed them
 * during draws via the hover branch; this only closes the touch
 * gap. klinecharts OVERLAY_DRAW_STEP_FINISHED is -1; a fresh
 * armed draw starts at step 1, and override() marks any overlay
 * created with points as finished, so currentStep !== -1 is
 * exactly "a draw is in progress".
 */
function showCustomPoints(
  chart: Chart,
  overlay: Overlay,
  drawing: boolean,
): boolean {
  return (
    drawing ||
    overlay.currentStep !== -1 ||
    selectedOverlayIdForPoints === overlay.id ||
    lineStatsVisible(chart, overlay, 'hover')
  );
}

/** Merged point colours for the position custom points: the global
 *  overlay.point styles (DARK_STYLES + any setStyles) overlaid with
 *  the overlay's own styles.point, exactly the merge the library
 *  does for its default points. Fallbacks are the DARK_STYLES
 *  values. */
function positionPointStyles(
  chart: Chart,
  overlay: Overlay,
): {
  color: string;
  borderColor: string;
  activeColor: string;
  activeBorderColor: string;
} {
  const fallback = {
    color: '#2962ff',
    borderColor: '#ffffff',
    activeColor: '#2962ff',
    activeBorderColor: '#ffffff',
  };
  try {
    const global = (
      chart as unknown as {
        getStyles?: () => { overlay?: { point?: Record<string, unknown> } };
      }
    ).getStyles?.()?.overlay?.point;
    const local = (
      overlay as unknown as { styles?: { point?: Record<string, unknown> } }
    ).styles?.point;
    const pick = (k: string, fb: string): string => {
      const v = local?.[k] ?? global?.[k];
      return typeof v === 'string' ? v : fb;
    };
    return {
      color: pick('color', fallback.color),
      borderColor: pick('borderColor', fallback.borderColor),
      activeColor: pick('activeColor', fallback.activeColor),
      activeBorderColor: pick(
        'activeBorderColor',
        fallback.activeBorderColor,
      ),
    };
  } catch {
    return fallback;
  }
}

/** Index of the position point the mouse is hovering, if any —
 *  parsed from the hover figure's key (the library's hover info
 *  carries the figure, and the key is the only stable point index:
 *  figureIndex is the index in the figures array, not the point).
 *  Same guarded getChartStore pattern as lineStatsVisible. */
function hoveredPositionPointIndex(
  chart: Chart,
  overlay: Overlay,
): number | null {
  try {
    const store = (
      chart as unknown as {
        getChartStore?: () => {
          getHoverOverlayInfo?: () => {
            overlay?: { id?: string } | null;
            figure?: { key?: string } | null;
          };
        };
      }
    ).getChartStore?.();
    const info = store?.getHoverOverlayInfo?.();
    if (info?.overlay?.id !== overlay.id) return null;
    const key = info?.figure?.key;
    if (
      typeof key === 'string' &&
      key.startsWith('overlay_figure_point_')
    ) {
      const n = Number(key.slice('overlay_figure_point_'.length));
      return Number.isInteger(n) ? n : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Screen angle of a→b in degrees: up positive, normalised to ±90°
 *  (Stage F stats definition; shared with the Stage G trendAngle
 *  label). */
function lineAngleDeg(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  let angle = (Math.atan2(-(b.y - a.y), b.x - a.x) * 180) / Math.PI;
  if (angle > 90) angle -= 180;
  if (angle < -90) angle += 180;
  return angle;
}

/** Stats text for a line tool (price range, % change, bar count,
 *  date range, pixel distance, screen angle). Bar count is exact:
 *  candles in the data list between the two timestamps, inclusive.
 *  Returns null when the points carry no data values. */
function lineStatsLines(
  chart: Chart,
  overlay: Overlay,
  a: { x: number; y: number },
  b: { x: number; y: number },
): string[] | null {
  const p0 = overlay.points[0];
  const p1 = overlay.points[1];
  if (
    p0?.value === undefined ||
    p1?.value === undefined ||
    p0?.timestamp === undefined ||
    p1?.timestamp === undefined
  ) {
    return null;
  }
  const precision = chart.getSymbol()?.pricePrecision ?? 2;
  const fmt = (v: number) =>
    v.toLocaleString('en-US', {
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    });
  const diff = p1.value - p0.value;
  const pct = p0.value !== 0 ? (diff / p0.value) * 100 : 0;
  const sign = diff >= 0 ? '+' : '';
  let bars: number | null = null;
  try {
    const data = chart.getDataList() ?? [];
    const lo = Math.min(p0.timestamp, p1.timestamp);
    const hi = Math.max(p0.timestamp, p1.timestamp);
    let n = 0;
    for (const d of data) {
      if (d.timestamp >= lo && d.timestamp <= hi) n++;
    }
    bars = n > 0 ? n : null;
  } catch {
    bars = null;
  }
  const distPx = Math.round(Math.hypot(b.x - a.x, b.y - a.y));
  const angle = lineAngleDeg(a, b);
  const rangeLine =
    bars !== null
      ? `${bars}根K棒 · ${formatLineDate(p0.timestamp)} → ${formatLineDate(p1.timestamp)}`
      : `${formatLineDate(p0.timestamp)} → ${formatLineDate(p1.timestamp)}`;
  return [
    `${sign}${fmt(diff)} (${sign}${pct.toFixed(2)}%)`,
    rangeLine,
    `距離 ${distPx}px · 角度 ${angle.toFixed(1)}°`,
  ];
}

/** Size of a measure-style dark stats box for `textLines`
 *  (12px text, 14px line height, 8px / 6px padding). */
function darkStatsBoxSize(textLines: string[]): {
  boxW: number;
  boxH: number;
} {
  const fontSize = 12;
  const lineH = 14;
  const padX = 8;
  const padY = 6;
  return {
    boxW:
      Math.max(
        ...textLines.map((t) => textNoHitWidth(t, fontSize, 'normal')),
      ) +
      padX * 2,
    boxH: textLines.length * lineH + padY * 2,
  };
}

/**
 * Measure-style dark stats box (two figures: filled rect + text
 * lines, never hit-testable). The caller picks the box origin; the
 * width follows the longest line.
 */
function darkStatsBoxFigures(
  textLines: string[],
  boxX: number,
  boxY: number,
  textColor = '#d1d4dc',
): Array<Record<string, unknown>> {
  const lineH = 14;
  const padX = 8;
  const padY = 6;
  const { boxW, boxH } = darkStatsBoxSize(textLines);
  return [
    {
      type: 'rect',
      isCheckEvent: false,
      attrs: { x: boxX, y: boxY, width: boxW, height: boxH },
      styles: { style: 'fill', color: 'rgba(30, 34, 45, 0.85)', borderRadius: 4 },
    },
    {
      type: 'text',
      isCheckEvent: false,
      attrs: textLines.map((text, i) => ({
        x: boxX + padX,
        y: boxY + padY + i * lineH,
        text,
        baseline: 'top',
      })),
      // backgroundColor: 'transparent' is required: the built-in
      // 'text' figure paints the text rect in the overlay's line
      // colour when backgroundColor is unset (see gannAngleLabel
      // below), which put a blue chip behind every stats line.
      styles: { color: textColor, backgroundColor: 'transparent' },
    },
  ];
}

/**
 * Label lines for the datePriceRange tool, TradingView style (Ryan
 * 2026-12-10, screenshot): two lines, no date line.
 * Line 1: `{diff} ({pct}%) {ticks}` — e.g.
 * `-15,232.65 (-20.47%) -1,523,265`. The third number is the move
 * in ticks (TV's "Change in pips"): diff / tick size, tick size =
 * 10^-pricePrecision (the measure formula); for BTC (precision 2)
 * that is diff x 100. Line 2: `{bars}根K棒, {days}日`
 * (half-width comma). Bar count and days use the same conventions
 * as rangeStatsLines (inclusive loaded-candle count; inclusive
 * calendar days). Returns null when the points carry no data
 * values.
 */
function datePriceRangeStatsLines(
  chart: Chart,
  overlay: Overlay,
): string[] | null {
  const p0 = overlay.points[0];
  const p1 = overlay.points[1];
  if (
    p0?.value === undefined ||
    p1?.value === undefined ||
    p0?.timestamp === undefined ||
    p1?.timestamp === undefined
  ) {
    return null;
  }
  const precision = chart.getSymbol()?.pricePrecision ?? 2;
  const fmt = (v: number) =>
    v.toLocaleString('en-US', {
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    });
  const diff = p1.value - p0.value;
  const pct = p0.value !== 0 ? (diff / p0.value) * 100 : 0;
  const sign = diff >= 0 ? '+' : '';
  const ticks = Math.round(diff / Math.pow(10, -precision));
  const ticksStr =
    ticks >= 0
      ? `+${ticks.toLocaleString('en-US')}`
      : ticks.toLocaleString('en-US');
  const line1 = `${sign}${fmt(diff)} (${sign}${pct.toFixed(2)}%) ${ticksStr}`;
  let bars: number | null = null;
  try {
    const data = chart.getDataList() ?? [];
    const lo = Math.min(p0.timestamp, p1.timestamp);
    const hi = Math.max(p0.timestamp, p1.timestamp);
    let n = 0;
    for (const d of data) {
      if (d.timestamp >= lo && d.timestamp <= hi) n++;
    }
    bars = n > 0 ? n : null;
  } catch {
    bars = null;
  }
  const days =
    Math.floor(Math.abs(p1.timestamp - p0.timestamp) / 86400000) + 1;
  const line2 = bars !== null ? `${bars}根K棒, ${days}日` : `${days}日`;
  return [line1, line2];
}

/**
 * Label lines for the Stage G range tools (priceRange / dateRange /
 * datePriceRange). Price part: `+586.51 (+1.00%)` plus a ticks line
 * (`+58651 ticks`, measure's formula). Date part: `37根K棒， 8日`
 * plus `2026-11-28 21:45 → 2026-11-29 06:45`. Bar count is the
 * Stage F exact count (candles in getDataList between the two
 * timestamps, inclusive); when no loaded candle falls in the range
 * the bars part is omitted. Days are inclusive calendar days
 * (measure's definition). Returns null when the points carry no
 * data values.
 */
function rangeStatsLines(
  chart: Chart,
  overlay: Overlay,
  kind: 'priceRange' | 'dateRange' | 'datePriceRange',
): string[] | null {
  const p0 = overlay.points[0];
  const p1 = overlay.points[1];
  if (
    p0?.value === undefined ||
    p1?.value === undefined ||
    p0?.timestamp === undefined ||
    p1?.timestamp === undefined
  ) {
    return null;
  }
  const lines: string[] = [];
  if (kind !== 'dateRange') {
    const precision = chart.getSymbol()?.pricePrecision ?? 2;
    const fmt = (v: number) =>
      v.toLocaleString('en-US', {
        minimumFractionDigits: precision,
        maximumFractionDigits: precision,
      });
    const diff = p1.value - p0.value;
    const pct = p0.value !== 0 ? (diff / p0.value) * 100 : 0;
    const sign = diff >= 0 ? '+' : '';
    lines.push(`${sign}${fmt(diff)} (${sign}${pct.toFixed(2)}%)`);
    const ticks = Math.round(diff / Math.pow(10, -precision));
    lines.push(
      ticks >= 0
        ? `+${ticks.toLocaleString('en-US')} ticks`
        : `${ticks.toLocaleString('en-US')} ticks`,
    );
  }
  if (kind !== 'priceRange') {
    let bars: number | null = null;
    try {
      const data = chart.getDataList() ?? [];
      const lo = Math.min(p0.timestamp, p1.timestamp);
      const hi = Math.max(p0.timestamp, p1.timestamp);
      let n = 0;
      for (const d of data) {
        if (d.timestamp >= lo && d.timestamp <= hi) n++;
      }
      bars = n > 0 ? n : null;
    } catch {
      bars = null;
    }
    const days =
      Math.floor(Math.abs(p1.timestamp - p0.timestamp) / 86400000) + 1;
    lines.push(bars !== null ? `${bars}根K棒， ${days}日` : `${days}日`);
    lines.push(
      `${formatLineDate(p0.timestamp)} → ${formatLineDate(p1.timestamp)}`,
    );
  }
  return lines;
}

/**
 * Shared point figures for the Stage G line tools (infoLine /
 * trendAngle): the base line in the overlay's own line style plus
 * an always-on stats box at the visible midpoint. infoLine reuses
 * the full Stage F stats (lineStatsLines); trendAngle shows only
 * the screen angle.
 */
function infoLineFigures(
  {
    chart,
    coordinates,
    bounding,
    overlay,
  }: {
    chart: Chart;
    coordinates: Array<{ x: number; y: number }>;
    bounding: Bounding;
    overlay: Overlay;
  },
  kind: 'infoLine' | 'trendAngle',
): Array<Record<string, unknown>> {
  if (coordinates.length < 2) return [];
  const [p0, p1] = coordinates;
  if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 2) return [];
  const line = geomLineStyle(overlay);
  const figures: Array<Record<string, unknown>> = [
    {
      type: 'line',
      attrs: { coordinates: [p0, p1] },
      styles: geomLineFigureStyles(line),
    },
  ];
  const textLines =
    kind === 'infoLine'
      ? lineStatsLines(chart, overlay, p0, p1)
      : [`角度 ${lineAngleDeg(p0, p1).toFixed(1)}°`];
  if (textLines !== null) {
    const { boxW, boxH } = darkStatsBoxSize(textLines);
    const mx = (p0.x + p1.x) / 2;
    const my = (p0.y + p1.y) / 2;
    const belowY = my + 8;
    const boxY = belowY + boxH > bounding.height ? my - 8 - boxH : belowY;
    const boxX = Math.min(
      Math.max(mx - boxW / 2, 0),
      Math.max(0, bounding.width - boxW),
    );
    figures.push(...darkStatsBoxFigures(textLines, boxX, boxY));
  }
  return figures;
}

/**
 * Shared point figures for the Stage G range tools (priceRange /
 * dateRange only since 2026-12-10 — datePriceRange has its own
 * TV-style figures below): a measure-style shaded rect between
 * the two points plus the stats box below it (above when there is
 * no room below), left-aligned with the rect.
 */
function rangeToolFigures(
  {
    chart,
    coordinates,
    overlay,
  }: {
    chart: Chart;
    coordinates: Array<{ x: number; y: number }>;
    bounding: Bounding;
    overlay: Overlay;
  },
  kind: 'priceRange' | 'dateRange' | 'datePriceRange',
): Array<Record<string, unknown>> {
  if (coordinates.length < 2) return [];
  const [a, b] = coordinates;
  const color = overlay.styles?.line?.color ?? '#2962ff';
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x);
  const height = Math.abs(b.y - a.y);
  const figures: Array<Record<string, unknown>> = [
    {
      type: 'rect',
      attrs: { x, y, width, height },
      styles: {
        style: 'stroke_fill',
        color: hexToRgba(color, 0.12),
        borderColor: color,
        borderSize: 1,
      },
    },
  ];
  const textLines = rangeStatsLines(chart, overlay, kind);
  if (textLines !== null) {
    const { boxH } = darkStatsBoxSize(textLines);
    const paneH = chart.getSize('candle_pane')?.height ?? null;
    const belowY = y + height + 6;
    const boxY =
      paneH !== null && belowY + boxH > paneH ? y - 6 - boxH : belowY;
    figures.push(...darkStatsBoxFigures(textLines, x, boxY));
  }
  return figures;
}

/**
 * TradingView-style figures for the datePriceRange tool (Ryan
 * 2026-12-10, screenshot): a deep-blue translucent rect + blue
 * border, a horizontal line through the rect's vertical middle
 * ending in a right chevron at the right edge, a vertical line
 * through the rect's horizontal middle ending in a down chevron
 * at the bottom edge, and the two-line TV stats label centred
 * below the rect (white text). The lines and chevrons are
 * anchored to the normalised rect (min/max corners), never to
 * the raw point order, so drawing the corners in any direction
 * keeps the arrows pointing right / down. Chevrons are open
 * chevrons (two strokes), TV style — not the filled triangle of
 * the line end-markers. Fill uses the overlay's own line colour
 * (default #2962ff) at 0.2 alpha; the cross lines are 1px (all
 * tools' drawn lines default to 1px, Ryan 2026-12-10).
 */
function datePriceRangeFigures({
  chart,
  coordinates,
  bounding,
  overlay,
}: {
  chart: Chart;
  coordinates: Array<{ x: number; y: number }>;
  bounding: Bounding;
  overlay: Overlay;
}): Array<Record<string, unknown>> {
  if (coordinates.length < 2) return [];
  const [a, b] = coordinates;
  const color = overlay.styles?.line?.color ?? '#2962ff';
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x);
  const height = Math.abs(b.y - a.y);
  const midX = x + width / 2;
  const midY = y + height / 2;
  const rightX = x + width;
  const botY = y + height;
  const lineStyles = { color, size: 1, style: 'solid' };
  // Chevron arms: 16px back along the line, 12px to each side.
  const chevLen = 16;
  const chevHalf = 12;
  const figures: Array<Record<string, unknown>> = [
    {
      type: 'rect',
      attrs: { x, y, width, height },
      styles: {
        style: 'stroke_fill',
        color: hexToRgba(color, 0.2),
        borderColor: color,
        borderSize: 1,
      },
    },
    // Horizontal line: left edge -> right edge (through midY).
    {
      type: 'line',
      attrs: { coordinates: [{ x, y: midY }, { x: rightX, y: midY }] },
      styles: lineStyles,
    },
    // Right chevron at the right edge: open '>'.
    {
      type: 'line',
      attrs: {
        coordinates: [
          { x: rightX - chevLen, y: midY - chevHalf },
          { x: rightX, y: midY },
          { x: rightX - chevLen, y: midY + chevHalf },
        ],
      },
      styles: lineStyles,
    },
    // Vertical line: top edge -> bottom edge (through midX).
    {
      type: 'line',
      attrs: { coordinates: [{ x: midX, y }, { x: midX, y: botY }] },
      styles: lineStyles,
    },
    // Down chevron at the bottom edge: open 'v'.
    {
      type: 'line',
      attrs: {
        coordinates: [
          { x: midX - chevHalf, y: botY - chevLen },
          { x: midX, y: botY },
          { x: midX + chevHalf, y: botY - chevLen },
        ],
      },
      styles: lineStyles,
    },
  ];
  const textLines = datePriceRangeStatsLines(chart, overlay);
  if (textLines !== null) {
    const { boxW, boxH } = darkStatsBoxSize(textLines);
    const paneH = chart.getSize('candle_pane')?.height ?? null;
    const belowY = y + height + 8;
    const boxY =
      paneH !== null && belowY + boxH > paneH ? y - 8 - boxH : belowY;
    const boxX = Math.min(
      Math.max(midX - boxW / 2, 0),
      Math.max(0, bounding.width - boxW),
    );
    figures.push(...darkStatsBoxFigures(textLines, boxX, boxY, '#ffffff'));
  }
  return figures;
}

/**
 * rayLine single control point (2026-12-05, Ryan: half size, left
 * point only). The library's default points draw one big dot per
 * coordinate (theme overlay.point radius 10) and cannot be limited
 * to p0, so rayLine turns them off and draws its own handle at p0
 * only: white ring r=6 + line-coloured centre r=5 (half the 10/2
 * default), plus a transparent r=13 hit circle with the
 * `overlay_figure_point_0` key — the same visible-dot + hit-circle
 * pattern as the rectangle / position Step 2 points, so the small
 * visual dot keeps a phone-friendly 13px grab radius. The visible
 * dots carry ignoreEvent so they can never steal a press from their
 * own hit circle. Colour comes from the overlay's own line style
 * (geomLineStyle), so changing the line colour re-colours the dot;
 * the white ring stays.
 *
 * Drag routing (bundle-verified): figures returned by
 * createPointFigures get events with figureType 'other', so a press
 * on the hit circle runs eventPressedOtherMove, which moves ALL
 * points from the press-start snapshot — not the single-point
 * eventPressedPointMove the default points get. The controller
 * marks the drag (markRayLineDragStart, from the pressed figure's
 * key) and lineToolFigures restores p1 to its last-rendered value
 * while the mark is set, turning the whole-ray move back into a
 * p0-only drag; the move-end compensation in the controller
 * corrects the press-snap offset the same way the rectangle one
 * does. Visibility follows the rectangle rule (showCustomPoints):
 * drawn / hovered / selected only, desktop and mobile alike; while
 * the ray is being drawn (one coordinate) the p0 dot is always
 * shown.
 */
const rayLineLastRender = new Map<
  string,
  Array<{ timestamp: number | undefined; value: number | undefined }>
>();

let rayLineDraggingId: string | null = null;
let rayLineDraggingPoint: number | null = null;

export function markRayLineDragStart(
  id: string,
  pointIndex: number | null,
): void {
  rayLineDraggingId = id;
  rayLineDraggingPoint = pointIndex;
}

export function markRayLineDragEnd(id: string): number | null {
  if (rayLineDraggingId === id) {
    const pointIndex = rayLineDraggingPoint;
    rayLineDraggingId = null;
    rayLineDraggingPoint = null;
    return pointIndex;
  }
  return null;
}

/** The rayLine p0 handle figures (visible dot + transparent hit
 *  circle), or [] when the handle is hidden right now. */
function rayLinePointFigures(
  chart: Chart,
  overlay: Overlay,
  coordinates: Array<{ x: number; y: number }>,
): Array<Record<string, unknown>> {
  if (coordinates.length === 0) return [];
  const showPoints = showCustomPoints(
    chart,
    overlay,
    coordinates.length < 2,
  );
  if (!showPoints) return [];
  const p0 = coordinates[0];
  const color = geomLineStyle(overlay).color;
  return [
    {
      type: 'circle',
      attrs: { x: p0.x, y: p0.y, r: 6 },
      styles: { color: '#ffffff' },
      ignoreEvent: true,
    },
    {
      type: 'circle',
      attrs: { x: p0.x, y: p0.y, r: 5 },
      styles: { color },
      ignoreEvent: true,
    },
    {
      key: 'overlay_figure_point_0',
      type: 'circle',
      attrs: { x: p0.x, y: p0.y, r: 13 },
      styles: { color: 'rgba(0,0,0,0)' },
    },
  ];
}

/**
 * Shared point figures for the line tools (segment / straightLine /
 * rayLine / arrow): the base line in the overlay's own line style,
 * optional end markers, optional midpoint dot, optional stats label.
 * The base geometry matches the klinecharts built-ins exactly
 * (verified against the installed bundle).
 */
function lineToolFigures(
  {
    chart,
    coordinates,
    bounding,
    overlay,
  }: {
    chart: Chart;
    coordinates: Array<{ x: number; y: number }>;
    bounding: Bounding;
    overlay: Overlay;
  },
  kind: LineToolKind,
): Array<Record<string, unknown>> {
  // rayLine: while the ray is being drawn (one coordinate) the p0
  // handle is drawn on its own — the shared line below needs two.
  if (coordinates.length < 2) {
    if (kind === 'rayLine') {
      return rayLinePointFigures(chart, overlay, coordinates);
    }
    return [];
  }
  // rayLine Step 0 restore: while the p0 handle is dragged, the
  // library moves ALL points (custom figures route through
  // eventPressedOtherMove); restore p1 to its last-rendered value
  // so only p0 moves. Same pattern as the rectangle Step 0.
  if (kind === 'rayLine') {
    const pts = overlay.points;
    if (
      rayLineDraggingId === overlay.id &&
      rayLineDraggingPoint === 0 &&
      pts.length >= 2
    ) {
      const lastRender = rayLineLastRender.get(overlay.id);
      const prev = lastRender?.[1];
      if (prev !== undefined) {
        pts[1].timestamp = prev.timestamp;
        pts[1].value = prev.value;
      }
    }
  }
  const [p0, p1] = coordinates;
  if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 2) return [];
  const line = geomLineStyle(overlay);
  const styles = geomLineFigureStyles(line);
  const [start, end] = lineToolVisibleEnds(kind, p0, p1, bounding);
  const figures: Array<Record<string, unknown>> = [
    {
      type: 'line',
      attrs: { coordinates: [start, end] },
      styles,
    },
  ];
  // End markers. The arrow tool's head IS its right-end marker, so
  // it defaults to 'arrow'; the other tools default to none.
  const markerStart = lineMarkerOf(overlay, 'markerStart', 'none');
  const markerEnd = lineMarkerOf(
    overlay,
    'markerEnd',
    kind === 'arrow' ? 'arrow' : 'none',
  );
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  if (len >= 2) {
    const ux = dx / len;
    const uy = dy / len;
    if (markerStart === 'arrow') {
      figures.push(arrowHeadFigure(start, -ux, -uy, line.color));
    }
    if (markerEnd === 'arrow') {
      figures.push(arrowHeadFigure(end, ux, uy, line.color));
    }
    // Midpoint dot on the visible segment (decorative: it never
    // steals hover from the line itself).
    if (ext.midDot === true) {
      figures.push({
        type: 'circle',
        isCheckEvent: false,
        attrs: {
          x: (start.x + end.x) / 2,
          y: (start.y + end.y) / 2,
          r: 3.5,
        },
        styles: { color: line.color },
      });
    }
  }
  // Stats label (measure-style dark box at the visible midpoint).
  const statsMode =
    ext.statsLabel === 'always' || ext.statsLabel === 'hover'
      ? (ext.statsLabel as StatsLabelMode)
      : 'never';
  if (statsMode !== 'never' && lineStatsVisible(chart, overlay, statsMode)) {
    const textLines = lineStatsLines(chart, overlay, p0, p1);
    if (textLines !== null) {
      const { boxW, boxH } = darkStatsBoxSize(textLines);
      const mx = (start.x + end.x) / 2;
      const my = (start.y + end.y) / 2;
      const belowY = my + 8;
      const boxY = belowY + boxH > bounding.height ? my - 8 - boxH : belowY;
      const boxX = Math.min(
        Math.max(mx - boxW / 2, 0),
        Math.max(0, bounding.width - boxW),
      );
      figures.push(...darkStatsBoxFigures(textLines, boxX, boxY));
    }
  }
  // rayLine: the single p0 handle goes LAST so its hit circle wins
  // the library's reverse-order hit test over the line itself.
  // Cache the rendered points for the next frame's Step 0 restore
  // (written on every render, drag or not).
  if (kind === 'rayLine') {
    figures.push(...rayLinePointFigures(chart, overlay, coordinates));
    rayLineLastRender.set(
      overlay.id,
      overlay.points.map((pt) => ({
        timestamp: pt.timestamp,
        value: pt.value,
      })),
    );
  }
  return figures;
}

let lineToolsRegistered = false;

/**
 * Register the custom "segment" / "straightLine" / "rayLine"
 * overlays once per page load. These REPLACE the klinecharts
 * built-ins of the same names (registerOverlay is a plain map
 * assignment, so a later registration wins — same mechanism as
 * registerSimpleTagOverlay). The base geometry is the built-in one,
 * verified against the installed bundle; the additions are the
 * Stage F extendData options (markerStart / markerEnd, midDot,
 * statsLabel), shared with the arrow tool via lineToolFigures.
 */
export function registerLineToolsOverlays(): void {
  if (lineToolsRegistered) return;
  lineToolsRegistered = true;

  registerOverlay({
    name: 'segment',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: (params) =>
      lineToolFigures(params, 'segment') as never,
  });
  registerOverlay({
    name: 'straightLine',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: (params) =>
      lineToolFigures(params, 'straightLine') as never,
  });
  // rayLine (2026-12-05, Ryan: half-size, left point only): the
  // library's default points draw one big dot per coordinate and
  // cannot be limited to p0, so the defaults are off here and
  // lineToolFigures draws its own small p0 handle instead.
  registerOverlay({
    name: 'rayLine',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: (params) =>
      lineToolFigures(params, 'rayLine') as never,
  });
}

let predictionToolsRegistered = false;

/**
 * Register the Stage G prediction/measurement tools once per page
 * load (TV's Info Line / Trend Angle / Price Range / Date Range /
 * Date and Price Range; klinecharts 10.1.1 has no built-ins for
 * them). All five are two-point tools, persisted like any other
 * drawing (unlike the transient `measure` tool). Stats follow the
 * Stage F definitions; the range rects reuse the measure look
 * (line colour at 0.12 fill, 1px border).
 */
export function registerPredictionToolsOverlays(): void {
  if (predictionToolsRegistered) return;
  predictionToolsRegistered = true;

  registerOverlay({
    name: 'infoLine',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: (params) =>
      infoLineFigures(params, 'infoLine') as never,
  });
  registerOverlay({
    name: 'trendAngle',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: (params) =>
      infoLineFigures(params, 'trendAngle') as never,
  });
  registerOverlay({
    name: 'priceRange',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: (params) =>
      rangeToolFigures(params, 'priceRange') as never,
  });
  registerOverlay({
    name: 'dateRange',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: (params) =>
      rangeToolFigures(params, 'dateRange') as never,
  });
  registerOverlay({
    name: 'datePriceRange',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: (params) =>
      datePriceRangeFigures(params) as never,
  });
}

let fibonacciRegistered = false;

/**
 * Register the custom "fibonacciRetracement" overlay once per page load.
 * Same levels and "price (xx.x%)" labels as the built-in fibonacciLine,
 * but each level is its own line figure with its own colour. Levels come
 * from extendData.levels when present, otherwise FIB_LEVELS.
 * Phase 2 dialog options (all in extendData, defaults preserve the old
 * look): levelColors (per-level colours), fibExtend ('left' | 'right' |
 * 'both', default 'right' = from the fib's left point to the right edge,
 * TV-style), fibBackground (fill the 0–100%
 * range, default false), showTrendline (diagonal p0 -> p1, default
 * false), fibLevelText (show the level labels, default true).
 */
export function registerFibonacciRetracementOverlay(): void {
  if (fibonacciRegistered) return;
  fibonacciRegistered = true;

  registerOverlay({
    name: 'fibonacciRetracement',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, coordinates, bounding, overlay }) => {
      const points = overlay.points;
      if (coordinates.length < 2) return [];
      const p0 = points[0];
      const p1 = points[1];
      if (p0?.value === undefined || p1?.value === undefined) return [];
      const precision = chart.getSymbol()?.pricePrecision ?? 2;
      const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
      const levels =
        Array.isArray(ext.levels) &&
        (ext.levels as unknown[]).every((v) => typeof v === 'number')
          ? (ext.levels as number[])
          : FIB_LEVELS;
      const levelColors = Array.isArray(ext.levelColors)
        ? (ext.levelColors as unknown[])
        : [];
      const lineSize = overlay.styles?.line?.size ?? 1;
      const lineStyle = overlay.styles?.line?.style ?? 'solid';
      const lineColor = overlay.styles?.line?.color ?? '#2962ff';
      const yDif = coordinates[0].y - coordinates[1].y;
      const v0 = p0.value;
      const v1 = p1.value;
      const valueDif = v0 - v1;
      const minX = Math.min(coordinates[0].x, coordinates[1].x);
      const maxX = Math.max(coordinates[0].x, coordinates[1].x);
      const fibExtend = ext.fibExtend === 'left' ? 'left' : ext.fibExtend === 'both' ? 'both' : 'right';
      const xStart = fibExtend === 'right' ? minX : 0;
      const xEnd = fibExtend === 'left' ? maxX : bounding.width;
      const figures: Array<Record<string, unknown>> = [];
      if (ext.fibBackground === true) {
        const fillOpacity =
          typeof ext.fillOpacity === 'number' ? ext.fillOpacity : 0.08;
        figures.push({
          type: 'rect',
          attrs: {
            x: xStart,
            y: Math.min(coordinates[0].y, coordinates[1].y),
            width: Math.max(1, xEnd - xStart),
            height: Math.abs(coordinates[0].y - coordinates[1].y),
          },
          styles: {
            style: 'fill',
            color: hexToRgba(fillColorOf(overlay, lineColor), fillOpacity),
          },
        });
      }
      if (ext.showTrendline === true) {
        figures.push({
          type: 'line',
          attrs: [{ coordinates: [coordinates[0], coordinates[1]] }],
          styles: { color: lineColor, size: lineSize, style: lineStyle },
        });
      }
      const showLevelText = ext.fibLevelText !== false;
      levels.forEach((percent, i) => {
        if (!fibLevelEnabledOf(overlay, i)) return;
        const y = coordinates[1].y + yDif * percent;
        const value = v1 + valueDif * percent;
        const color =
          typeof levelColors[i] === 'string'
            ? (levelColors[i] as string)
            : FIB_LEVEL_COLORS[i % FIB_LEVEL_COLORS.length];
        figures.push({
          type: 'line',
          attrs: [
            {
              coordinates: [
                { x: xStart, y },
                { x: xEnd, y },
              ],
            },
          ],
          styles: { color, size: lineSize, style: lineStyle },
        });
        if (showLevelText) {
          figures.push({
            type: 'text',
            isCheckEvent: false,
            attrs: [
              {
                x: xStart,
                y,
                text: `${value.toFixed(precision)} (${(percent * 100).toFixed(1)}%)`,
                baseline: 'bottom',
              },
            ],
            styles: { color },
          });
        }
      });
      return figures as never;
    },
  });
}

/** Compact volume: 4.57 K / 1.23 M / 2.00 B (TV Date Range style). */
function formatCompactVolume(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)} B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)} M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(2)} K`;
  return v.toFixed(2);
}

let measureRegistered = false;

/**
 * Register the custom "measure" overlay once per page load.
 * TV Date Range look: two points -> one blue rect + two direction
 * arrows crossing at the rect centre (vertical at the centre x,
 * horizontal at the centre y; heads point from the start toward
 * the end: down/up for the price move, right/left for time) + a
 * dark stats box below the rect (above it when there is no room
 * below): price change, percent, ticks, candle count, calendar
 * days, summed volume. Never persisted (Chart.tsx filters it out
 * of saves); Esc or clicking empty space removes it. Candle count
 * uses extendData.intervalMs (ms per candle); ticks assume one
 * tick = 10^-pricePrecision (the symbol info has no tickSize).
 */
/**
 * Stats text for the measure tool (price range, % change, ticks,
 * bar count, date range, mean price change per bar, screen angle,
 * summed volume). Bar count uses the measure's own definition
 * (round(|dt| / intervalMs) + 1 from extendData.intervalMs); the
 * date range reuses formatLineDate. Shared by the overlay figures
 * below and the copy-measure action (drawing-controller). Returns
 * null when the points carry no data values.
 */
export function measureStatsLines(
  chart: Chart,
  overlay: Overlay,
  a: { x: number; y: number },
  b: { x: number; y: number },
): string[] | null {
  const p0 = overlay.points[0];
  const p1 = overlay.points[1];
  if (
    p0?.value === undefined ||
    p1?.value === undefined ||
    p0?.timestamp === undefined ||
    p1?.timestamp === undefined
  ) {
    return null;
  }
  const diff = p1.value - p0.value;
  const pct = p0.value !== 0 ? (diff / p0.value) * 100 : 0;
  const sign = diff >= 0 ? '+' : '';
  const precision = chart.getSymbol()?.pricePrecision ?? 2;
  const fmt = (v: number) =>
    v.toLocaleString('en-US', {
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    });
  const ticks = Math.round(diff / Math.pow(10, -precision));
  const ticksText =
    ticks >= 0
      ? `+${ticks.toLocaleString('en-US')}`
      : ticks.toLocaleString('en-US');
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  const intervalMs =
    typeof ext.intervalMs === 'number' ? ext.intervalMs : 0;
  const bars =
    intervalMs > 0
      ? Math.round(Math.abs(p1.timestamp - p0.timestamp) / intervalMs) + 1
      : 0;
  // Calendar days, inclusive (93 daily bars span 93 days).
  const days =
    Math.floor(Math.abs(p1.timestamp - p0.timestamp) / 86400000) + 1;
  // Summed volume over the bars inside the range (inclusive).
  let volume: number | null = null;
  try {
    const data = chart.getDataList() ?? [];
    const lo = Math.min(p0.timestamp, p1.timestamp);
    const hi = Math.max(p0.timestamp, p1.timestamp);
    let sum = 0;
    let n = 0;
    for (const d of data) {
      if (d.timestamp >= lo && d.timestamp <= hi) {
        sum += d.volume ?? 0;
        n++;
      }
    }
    volume = n > 0 ? sum : null;
  } catch {
    volume = null;
  }
  const mean = bars > 0 ? diff / bars : null;
  const angle = lineAngleDeg(a, b);
  return [
    `${sign}${fmt(diff)} (${sign}${pct.toFixed(2)}%) ${ticksText}`,
    bars > 0 ? `${bars}根K棒， ${days}日` : `${days}日`,
    `${formatLineDate(p0.timestamp)} → ${formatLineDate(p1.timestamp)}`,
    mean !== null
      ? `均值 ${sign}${fmt(mean)} / 根 · 角度 ${angle.toFixed(1)}°`
      : `角度 ${angle.toFixed(1)}°`,
    ...(volume !== null
      ? [`成交量 ${formatCompactVolume(volume)}`]
      : []),
  ];
}

export function registerMeasureOverlay(): void {
  if (measureRegistered) return;
  measureRegistered = true;

  registerOverlay({
    name: 'measure',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, coordinates, bounding, overlay }) => {
      if (coordinates.length < 2) return [];
      const points = overlay.points;
      const p0 = points[0];
      const p1 = points[1];
      if (
        p0?.value === undefined ||
        p1?.value === undefined ||
        p0?.timestamp === undefined ||
        p1?.timestamp === undefined
      ) {
        return [];
      }
      // TV Date Range is blue; the colour comes from the overlay
      // itself (default #2962ff) so the edit bar can change it.
      const color = overlay.styles?.line?.color ?? '#2962ff';
      const [a, b] = coordinates;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const width = Math.abs(b.x - a.x);
      const height = Math.abs(b.y - a.y);
      const diff = p1.value - p0.value;
      // Stats text lives in measureStatsLines (shared with the
      // copy-measure action); the figures below only lay it out.
      const textLines = measureStatsLines(chart, overlay, a, b) ?? [];
      const figures: Array<Record<string, unknown>> = [
        {
          type: 'rect',
          attrs: { x, y, width, height },
          styles: {
            style: 'stroke_fill',
            color: hexToRgba(color, 0.12),
            borderColor: color,
            borderSize: 1,
          },
        },
      ];
      // Direction arrows crossing at the rect centre.
      const cx = x + width / 2;
      const cy = y + height / 2;
      if (height > 0 && diff !== 0) {
        figures.push({
          type: 'line',
          attrs: {
            coordinates: [
              { x: cx, y },
              { x: cx, y: y + height },
            ],
          },
          styles: { color, size: 1, style: 'solid' },
        });
        const down = diff < 0;
        const hy = down ? y + height : y;
        const back = down ? -7 : 7;
        figures.push({
          type: 'polygon',
          attrs: {
            coordinates: [
              { x: cx - 4.5, y: hy + back },
              { x: cx + 4.5, y: hy + back },
              { x: cx, y: hy },
            ],
          },
          styles: { style: 'fill', color },
        });
      }
      if (width > 0 && p1.timestamp !== p0.timestamp) {
        figures.push({
          type: 'line',
          attrs: {
            coordinates: [
              { x, y: cy },
              { x: x + width, y: cy },
            ],
          },
          styles: { color, size: 1, style: 'solid' },
        });
        const right = p1.timestamp > p0.timestamp;
        const hx = right ? x + width : x;
        const back = right ? -7 : 7;
        figures.push({
          type: 'polygon',
          attrs: {
            coordinates: [
              { x: hx + back, y: cy - 4.5 },
              { x: hx + back, y: cy + 4.5 },
              { x: hx, y: cy },
            ],
          },
          styles: { style: 'fill', color },
        });
      }
      // Dark stats box at the visible midpoint (same style as the
      // Stage G tools: rounded, semi-transparent, centred on the
      // midpoint, below it when there is room).
      const { boxW, boxH } = darkStatsBoxSize(textLines);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const belowY = my + 8;
      const boxY = belowY + boxH > bounding.height ? my - 8 - boxH : belowY;
      const boxX = Math.min(
        Math.max(mx - boxW / 2, 0),
        Math.max(0, bounding.width - boxW),
      );
      figures.push(...darkStatsBoxFigures(textLines, boxX, boxY));
      return figures as never;
    },
  });
}

// ---- geometry batch (TV-only tools) -------------------------------------

type GeomLineStyle = {
  color: string;
  size: number;
  style: 'solid' | 'dashed';
  dashedValue?: number[];
};

/** Border/line style of one geometry drawing, from the overlay itself
 *  (stylesForOverlay in Chart.tsx already folded opacity into the
 *  rgba line colour). */
function geomLineStyle(overlay: Overlay): GeomLineStyle {
  const line = overlay.styles?.line;
  return {
    color: line?.color ?? '#2962ff',
    size: line?.size ?? 1,
    style: line?.style === 'dashed' ? 'dashed' : 'solid',
    dashedValue: Array.isArray(line?.dashedValue)
      ? (line.dashedValue as number[])
      : undefined,
  };
}

/** Fill switch + opacity for the closed shapes (ellipse, triangle),
 *  from extendData. Default: border only, like the rectangle. */
function geomFillOf(overlay: {
  extendData?: unknown;
}): { fill: boolean; fillOpacity: number } {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  return {
    fill: ext.fill === true,
    fillOpacity:
      typeof ext.fillOpacity === 'number' ? ext.fillOpacity : 0.08,
  };
}

/** 'line' figure styles for one geometry drawing. */
function geomLineFigureStyles(
  line: GeomLineStyle,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    color: line.color,
    size: line.size,
    style: line.style,
    ...(line.dashedValue ? { dashedValue: line.dashedValue } : {}),
    ...extra,
  };
}

/** 'polygon' figure for a closed shape: border from the line style,
 *  optional fill at extendData.fillOpacity. A second 'line' figure
 *  traces the same border: the polygon's hit test is pure
 *  point-in-polygon with zero tolerance, so a click exactly on the
 *  border (e.g. a triangle edge midpoint) is a ray-casting coin flip
 *  and misses, while the line figure's hit test carries the
 *  library's ±2px DEVIATION. Same colour/size/style, so the extra
 *  figure is visually identical — it only widens the hit target. */
function geomPolygonFigure(
  coordinates: Array<{ x: number; y: number }>,
  overlay: Overlay,
): Array<Record<string, unknown>> {
  const line = geomLineStyle(overlay);
  const { fill, fillOpacity } = geomFillOf(overlay);
  return [
    {
      type: 'polygon',
      attrs: { coordinates },
      styles: {
        style: fill ? 'stroke_fill' : 'stroke',
        color: hexToRgba(fillColorOf(overlay, line.color), fillOpacity),
        borderColor: line.color,
        borderSize: line.size,
        borderStyle: line.style,
        ...(line.dashedValue
          ? { borderDashedValue: line.dashedValue }
          : {}),
      },
    },
    {
      type: 'line',
      attrs: { coordinates: [...coordinates, coordinates[0]] },
      styles: geomLineFigureStyles(line),
    },
  ];
}

/** Ellipse outline sampled as a polygon (no ellipse figure exists in
 *  klinecharts 10.1.1). 48 segments are indistinguishable from a true
 *  ellipse at chart scale, and the polygon's point-in-polygon hit test
 *  makes the whole shape clickable, like the rectangle. */
function sampleEllipsePoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  const n = 48;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return pts;
}

/** Circumcircle of three points, or null when they are collinear
 *  (determinant ~0). Pixel space — the arc figure works in pixels. */
function circumcircle(
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
): { x: number; y: number; r: number } | null {
  const d =
    2 *
    (p0.x * (p1.y - p2.y) + p1.x * (p2.y - p0.y) + p2.x * (p0.y - p1.y));
  if (Math.abs(d) < 1e-9) return null;
  const sq0 = p0.x * p0.x + p0.y * p0.y;
  const sq1 = p1.x * p1.x + p1.y * p1.y;
  const sq2 = p2.x * p2.x + p2.y * p2.y;
  const x =
    (sq0 * (p1.y - p2.y) + sq1 * (p2.y - p0.y) + sq2 * (p0.y - p1.y)) / d;
  const y =
    (sq0 * (p2.x - p1.x) + sq1 * (p0.x - p2.x) + sq2 * (p1.x - p0.x)) / d;
  const r = Math.hypot(p0.x - x, p0.y - y);
  if (!Number.isFinite(r) || r <= 0) return null;
  return { x, y, r };
}

/**
 * Arc angles for a 3-point arc (start p0, end p1, on-arc p2).
 * ctx.arc strokes with increasing angle, so the returned sweep is
 * always startAngle -> startAngle + sweep (sweep in (0, 2π)), chosen
 * so the arc passes through p2. Matches the built-in arc figure's
 * hit test (checkCoordinateOnArc uses the same sweep convention).
 */
function arcAngles(
  c: { x: number; y: number },
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
): { startAngle: number; endAngle: number } | null {
  const twoPi = Math.PI * 2;
  const a0 = Math.atan2(p0.y - c.y, p0.x - c.x);
  const a1 = Math.atan2(p1.y - c.y, p1.x - c.x);
  const am = Math.atan2(p2.y - c.y, p2.x - c.x);
  const norm = (a: number) => ((a % twoPi) + twoPi) % twoPi;
  const cw = norm(a1 - a0); // increasing-angle sweep p0 -> p1
  if (cw <= 1e-9 || cw >= twoPi - 1e-9) return null;
  if (norm(am - a0) <= cw) return { startAngle: a0, endAngle: a0 + cw };
  const ccw = norm(a0 - a1); // increasing-angle sweep p1 -> p0
  return { startAngle: a1, endAngle: a1 + ccw };
}

/** Quadratic bezier p0 -> p2 with control p1, sampled (pixel space). */
function sampleQuadraticPoints(
  p0: { x: number; y: number },
  c: { x: number; y: number },
  p1: { x: number; y: number },
): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  const n = 32;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    pts.push({
      x: u * u * p0.x + 2 * u * t * c.x + t * t * p1.x,
      y: u * u * p0.y + 2 * u * t * c.y + t * t * p1.y,
    });
  }
  return pts;
}

let geometryRegistered = false;

/**
 * Register the 7 geometry overlays once per page load (see the file
 * header for the per-tool notes). All are step-mode: ellipse/arrow
 * take 2 clicks (totalStep 3), triangle/arc/curve 3 clicks
 * (totalStep 4); path/pen take up to MULTI_POINT_MAX_POINTS clicks
 * (totalStep = max + 1) and finish on double-click — the library
 * force-completes an in-progress overlay on double-click — or at the
 * point cap. Esc finishes path/pen too (Chart.tsx drives the same
 * force-complete through the guarded internal store API).
 */
export function registerGeometryOverlays(): void {
  if (geometryRegistered) return;
  geometryRegistered = true;

  registerOverlay({
    name: 'ellipse',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      const rx = Math.abs(b.x - a.x) / 2;
      const ry = Math.abs(b.y - a.y) / 2;
      if (rx < 1 || ry < 1) return [];
      return geomPolygonFigure(
        sampleEllipsePoints((a.x + b.x) / 2, (a.y + b.y) / 2, rx, ry),
        overlay,
      ) as never;
    },
  });

  registerOverlay({
    name: 'triangle',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 3) return [];
      return geomPolygonFigure(coordinates.slice(0, 3), overlay) as never;
    },
  });

  registerOverlay({
    name: 'arc',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 3) return [];
      const [p0, p1, p2] = coordinates;
      const line = geomLineStyle(overlay);
      const lineFigure = {
        type: 'line',
        attrs: { coordinates: [p0, p1] },
        styles: geomLineFigureStyles(line),
      };
      const c = circumcircle(p0, p1, p2);
      const angles = c ? arcAngles(c, p0, p1, p2) : null;
      if (!c || !angles) return [lineFigure] as never;
      return [
        {
          type: 'arc',
          attrs: {
            x: c.x,
            y: c.y,
            r: c.r,
            startAngle: angles.startAngle,
            endAngle: angles.endAngle,
          },
          styles: geomLineFigureStyles(line),
        },
      ] as never;
    },
  });

  registerOverlay({
    name: 'curve',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 3) return [];
      const [p0, c, p1] = coordinates;
      const line = geomLineStyle(overlay);
      return [
        {
          type: 'line',
          attrs: { coordinates: sampleQuadraticPoints(p0, c, p1) },
          styles: geomLineFigureStyles(line),
        },
      ] as never;
    },
  });

  registerOverlay({
    name: 'path',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: MULTI_POINT_MAX_POINTS + 1,
    needDefaultPointFigure: true,
    // A 50-point path would put a marker per point on both axes.
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 2) return [];
      const line = geomLineStyle(overlay);
      return [
        {
          type: 'line',
          attrs: { coordinates },
          styles: geomLineFigureStyles(line, {
            lineCap: 'round',
            lineJoin: 'round',
          }),
        },
      ] as never;
    },
  });

  registerOverlay({
    name: 'pen',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: MULTI_POINT_MAX_POINTS + 1,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 2) return [];
      const line = geomLineStyle(overlay);
      // The built-in line figure smooths through the points
      // (styles.smooth -> bezier via midpoints); the vertices stay
      // draggable control points. Distinct from brush (freehand drag)
      // and from path (straight segments).
      return [
        {
          type: 'line',
          attrs: { coordinates },
          styles: geomLineFigureStyles(line, { smooth: true }),
        },
      ] as never;
    },
  });

  registerOverlay({
    name: 'arrow',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    // Stage F: same builder as segment / straightLine / rayLine —
    // the head is the default right-end marker, so the default look
    // is unchanged (line + filled triangular head at p1).
    createPointFigures: (params) =>
      lineToolFigures(params, 'arrow') as never,
  });
}

// ---- fibonacci tools batch (TV-only tools) ------------------------------

/**
 * Fibonacci tools: the retracement plus 6 TV-only tools, all custom
 * overlays (klinecharts has no built-ins for them). They share the
 * level options in extendData:
 *   levels      -> number[] (ratios, or fib sequence numbers for
 *                  fibTimeZones); extendData.levels overrides the
 *                  per-tool default below
 *   levelColors -> per-level line colours (fallback: FIB_LEVEL_COLORS)
 *   fibExtend   -> 'left' | 'right' | 'both' (channel / fan only;
 *                  default 'right', TV-style)
 *   fibLevelText -> show the level labels (default true)
 * Levels are data-space ratios: a level r of a price move dv = v1-v0
 * sits at v0 + r*dv. All geometry is computed in pixel space from
 * `coordinates` (the overlay's pixel points), so a saved overlay
 * restores correctly on any symbol / interval.
 */

/** Default levels per fib tool. */
export const FIB_CHANNEL_LEVELS = [
  0, 0.382, 0.5, 0.618, 1, 1.618, 2.618, 3.618, 4.236,
];
export const FIB_TIMEZONE_LEVELS = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55];
export const FIB_FAN_LEVELS = [0, 0.382, 0.5, 0.618, 1];
export const FIB_ARC_LEVELS = [0.382, 0.5, 0.618, 1, 1.618];
export const FIB_WEDGE_LEVELS = [0, 0.382, 0.5, 0.618, 1];

/** The fib family: retracement + the 6 new tools. */
export const FIB_TOOL_NAMES: ReadonlySet<string> = new Set([
  'fibonacciRetracement',
  'fibChannel',
  'fibTimeZones',
  'fibFan',
  'fibArc',
  'fibSpiral',
  'fibWedge',
]);

export function isFibTool(name: string): boolean {
  return FIB_TOOL_NAMES.has(name);
}

/** Position tools (long/short): entry + stop points, TP derived at
 *  extendData.posRR (default 2, i.e. 1:2R). */
export const POSITION_TOOL_NAMES: ReadonlySet<string> = new Set([
  'longPosition',
  'shortPosition',
]);

export function isPositionTool(name: string): boolean {
  return POSITION_TOOL_NAMES.has(name);
}

/** Whether the tool has editable levels (all fib tools except the
 *  spiral, whose shape is a single curve). */
export function fibHasLevels(name: string): boolean {
  return isFibTool(name) && name !== 'fibSpiral';
}

export function fibDefaultLevels(name: string): number[] {
  switch (name) {
    case 'fibChannel':
      return FIB_CHANNEL_LEVELS;
    case 'fibTimeZones':
      return FIB_TIMEZONE_LEVELS;
    case 'fibFan':
      return FIB_FAN_LEVELS;
    case 'fibArc':
      return FIB_ARC_LEVELS;
    case 'fibWedge':
      return FIB_WEDGE_LEVELS;
    default:
      return FIB_LEVELS;
  }
}

/** Levels for one fib overlay: extendData.levels when it is a
 *  non-empty finite-number array, else the tool's default. */
export function fibLevelsOf(
  overlay: { extendData?: unknown },
  name?: string,
): number[] {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  if (Array.isArray(ext.levels)) {
    const list = (ext.levels as unknown[]).filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v),
    );
    if (list.length > 0) return list;
  }
  return fibDefaultLevels(
    name ?? (overlay as { name?: string }).name ?? '',
  );
}

/** Per-level line colour: extendData.levelColors[i], else the shared
 *  FIB_LEVEL_COLORS cycle (same fallback as the retracement). */
export function fibLevelColorOf(
  overlay: { extendData?: unknown },
  i: number,
): string {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  const colors = Array.isArray(ext.levelColors)
    ? (ext.levelColors as unknown[])
    : [];
  return typeof colors[i] === 'string'
    ? (colors[i] as string)
    : FIB_LEVEL_COLORS[i % FIB_LEVEL_COLORS.length];
}

/** Level labels on/off (default true). */
export function fibLevelTextOf(overlay: { extendData?: unknown }): boolean {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  return ext.fibLevelText !== false;
}

/**
 * Per-level on/off for the fib level rows (dialog toggle). The flags
 * live in extendData.levelEnabled, parallel to levels: a missing /
 * non-boolean entry means enabled, so old saves draw every level. A
 * disabled level keeps its value AND its colour (same index) — only
 * the line is not drawn — so toggling never re-maps the other
 * levels' colours.
 */
export function fibLevelEnabledOf(
  overlay: { extendData?: unknown },
  i: number,
): boolean {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  const list = Array.isArray(ext.levelEnabled)
    ? (ext.levelEnabled as unknown[])
    : [];
  return list[i] !== false;
}

/** Level-line horizontal extent (channel / fan). Defaults to
 *  'right' (level lines run forward in time from the fib's left
 *  point, TV-style); an explicit stored 'left' / 'both' is kept. */
export function fibExtendOf(
  overlay: { extendData?: unknown },
  name: string,
): 'left' | 'right' | 'both' {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  if (
    ext.fibExtend === 'left' ||
    ext.fibExtend === 'right' ||
    ext.fibExtend === 'both'
  )
    return ext.fibExtend;
  void name;
  return 'right';
}

type FibPt = { x: number; y: number };

/** 'line' figure styles for one fib level: the level colour, the
 *  overlay's width / dash. */
function fibLineFigureStyles(
  overlay: Overlay,
  color: string,
): Record<string, unknown> {
  const line = geomLineStyle(overlay);
  return geomLineFigureStyles({ ...line, color });
}

/** Non-hittable level label (same shape as the retracement's labels:
 *  built-in 'text' figure, isCheckEvent false — a click on a label
 *  still selects the overlay, it just never steals a drag). */
function fibLevelLabel(
  x: number,
  y: number,
  text: string,
  color: string,
): Record<string, unknown> {
  return {
    type: 'text',
    isCheckEvent: false,
    attrs: [{ x, y, text, baseline: 'bottom' }],
    styles: { color },
  };
}

/** Horizontal span of level lines for a fibExtend option, from the
 *  two anchor pixels (same convention as the retracement). */
function fibXSpan(
  x0: number,
  x1: number,
  width: number,
  extend: 'left' | 'right' | 'both',
): { xStart: number; xEnd: number } {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  return {
    xStart: extend === 'right' ? minX : 0,
    xEnd: extend === 'left' ? maxX : width,
  };
}

/** Line figure through two pixel points, extended horizontally to
 *  [xStart, xEnd] along the line's slope (the channel / fan
 *  pattern). Falls back to the raw segment for a (near-)vertical
 *  line, which has no slope to extend along. */
function fibExtendedLineFigure(
  a: FibPt,
  b: FibPt,
  xStart: number,
  xEnd: number,
  styles: Record<string, unknown>,
): Record<string, unknown> {
  const dx = b.x - a.x;
  if (Math.abs(dx) < 1e-6) {
    return { type: 'line', attrs: { coordinates: [a, b] }, styles };
  }
  const m = (b.y - a.y) / dx;
  const yAt = (x: number) => a.y + m * (x - a.x);
  return {
    type: 'line',
    attrs: {
      coordinates: [
        { x: xStart, y: yAt(xStart) },
        { x: xEnd, y: yAt(xEnd) },
      ],
    },
    styles,
  };
}

/** Ray from `origin` in direction `dir` (unit vector) to the edge of
 *  the [0, width] x [0, height] box, or null when it never leaves
 *  (zero direction). Used by the wedge's boundary / ratio rays. */
function fibRayToBoxEdge(
  origin: FibPt,
  dir: FibPt,
  width: number,
  height: number,
): FibPt | null {
  let t = Infinity;
  if (dir.x > 1e-9) t = Math.min(t, (width - origin.x) / dir.x);
  else if (dir.x < -1e-9) t = Math.min(t, -origin.x / dir.x);
  if (dir.y > 1e-9) t = Math.min(t, (height - origin.y) / dir.y);
  else if (dir.y < -1e-9) t = Math.min(t, -origin.y / dir.y);
  if (!Number.isFinite(t) || t <= 0) return null;
  return { x: origin.x + dir.x * t, y: origin.y + dir.y * t };
}

let fibonacciToolsRegistered = false;

/**
 * Register the 6 fib tools once per page load (see the section header
 * for the per-tool notes). fibChannel / fibTimeZones / fibFan /
 * fibArc / fibSpiral take 2 clicks (totalStep 3); fibWedge takes 3
 * (totalStep 4: apex + two boundary points).
 */
export function registerFibonacciToolsOverlays(): void {
  if (fibonacciToolsRegistered) return;
  fibonacciToolsRegistered = true;

  registerOverlay({
    name: 'fibChannel',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, coordinates, bounding, overlay }) => {
      if (coordinates.length < 2) return [];
      const [c0, c1] = coordinates;
      const p0 = overlay.points[0];
      const p1 = overlay.points[1];
      if (p0?.value === undefined || p1?.value === undefined) return [];
      // A vertical trend has no slope to offset parallel lines along:
      // the level lines would all coincide on the trend itself.
      if (Math.abs(c1.x - c0.x) < 1) {
        return [
          {
            type: 'line',
            attrs: { coordinates: [c0, c1] },
            styles: fibLineFigureStyles(
              overlay,
              overlay.styles?.line?.color ?? '#2962ff',
            ),
          },
        ] as never;
      }
      const precision = chart.getSymbol()?.pricePrecision ?? 2;
      const v0 = p0.value;
      const dv = p1.value - v0;
      const levels = fibLevelsOf(overlay, 'fibChannel');
      const extend = fibExtendOf(overlay, 'fibChannel');
      const { xStart, xEnd } = fibXSpan(
        c0.x,
        c1.x,
        bounding.width,
        extend,
      );
      const showText = fibLevelTextOf(overlay);
      const figures: Array<Record<string, unknown>> = [];
      levels.forEach((r, i) => {
        if (!fibLevelEnabledOf(overlay, i)) return;
        const color = fibLevelColorOf(overlay, i);
        // Level r shifts the trend line vertically by r * the pixel
        // price move: through (c0.x, c0.y + r*(c1.y-c0.y)) and
        // (c1.x, c1.y + r*(c1.y-c0.y)).
        const a = { x: c0.x, y: c0.y + r * (c1.y - c0.y) };
        const b = { x: c1.x, y: c1.y + r * (c1.y - c0.y) };
        figures.push(
          fibExtendedLineFigure(
            a,
            b,
            xStart,
            xEnd,
            fibLineFigureStyles(overlay, color),
          ),
        );
        if (showText) {
          // Price where the label sits: the level line's data-space
          // value at xStart (timestamp is linear in x).
          const value =
            v0 + dv * (r + (xStart - c0.x) / (c1.x - c0.x));
          const m = (b.y - a.y) / (b.x - a.x);
          figures.push(
            fibLevelLabel(
              xStart,
              a.y + m * (xStart - a.x),
              `${value.toFixed(precision)} (${(r * 100).toFixed(1)}%)`,
              color,
            ),
          );
        }
      });
      return figures as never;
    },
  });

  registerOverlay({
    name: 'fibTimeZones',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      if (coordinates.length < 2) return [];
      const [c0, c1] = coordinates;
      const unit = c1.x - c0.x;
      // The two points share a timestamp: no time unit to repeat.
      if (Math.abs(unit) < 1) return [];
      const levels = fibLevelsOf(overlay, 'fibTimeZones');
      const showText = fibLevelTextOf(overlay);
      const figures: Array<Record<string, unknown>> = [];
      levels.forEach((n, i) => {
        if (!fibLevelEnabledOf(overlay, i)) return;
        const x = c0.x + n * unit;
        if (x < -1 || x > bounding.width + 1) return;
        const color = fibLevelColorOf(overlay, i);
        figures.push({
          type: 'line',
          attrs: {
            coordinates: [
              { x, y: 0 },
              { x, y: bounding.height },
            ],
          },
          styles: fibLineFigureStyles(overlay, color),
        });
        if (showText) {
          figures.push({
            type: 'text',
            isCheckEvent: false,
            attrs: [{ x, y: 6, text: `${n}`, baseline: 'top' }],
            styles: { color },
          });
        }
      });
      return figures as never;
    },
  });

  registerOverlay({
    name: 'fibFan',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, coordinates, bounding, overlay }) => {
      if (coordinates.length < 2) return [];
      const [c0, c1] = coordinates;
      const p0 = overlay.points[0];
      const p1 = overlay.points[1];
      if (p0?.value === undefined || p1?.value === undefined) return [];
      if (Math.abs(c1.x - c0.x) < 1) return [];
      const precision = chart.getSymbol()?.pricePrecision ?? 2;
      const v0 = p0.value;
      const dv = p1.value - v0;
      const levels = fibLevelsOf(overlay, 'fibFan');
      const extend = fibExtendOf(overlay, 'fibFan');
      const showText = fibLevelTextOf(overlay);
      const figures: Array<Record<string, unknown>> = [];
      levels.forEach((r, i) => {
        if (!fibLevelEnabledOf(overlay, i)) return;
        const color = fibLevelColorOf(overlay, i);
        // Ray from the apex through (c1.x, c0.y + r*(c1.y-c0.y)) —
        // the point at the second anchor's time, r of the price move.
        const end = { x: c1.x, y: c0.y + r * (c1.y - c0.y) };
        const { xStart, xEnd } = fibXSpan(c0.x, end.x, bounding.width, extend);
        figures.push(
          fibExtendedLineFigure(
            c0,
            end,
            xStart,
            xEnd,
            fibLineFigureStyles(overlay, color),
          ),
        );
        if (showText) {
          figures.push(
            fibLevelLabel(
              end.x,
              end.y,
              `${(v0 + r * dv).toFixed(precision)} (${(r * 100).toFixed(1)}%)`,
              color,
            ),
          );
        }
      });
      return figures as never;
    },
  });

  registerOverlay({
    name: 'fibArc',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 2) return [];
      const [c0, c1] = coordinates;
      const dist = Math.hypot(c1.x - c0.x, c1.y - c0.y);
      if (dist < 2) return [];
      // Arcs are semicircles centred on the first point, bulging to
      // the side of the trend line the retracement runs toward:
      // the sweep [trend - π, trend] passes through trend - π/2.
      const trend = Math.atan2(c1.y - c0.y, c1.x - c0.x);
      const levels = fibLevelsOf(overlay, 'fibArc');
      const showText = fibLevelTextOf(overlay);
      const figures: Array<Record<string, unknown>> = [];
      levels.forEach((r, i) => {
        if (!fibLevelEnabledOf(overlay, i)) return;
        if (r <= 0) return;
        const radius = r * dist;
        const color = fibLevelColorOf(overlay, i);
        figures.push({
          type: 'arc',
          attrs: {
            x: c0.x,
            y: c0.y,
            r: radius,
            startAngle: trend - Math.PI,
            endAngle: trend,
          },
          styles: fibLineFigureStyles(overlay, color),
        });
        if (showText) {
          const mid = trend - Math.PI / 2;
          figures.push(
            fibLevelLabel(
              c0.x + radius * Math.cos(mid),
              c0.y + radius * Math.sin(mid),
              `${(r * 100).toFixed(1)}%`,
              color,
            ),
          );
        }
      });
      return figures as never;
    },
  });

  registerOverlay({
    name: 'fibSpiral',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      if (coordinates.length < 2) return [];
      const [c0, c1] = coordinates;
      const r0 = Math.hypot(c1.x - c0.x, c1.y - c0.y);
      if (r0 < 2) return [];
      // Logarithmic spiral through the second point: the radius grows
      // by the golden ratio every quarter turn (b = ln φ / (π/2)),
      // wound from the second point's direction outward until it
      // leaves the pane (at most 3 full turns).
      const phi = (1 + Math.sqrt(5)) / 2;
      const b = Math.log(phi) / (Math.PI / 2);
      const a0 = Math.atan2(c1.y - c0.y, c1.x - c0.x);
      const maxR = Math.hypot(bounding.width, bounding.height);
      const pts: Array<{ x: number; y: number }> = [];
      const step = 0.05;
      for (let th = 0; th <= Math.PI * 6; th += step) {
        const r = r0 * Math.exp(b * th);
        if (r > maxR) break;
        pts.push({
          x: c0.x + r * Math.cos(a0 + th),
          y: c0.y + r * Math.sin(a0 + th),
        });
      }
      if (pts.length < 2) return [];
      return [
        {
          type: 'line',
          attrs: { coordinates: pts },
          styles: fibLineFigureStyles(
            overlay,
            overlay.styles?.line?.color ?? '#2962ff',
          ),
        },
      ] as never;
    },
  });

  registerOverlay({
    name: 'fibWedge',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, bounding, overlay }) => {
      if (coordinates.length < 3) return [];
      const [a, b, c] = coordinates;
      const d1 = { x: b.x - a.x, y: b.y - a.y };
      const d2 = { x: c.x - a.x, y: c.y - a.y };
      const len1 = Math.hypot(d1.x, d1.y);
      const len2 = Math.hypot(d2.x, d2.y);
      if (len1 < 2 || len2 < 2) return [];
      // Intermediate rays split the (short-way) angle between the
      // two boundary directions at the fib ratios.
      const a1 = Math.atan2(d1.y, d1.x);
      const a2 = Math.atan2(d2.y, d2.x);
      let diff = a2 - a1;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff <= -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) < 1e-6) return [];
      const levels = fibLevelsOf(overlay, 'fibWedge');
      const showText = fibLevelTextOf(overlay);
      const figures: Array<Record<string, unknown>> = [];
      levels.forEach((r, i) => {
        if (!fibLevelEnabledOf(overlay, i)) return;
        const color = fibLevelColorOf(overlay, i);
        const angle = a1 + r * diff;
        const dir = { x: Math.cos(angle), y: Math.sin(angle) };
        const end = fibRayToBoxEdge(a, dir, bounding.width, bounding.height);
        if (!end) return;
        figures.push({
          type: 'line',
          attrs: { coordinates: [a, end] },
          styles: fibLineFigureStyles(overlay, color),
        });
        if (showText) {
          figures.push(
            fibLevelLabel(end.x, end.y, `${(r * 100).toFixed(1)}%`, color),
          );
        }
      });
      return figures as never;
    },
  });
}

// ---- pitchfork batch (TV-only tools) ------------------------------------

/**
 * Pitchfork tools: 4 TV-only tools, all custom overlays (klinecharts
 * has no built-ins for them). Three anchor points (P0, P1, P2):
 *   pitchfork               -> median from P0 through the midpoint M
 *                              of P1-P2; outer lines through P1 and
 *                              P2, parallel to the median
 *   schiffPitchfork         -> median origin at the midpoint of P0
 *                              and M (50% from P0 toward M)
 *   modifiedSchiffPitchfork -> median origin at 25% from P0 toward
 *                              M (halfway between P0 and the Schiff
 *                              origin)
 *   insidePitchfork         -> median origin at M itself; P0 only
 *                              sets the direction
 * All three lines run in the median direction and extend per
 * extendData.pitchExtend ('none' | 'right' | 'both', default
 * 'right'). Options in extendData: showMedian (default true),
 * showOuter (default true), medianBold (default false — the median
 * is drawn one size thicker). All lines use the overlay's main line
 * colour, so the floating bar's colour pick applies directly.
 */

/** The pitchfork family. */
export const PITCHFORK_TOOL_NAMES: ReadonlySet<string> = new Set([
  'pitchfork',
  'schiffPitchfork',
  'modifiedSchiffPitchfork',
  'insidePitchfork',
]);

export function isPitchforkTool(name: string): boolean {
  return PITCHFORK_TOOL_NAMES.has(name);
}

/** Line extension for a pitchfork ('none' | 'right' | 'both'). */
export function pitchExtendOf(overlay: {
  extendData?: unknown;
}): 'none' | 'right' | 'both' {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  if (ext.pitchExtend === 'none' || ext.pitchExtend === 'both')
    return ext.pitchExtend;
  return 'right';
}

/** Median / outer visibility + median bold, from extendData. */
export function pitchOptionsOf(overlay: {
  extendData?: unknown;
}): { showMedian: boolean; showOuter: boolean; medianBold: boolean } {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  return {
    showMedian: ext.showMedian !== false,
    showOuter: ext.showOuter !== false,
    medianBold: ext.medianBold === true,
  };
}

type PitchPt = { x: number; y: number };

/**
 * Median + outer lines of a pitchfork in pixel space, from the three
 * anchor pixels. Returns null when P0 and M coincide (no direction).
 * Each entry is { start, end } in natural (unextended) length: the
 * median runs S -> M (inside: M -> M + d*|M-P0|), each outer runs
 * A -> A + d*((M-A)·d), i.e. to M's position along the median
 * direction. Extension is applied by the caller via
 * fibExtendedLineFigure with the pitchExtend x-span.
 */
function pitchforkLines(
  p0: PitchPt,
  p1: PitchPt,
  p2: PitchPt,
  name: string,
): {
  median: { start: PitchPt; end: PitchPt };
  outers: Array<{ start: PitchPt; end: PitchPt }>;
} | null {
  const m = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const dx = m.x - p0.x;
  const dy = m.y - p0.y;
  const len = Math.hypot(dx, dy);
  if (len < 2) return null;
  const d = { x: dx / len, y: dy / len };
  let s: PitchPt;
  let medianEnd: PitchPt;
  if (name === 'schiffPitchfork') {
    s = { x: p0.x + dx * 0.5, y: p0.y + dy * 0.5 };
    medianEnd = m;
  } else if (name === 'modifiedSchiffPitchfork') {
    s = { x: p0.x + dx * 0.25, y: p0.y + dy * 0.25 };
    medianEnd = m;
  } else if (name === 'insidePitchfork') {
    s = m;
    medianEnd = { x: m.x + d.x * len, y: m.y + d.y * len };
  } else {
    s = p0;
    medianEnd = m;
  }
  const outerEnd = (a: PitchPt): PitchPt => {
    const t = (m.x - a.x) * d.x + (m.y - a.y) * d.y;
    return { x: a.x + d.x * t, y: a.y + d.y * t };
  };
  return {
    median: { start: s, end: medianEnd },
    outers: [
      { start: p1, end: outerEnd(p1) },
      { start: p2, end: outerEnd(p2) },
    ],
  };
}

/** Horizontal span for one pitchfork line: 'none' keeps the natural
 *  segment, 'right'/'both' extend along the slope like the fib
 *  tools (fibXSpan). */
function pitchXSpan(
  a: PitchPt,
  b: PitchPt,
  width: number,
  extend: 'none' | 'right' | 'both',
): { xStart: number; xEnd: number } {
  if (extend === 'none') {
    return { xStart: Math.min(a.x, b.x), xEnd: Math.max(a.x, b.x) };
  }
  return fibXSpan(a.x, b.x, width, extend);
}

let pitchforkRegistered = false;

/**
 * Register the 4 pitchfork overlays once per page load (see the
 * section header). All take 3 clicks (totalStep 4): P0, P1, P2.
 * The median + outer lines are 'line' figures, so they carry the
 * library's ±2px hit test; the three anchor points are the default
 * point figures, draggable while selected.
 */
export function registerPitchforkOverlays(): void {
  if (pitchforkRegistered) return;
  pitchforkRegistered = true;

  const names = [
    'pitchfork',
    'schiffPitchfork',
    'modifiedSchiffPitchfork',
    'insidePitchfork',
  ] as const;
  names.forEach((name) => {
    registerOverlay({
      name,
      onRightClick: preventOverlayRightClickDelete,
      totalStep: 4,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: true,
      needDefaultYAxisFigure: true,
      createPointFigures: ({ coordinates, bounding, overlay }) => {
        if (coordinates.length < 3) return [];
        const [p0, p1, p2] = coordinates;
        const line = geomLineStyle(overlay);
        const lines = pitchforkLines(p0, p1, p2, name);
        if (!lines) {
          // No median direction (P0 sits on the P1-P2 midpoint):
          // draw the P1-P2 segment so the drawing stays visible.
          return [
            {
              type: 'line',
              attrs: { coordinates: [p1, p2] },
              styles: geomLineFigureStyles(line),
            },
          ] as never;
        }
        const { showMedian, showOuter, medianBold } =
          pitchOptionsOf(overlay);
        const extend = pitchExtendOf(overlay);
        const medianStyles = geomLineFigureStyles(
          medianBold ? { ...line, size: line.size + 1 } : line,
        );
        const outerStyles = geomLineFigureStyles(line);
        const figures: Array<Record<string, unknown>> = [];
        if (showMedian) {
          const span = pitchXSpan(
            lines.median.start,
            lines.median.end,
            bounding.width,
            extend,
          );
          figures.push(
            fibExtendedLineFigure(
              lines.median.start,
              lines.median.end,
              span.xStart,
              span.xEnd,
              medianStyles,
            ),
          );
        }
        if (showOuter) {
          for (const o of lines.outers) {
            const span = pitchXSpan(
              o.start,
              o.end,
              bounding.width,
              extend,
            );
            figures.push(
              fibExtendedLineFigure(
                o.start,
                o.end,
                span.xStart,
                span.xEnd,
                outerStyles,
              ),
            );
          }
        }
        return figures as never;
      },
    });
  });
}

// ---- gann batch (TV-only tools) ------------------------------------

/**
 * Gann tools: 3 TV-only tools, all custom overlays (klinecharts has
 * no built-ins for them). All geometry is computed in pixel space
 * from `coordinates`, so a saved overlay restores correctly on any
 * symbol / interval.
 *   gannFan    -> 2 points (anchor + direction point). The P0->P1
 *                 line IS the 1x1 line; the other 6 angle lines are
 *                 rays from P0 whose pixel slope is k * the 1x1
 *                 pixel slope (k = 1/8, 1/4, 1/2, 2, 4, 8), so the
 *                 fan is exact in data space (price per bar) whatever
 *                 the axis scale is. Extendable right / both.
 *   gannSquare -> 2 points (opposite corners of the box), 4x4 grid
 *                 (default) + diagonals + price / date scale labels.
 *   gannBox    -> 2 points (opposite corners), 3x3 grid (default) +
 *                 diagonals + centre midlines + scale labels.
 * Options in extendData:
 *   gannExtend        -> 'none' | 'right' | 'both' (fan only,
 *                        default 'right')
 *   gannAnglesEnabled -> boolean[7] parallel to GANN_FAN_ANGLES
 *                        (missing / non-boolean = enabled, so old
 *                        saves draw every angle)
 *   gannMainBold      -> the 1x1 line is drawn one size thicker
 *                        (default false)
 *   gannAngleText     -> show the angle + price labels (default true)
 *   gannGrid          -> grid divisions per side, 1-8 (square
 *                        default 4, box default 3)
 *   gannShowDiagonal  -> draw both diagonals (default true)
 *   gannShowMidlines  -> draw the centre cross (box default true,
 *                        square default false)
 *   gannShowLabels    -> price labels on the left edge + date labels
 *                        along the bottom (default true)
 * All lines use the overlay's main line colour, so the floating
 * bar's colour pick applies directly.
 */

/** The Gann fan's 7 angle lines: label + slope ratio vs the 1x1 line. */
export const GANN_FAN_ANGLES: ReadonlyArray<{
  label: string;
  ratio: number;
}> = [
  { label: '1x8', ratio: 1 / 8 },
  { label: '1x4', ratio: 1 / 4 },
  { label: '1x2', ratio: 1 / 2 },
  { label: '1x1', ratio: 1 },
  { label: '2x1', ratio: 2 },
  { label: '4x1', ratio: 4 },
  { label: '8x1', ratio: 8 },
];

/** The Gann family. */
export const GANN_TOOL_NAMES: ReadonlySet<string> = new Set([
  'gannFan',
  'gannSquare',
  'gannBox',
]);

export function isGannTool(name: string): boolean {
  return GANN_TOOL_NAMES.has(name);
}

/** Default grid divisions per side: square 4x4, box 3x3. */
export function gannDefaultGrid(name: string): number {
  return name === 'gannBox' ? 3 : 4;
}

/** Line extension for the fan ('none' | 'right' | 'both'). */
export function gannExtendOf(overlay: {
  extendData?: unknown;
}): 'none' | 'right' | 'both' {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  if (ext.gannExtend === 'none' || ext.gannExtend === 'both')
    return ext.gannExtend;
  return 'right';
}

export interface GannOptions {
  /** Per-angle on/off, parallel to GANN_FAN_ANGLES. */
  anglesEnabled: boolean[];
  mainBold: boolean;
  angleText: boolean;
  /** Grid divisions per side (square / box). */
  grid: number;
  showDiagonal: boolean;
  showMidlines: boolean;
  showLabels: boolean;
}

/** All Gann options from extendData, with per-tool defaults. */
export function gannOptionsOf(
  overlay: { extendData?: unknown },
  name: string,
): GannOptions {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  const enabled = Array.isArray(ext.gannAnglesEnabled)
    ? (ext.gannAnglesEnabled as unknown[])
    : [];
  const grid =
    typeof ext.gannGrid === 'number' &&
    Number.isFinite(ext.gannGrid) &&
    ext.gannGrid >= 1 &&
    ext.gannGrid <= 8
      ? Math.floor(ext.gannGrid)
      : gannDefaultGrid(name);
  return {
    anglesEnabled: GANN_FAN_ANGLES.map((_, i) => enabled[i] !== false),
    mainBold: ext.gannMainBold === true,
    angleText: ext.gannAngleText !== false,
    grid,
    showDiagonal: ext.gannShowDiagonal !== false,
    showMidlines:
      ext.gannShowMidlines === true ||
      (ext.gannShowMidlines !== false && name === 'gannBox'),
    showLabels: ext.gannShowLabels !== false,
  };
}

type GannPt = { x: number; y: number };

/** Non-hittable angle label for the fan (the registered 'textNoHit'
 *  figure: unlike the built-in 'text' figure, it draws no background
 *  chip when backgroundColor is unset — the built-in paints the
 *  label's rect in the overlay's line colour — and its checkEventOn
 *  is false, so clicks pass through to the drawing underneath). */
function gannAngleLabel(
  x: number,
  y: number,
  text: string,
  color: string,
): Record<string, unknown> {
  return {
    type: 'textNoHit',
    attrs: [{ x, y, text, baseline: 'bottom' }],
    styles: { color },
  };
}

/**
 * Border + grid + diagonals + midlines + scale labels for a Gann
 * square / box, from the two opposite-corner pixels. Returns [] when
 * the box is degenerate (under 2px on a side). The price at a
 * horizontal grid row and the date at a vertical grid column are
 * interpolated linearly between the two anchor data points, so the
 * labels stay correct after a restore on any symbol / interval.
 */
function gannGridFigures(
  chart: Chart,
  coordinates: Array<GannPt>,
  overlay: Overlay,
  name: string,
): Array<Record<string, unknown>> {
  if (coordinates.length < 2) return [];
  const [c0, c1] = coordinates;
  const p0 = overlay.points[0];
  const p1 = overlay.points[1];
  if (
    p0?.value === undefined ||
    p1?.value === undefined ||
    p0?.timestamp === undefined ||
    p1?.timestamp === undefined
  )
    return [];
  const w = Math.abs(c1.x - c0.x);
  const h = Math.abs(c1.y - c0.y);
  if (w < 2 || h < 2) return [];
  const v0 = p0.value;
  const v1 = p1.value;
  const t0 = p0.timestamp;
  const t1 = p1.timestamp;
  const x0 = Math.min(c0.x, c1.x);
  const x1 = Math.max(c0.x, c1.x);
  const y0 = Math.min(c0.y, c1.y);
  const y1 = Math.max(c0.y, c1.y);
  const line = geomLineStyle(overlay);
  const styles = geomLineFigureStyles(line);
  const opts = gannOptionsOf(overlay, name);
  const n = opts.grid;
  const figures: Array<Record<string, unknown>> = [];
  // Border: the polygon figure carries the ±2px hit line, so the
  // border is clickable (the polygon's own hit test is zero-
  // tolerance on the edge).
  figures.push(
    ...geomPolygonFigure(
      [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ],
      overlay,
    ),
  );
  for (let i = 1; i < n; i++) {
    const x = x0 + (w * i) / n;
    figures.push({
      type: 'line',
      attrs: { coordinates: [{ x, y: y0 }, { x, y: y1 }] },
      styles,
    });
  }
  for (let i = 1; i < n; i++) {
    const y = y0 + (h * i) / n;
    figures.push({
      type: 'line',
      attrs: { coordinates: [{ x: x0, y }, { x: x1, y }] },
      styles,
    });
  }
  if (opts.showDiagonal) {
    figures.push({
      type: 'line',
      attrs: { coordinates: [{ x: x0, y: y0 }, { x: x1, y: y1 }] },
      styles,
    });
    figures.push({
      type: 'line',
      attrs: { coordinates: [{ x: x0, y: y1 }, { x: x1, y: y0 }] },
      styles,
    });
  }
  if (opts.showMidlines) {
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    figures.push({
      type: 'line',
      attrs: { coordinates: [{ x: mx, y: y0 }, { x: mx, y: y1 }] },
      styles,
    });
    figures.push({
      type: 'line',
      attrs: { coordinates: [{ x: x0, y: my }, { x: x1, y: my }] },
      styles,
    });
  }
  if (opts.showLabels) {
    const precision = chart.getSymbol?.()?.pricePrecision ?? 2;
    const valueAtY = (y: number) =>
      v0 + ((y - c0.y) / (c1.y - c0.y)) * (v1 - v0);
    for (let i = 0; i <= n; i++) {
      const y = y0 + (h * i) / n;
      figures.push(
        gannAngleLabel(
          x0 + 4,
          y,
          `${valueAtY(y).toFixed(precision)}`,
          line.color,
        ),
      );
    }
    const timeAtX = (x: number) =>
      t0 + ((x - c0.x) / (c1.x - c0.x)) * (t1 - t0);
    // Dates sit just BELOW the box (baseline 'top'), so the first
    // column never overlaps the bottom row's price label.
    for (let i = 0; i <= n; i++) {
      const x = x0 + (w * i) / n;
      const d = new Date(timeAtX(x));
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      figures.push({
        type: 'textNoHit',
        attrs: [{ x, y: y1 + 4, text: `${mm}/${dd}`, baseline: 'top' }],
        styles: { color: line.color },
      });
    }
  }
  return figures;
}

/** Horizontal span for one fan line: 'none' keeps the natural
 *  segment, 'right'/'both' extend along the slope like the fib
 *  tools (fibXSpan). */
function gannFanXSpan(
  a: GannPt,
  b: GannPt,
  width: number,
  extend: 'none' | 'right' | 'both',
): { xStart: number; xEnd: number } {
  if (extend === 'none') {
    return { xStart: Math.min(a.x, b.x), xEnd: Math.max(a.x, b.x) };
  }
  return fibXSpan(a.x, b.x, width, extend);
}

let gannRegistered = false;

/**
 * Register the 3 Gann overlays once per page load (see the section
 * header). All take 2 clicks (totalStep 3).
 */
export function registerGannOverlays(): void {
  if (gannRegistered) return;
  gannRegistered = true;

  registerOverlay({
    name: 'gannFan',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, coordinates, bounding, overlay }) => {
      if (coordinates.length < 2) return [];
      const [c0, c1] = coordinates;
      const p0 = overlay.points[0];
      const p1 = overlay.points[1];
      if (p0?.value === undefined || p1?.value === undefined) return [];
      const line = geomLineStyle(overlay);
      // A vertical reference line has no slope to fan from: the
      // angle lines would all coincide on the reference itself.
      if (Math.abs(c1.x - c0.x) < 1) {
        return [
          {
            type: 'line',
            attrs: { coordinates: [c0, c1] },
            styles: geomLineFigureStyles(line),
          },
        ] as never;
      }
      const precision = chart.getSymbol()?.pricePrecision ?? 2;
      const v0 = p0.value;
      const dv = p1.value - p0.value;
      const extend = gannExtendOf(overlay);
      const opts = gannOptionsOf(overlay, 'gannFan');
      const figures: Array<Record<string, unknown>> = [];
      GANN_FAN_ANGLES.forEach((a, i) => {
        if (!opts.anglesEnabled[i]) return;
        // Ray from the anchor through the point at the second
        // anchor's time, a.ratio of the price move — the 1x1 line
        // passes through P1 itself.
        const end = { x: c1.x, y: c0.y + a.ratio * (c1.y - c0.y) };
        const { xStart, xEnd } = gannFanXSpan(
          c0,
          end,
          bounding.width,
          extend,
        );
        const styles = geomLineFigureStyles(
          a.ratio === 1 && opts.mainBold
            ? { ...line, size: line.size + 1 }
            : line,
        );
        figures.push(
          fibExtendedLineFigure(c0, end, xStart, xEnd, styles),
        );
        if (opts.angleText) {
          figures.push(
            gannAngleLabel(
              end.x,
              end.y,
              `${a.label} ${(v0 + a.ratio * dv).toFixed(precision)}`,
              line.color,
            ),
          );
        }
      });
      return figures as never;
    },
  });

  registerOverlay({
    name: 'gannSquare',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, coordinates, overlay }) =>
      gannGridFigures(chart, coordinates, overlay, 'gannSquare') as never,
  });

  registerOverlay({
    name: 'gannBox',
    onRightClick: preventOverlayRightClickDelete,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ chart, coordinates, overlay }) =>
      gannGridFigures(chart, coordinates, overlay, 'gannBox') as never,
  });
}

// ---- pattern batch (TV-only tools) ------------------------------------

/**
 * Pattern tools: 6 TV-only tools, all custom overlays (klinecharts
 * has no built-ins for them). Every one is a multi-point polyline
 * through its anchor points (pixel space) plus point labels drawn
 * with the registered 'textNoHit' figure (never hittable, no
 * background chip — the built-in 'text' figure paints the label
 * rect in the overlay's line colour, which is why Gann labels use
 * textNoHit too). Labels sit above local price highs and below
 * local price lows (pixel y grows downward), so they stay off the
 * line. The head-and-shoulders main polyline runs LS-H-RS only;
 * its neckline is a separate dashed segment through the last two
 * points. ABCD / XABCD likewise get a dashed AD / XD segment.
 * Options in extendData:
 *   patternShowLabels   -> point labels on/off (default true)
 *   patternShowNeckline -> the head-and-shoulders neckline
 *                          (default true)
 *   patternShowDashed   -> the AD / XD dashed line (default true)
 *   patternShowRatios   -> the XABCD retracement % labels at each
 *                          segment midpoint (default true)
 * All lines use the overlay's main line colour, so the floating
 * bar's colour pick applies directly. Partial coordinates (fewer
 * points than the tool takes) draw the polyline through the points
 * placed so far, so the in-progress preview works.
 */

/** The pattern family. */
export const PATTERN_TOOL_NAMES: ReadonlySet<string> = new Set([
  'headShoulders',
  'elliottImpulse',
  'elliottCorrection',
  'abcdPattern',
  'xabcdPattern',
  'threeDrives',
]);

export function isPatternTool(name: string): boolean {
  return PATTERN_TOOL_NAMES.has(name);
}

/** Point labels, parallel to the tool's points ('' = no label). */
export const PATTERN_POINT_LABELS: Record<string, string[]> = {
  headShoulders: ['LS', 'H', 'RS', '', ''],
  elliottImpulse: ['0', '1', '2', '3', '4', '5'],
  elliottCorrection: ['0', 'A', 'B', 'C'],
  abcdPattern: ['A', 'B', 'C', 'D'],
  xabcdPattern: ['X', 'A', 'B', 'C', 'D'],
  threeDrives: ['1', '', '2', '', '3', ''],
};

/** Points the main polyline runs through (headShoulders stops at
 *  RS; the last two points are the neckline, drawn separately). */
const PATTERN_MAIN_POINT_COUNT: Record<string, number> = {
  headShoulders: 3,
};

export interface PatternOptions {
  showLabels: boolean;
  showNeckline: boolean;
  showDashed: boolean;
  showRatios: boolean;
}

/** All pattern options from extendData, with defaults. */
export function patternOptionsOf(overlay: {
  extendData?: unknown;
}): PatternOptions {
  const ext = (overlay.extendData ?? {}) as Record<string, unknown>;
  return {
    showLabels: ext.patternShowLabels !== false,
    showNeckline: ext.patternShowNeckline !== false,
    showDashed: ext.patternShowDashed !== false,
    showRatios: ext.patternShowRatios !== false,
  };
}

type PatternPt = { x: number; y: number };

/** Whether the label for point i sits below it: below a local
 *  price low (pixel y larger than both neighbours), above
 *  otherwise. Endpoints compare against their single neighbour. */
function patternLabelBelow(
  coords: Array<PatternPt>,
  i: number,
): boolean {
  const y = coords[i].y;
  const prev = i > 0 ? coords[i - 1].y : null;
  const next = i < coords.length - 1 ? coords[i + 1].y : null;
  if (prev !== null && next !== null) return y > prev && y > next;
  const other = prev ?? next;
  if (other === null) return false;
  return y > other;
}

/** One non-hittable point label, offset off the point so it does
 *  not sit on the line. */
function patternPointLabel(
  p: PatternPt,
  text: string,
  color: string,
  below: boolean,
): Record<string, unknown> {
  return {
    type: 'textNoHit',
    attrs: [
      {
        x: p.x,
        y: below ? p.y + 8 : p.y - 8,
        text,
        baseline: below ? 'top' : 'bottom',
      },
    ],
    styles: { color, size: 12, weight: 'bold' },
  };
}

/** One retracement % label at a segment midpoint (XABCD): the
 *  segment's price move as a % of the previous leg's move. */
function patternRatioLabel(
  a: PatternPt,
  b: PatternPt,
  va: number,
  vb: number,
  prevLeg: number,
  color: string,
): Record<string, unknown> | null {
  if (prevLeg <= 0) return null;
  const pct = (Math.abs(vb - va) / prevLeg) * 100;
  if (!Number.isFinite(pct)) return null;
  return {
    type: 'textNoHit',
    attrs: [
      {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2 - 8,
        text: `${pct.toFixed(1)}%`,
        baseline: 'bottom',
      },
    ],
    styles: { color, size: 11 },
  };
}

/** All figures for one pattern overlay (shared by the 6 tools). */
function patternFigures(
  coordinates: Array<PatternPt>,
  overlay: Overlay,
  name: string,
): Array<Record<string, unknown>> {
  if (coordinates.length < 2) return [];
  const line = geomLineStyle(overlay);
  const styles = geomLineFigureStyles(line);
  const opts = patternOptionsOf(overlay);
  const labels = PATTERN_POINT_LABELS[name] ?? [];
  const figures: Array<Record<string, unknown>> = [];
  // Main polyline (headShoulders: LS-H-RS only).
  const mainCount = PATTERN_MAIN_POINT_COUNT[name] ?? coordinates.length;
  figures.push({
    type: 'line',
    attrs: { coordinates: coordinates.slice(0, mainCount) },
    styles,
  });
  // Dashed extra segment: neckline (headShoulders, points 4-5) or
  // AD (abcd, points 1-4) / XD (xabcd, points 1-5).
  const dashedStyles = geomLineFigureStyles({
    ...line,
    style: 'dashed',
    dashedValue: [4, 4],
  });
  if (name === 'headShoulders' && opts.showNeckline) {
    if (coordinates.length >= 5) {
      figures.push({
        type: 'line',
        attrs: { coordinates: [coordinates[3], coordinates[4]] },
        styles: dashedStyles,
      });
    }
  } else if (name === 'abcdPattern' && opts.showDashed) {
    if (coordinates.length >= 4) {
      figures.push({
        type: 'line',
        attrs: { coordinates: [coordinates[0], coordinates[3]] },
        styles: dashedStyles,
      });
    }
  } else if (name === 'xabcdPattern' && opts.showDashed) {
    if (coordinates.length >= 5) {
      figures.push({
        type: 'line',
        attrs: { coordinates: [coordinates[0], coordinates[4]] },
        styles: dashedStyles,
      });
    }
  }
  // Point labels.
  if (opts.showLabels) {
    coordinates.forEach((p, i) => {
      const text = labels[i];
      if (!text) return;
      figures.push(
        patternPointLabel(p, text, line.color, patternLabelBelow(coordinates, i)),
      );
    });
  }
  // XABCD retracement ratios at the AB / BC / CD midpoints.
  if (name === 'xabcdPattern' && opts.showRatios) {
    const vals = overlay.points.map((p) => p.value);
    if (vals.every((v): v is number => typeof v === 'number')) {
      const legs = [1, 2, 3].map((i) => Math.abs(vals[i] - vals[i - 1]));
      for (let i = 1; i <= 3; i++) {
        if (coordinates.length <= i) break;
        const label = patternRatioLabel(
          coordinates[i - 1],
          coordinates[i],
          vals[i - 1],
          vals[i],
          legs[i - 1],
          line.color,
        );
        if (label) figures.push(label);
      }
    }
  }
  return figures;
}

let patternRegistered = false;

/**
 * Register the 6 pattern overlays once per page load (see the
 * section header). headShoulders takes 5 clicks (totalStep 6),
 * elliottImpulse / threeDrives 6 clicks (totalStep 7),
 * elliottCorrection / abcdPattern 4 clicks (totalStep 5),
 * xabcdPattern 5 clicks (totalStep 6); double-click (or Esc, see
 * Chart.tsx) force-completes an in-progress overlay.
 */
export function registerPatternOverlays(): void {
  if (patternRegistered) return;
  patternRegistered = true;
  registerTextNoHitFigure();

  const defs: Array<{ name: string; totalStep: number }> = [
    { name: 'headShoulders', totalStep: 6 },
    { name: 'elliottImpulse', totalStep: 7 },
    { name: 'elliottCorrection', totalStep: 5 },
    { name: 'abcdPattern', totalStep: 5 },
    { name: 'xabcdPattern', totalStep: 6 },
    { name: 'threeDrives', totalStep: 7 },
  ];
  defs.forEach(({ name, totalStep }) => {
    registerOverlay({
      name,
      onRightClick: preventOverlayRightClickDelete,
      totalStep,
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: true,
      needDefaultYAxisFigure: true,
      createPointFigures: ({ coordinates, overlay }) =>
        patternFigures(coordinates, overlay, name) as never,
    });
  });
}
