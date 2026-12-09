/**
 * lib/touch-crosshair.ts — app-owned touch crosshair.
 * (2026-12-09, Ryan: "為啥手機板不能像這樣" — desktop video shows
 * the crosshair smoothly following the mouse; on mobile it froze.)
 *
 * Why this exists: klinecharts 10.1.1 has no public API to set the
 * crosshair position. On touch devices there is no hover, so the
 * built-in crosshair only appears on tap and freezes there; while
 * drawing, the second point is a blind spot (the finger covers the
 * target and nothing follows it). This controller draws the app's
 * own crosshair in an overlay layer on top of the chart container:
 * vertical + horizontal lines at the finger, a price label on the
 * y-axis, and a time label on the x-axis.
 *
 * The aim point IS the finger position (no offset), so a tap places
 * a drawing point exactly where the crosshair shows.
 *
 * (2026-12-09: the 2x magnifier circle above the finger was
 * removed at Ryan's request — he found the big white circle
 * distracting. Crosshair + labels stay.)
 *
 * The controller owns its DOM (created once, appended to the chart
 * wrapper) and updates it imperatively — no React state per move,
 * so it follows the finger at input rate. Nothing here reads React
 * state; all inputs arrive through the deps getters.
 *
 * While the touch crosshair is visible the built-in crosshair is
 * hidden (chart.setStyles crosshair.show false — a deep merge, so
 * line colours survive) so the chart never shows two crosshairs;
 * it is restored on hide/dispose.
 */
import type { Chart, KLineData } from 'klinecharts';
import { formatPrice } from '@/lib/format';

/** Aim point resolved from a touch position (container-relative). */
export interface TouchAimPoint {
  /** Container-relative CSS px of the aim point (clamped to pane). */
  x: number;
  y: number;
  /** Candle timestamp under the aim point (bar-snapped). */
  timestamp: number;
  /** Price at the aim point. */
  value: number;
  /** Data index of the candle under the aim point, or -1. */
  dataIndex: number;
  /** Candle under the aim point, or null when off the data. */
  kline: KLineData | null;
}

export interface TouchCrosshairDeps {
  getChart: () => Chart | null;
  getWrapper: () => HTMLElement | null;
  getContainer: () => HTMLElement | null;
  /** Crosshair line colour (appearance.crosshairColor). */
  lineColor: () => string;
  /** Time label text for a candle timestamp. */
  formatTime: (timestamp: number) => string;
}

export interface TouchCrosshair {
  /**
   * Show the crosshair at a client point and keep it following
   * later calls. Returns the resolved aim point, or null when the
   * point converts to nothing (off the chart).
   */
  move(clientX: number, clientY: number): TouchAimPoint | null;
  /** Hide the overlay and restore the built-in crosshair. */
  hide(): void;
  /** Whether the overlay is currently visible. */
  isVisible(): boolean;
  /**
   * Last client point the crosshair was shown at (tap-to-place
   * keeps it there after the finger lifts), or null when it never
   * moved. Used to re-show it at the same spot when a tool is
   * armed.
   */
  getLastClientPoint(): { x: number; y: number } | null;
  /** Last resolved aim point, or null when it never moved. */
  getLastAim(): TouchAimPoint | null;
  /** Hide, restore the built-in crosshair, remove the overlay. */
  dispose(): void;
}

/** Label height in CSS px (price / time tags). */
const LABEL_H = 18;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  styles: Partial<CSSStyleDeclaration>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node.style, styles);
  return node;
}

export function createTouchCrosshair(
  deps: TouchCrosshairDeps,
): TouchCrosshair {
  const wrapper = deps.getWrapper();

  // ---- overlay DOM (built once, pointer-events-none throughout) ----
  const root = el('div', {
    position: 'absolute',
    inset: '0px',
    pointerEvents: 'none',
    zIndex: '20',
    display: 'none',
    overflow: 'hidden',
  });
  root.setAttribute('data-testid', 'touch-crosshair');
  root.setAttribute('aria-hidden', 'true');

  const vline = el('div', {
    position: 'absolute',
    width: '1px',
    top: '0px',
    height: '100%',
    transform: 'translateX(-0.5px)',
  });
  vline.setAttribute('data-testid', 'touch-crosshair-vline');
  const hline = el('div', {
    position: 'absolute',
    height: '1px',
    left: '0px',
    width: '100%',
    transform: 'translateY(-0.5px)',
  });
  hline.setAttribute('data-testid', 'touch-crosshair-hline');
  const priceLabel = el('div', {
    position: 'absolute',
    height: `${LABEL_H}px`,
    lineHeight: `${LABEL_H}px`,
    fontSize: '11px',
    fontWeight: '600',
    textAlign: 'center',
    color: '#ffffff',
    borderRadius: '3px',
    padding: '0 2px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
  });
  priceLabel.setAttribute('data-testid', 'touch-crosshair-price');
  const timeLabel = el('div', {
    position: 'absolute',
    height: `${LABEL_H}px`,
    lineHeight: `${LABEL_H}px`,
    fontSize: '11px',
    fontWeight: '600',
    textAlign: 'center',
    color: '#ffffff',
    borderRadius: '3px',
    padding: '0 6px',
    whiteSpace: 'nowrap',
    transform: 'translateX(-50%)',
  });
  timeLabel.setAttribute('data-testid', 'touch-crosshair-time');
  root.appendChild(vline);
  root.appendChild(hline);
  root.appendChild(priceLabel);
  root.appendChild(timeLabel);
  if (wrapper) wrapper.appendChild(root);

  let visible = false;
  let disposed = false;
  let builtinHidden = false;
  // TV tap-to-place (2026-12-09): the crosshair stays where the
  // finger left it while a tool is armed, so the last point is
  // remembered for re-showing (tool arm) and for aiming the next
  // tap. Updated on every successful move; never cleared on hide.
  let lastClient: { x: number; y: number } | null = null;
  let lastAim: TouchAimPoint | null = null;

  const applyLineColor = (): void => {
    const c = deps.lineColor();
    vline.style.backgroundColor = c;
    hline.style.backgroundColor = c;
    priceLabel.style.backgroundColor = c;
    timeLabel.style.backgroundColor = c;
  };

  const hideBuiltin = (): void => {
    if (builtinHidden) return;
    const chart = deps.getChart();
    if (!chart) return;
    try {
      // setStyles deep-merges: only `show` flips, line colours
      // and text styles survive (verified in index.esm.js).
      chart.setStyles({ crosshair: { show: false } });
      builtinHidden = true;
    } catch {
      // Chart disposed mid-gesture: nothing to hide.
    }
  };

  const restoreBuiltin = (): void => {
    if (!builtinHidden) return;
    builtinHidden = false;
    const chart = deps.getChart();
    if (!chart) return;
    try {
      chart.setStyles({ crosshair: { show: true } });
    } catch {
      // Chart disposed mid-gesture: nothing to restore.
    }
  };

  const move: TouchCrosshair['move'] = (clientX, clientY) => {
    if (disposed) return null;
    const chart = deps.getChart();
    const container = deps.getContainer();
    const wrapEl = deps.getWrapper();
    if (!chart || !container || !wrapEl) return null;
    const rect = container.getBoundingClientRect();
    const wrapRect = wrapEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ox = rect.left - wrapRect.left;
    const oy = rect.top - wrapRect.top;
    // Main pane (excludes the y-axis strip on the right and the
    // x-axis strip at the bottom); fall back to the full container
    // when the chart is not ready.
    const main = chart.getSize('candle_pane', 'main') ?? {
      left: 0,
      top: 0,
      width: rect.width,
      height: rect.height,
    };
    const px = clamp(
      clientX - rect.left,
      main.left,
      main.left + main.width,
    );
    const py = clamp(
      clientY - rect.top,
      main.top,
      main.top + main.height,
    );
    const raw = chart.convertFromPixel([{ x: px, y: py }]);
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (
      typeof first?.timestamp !== 'number' ||
      typeof first?.value !== 'number'
    ) {
      return null;
    }
    const list = chart.getDataList();
    const idx = first.dataIndex;
    const kline =
      idx !== undefined && idx >= 0 && idx < list.length
        ? list[idx]
        : null;
    const timestamp = kline ? kline.timestamp : first.timestamp;
    const aim: TouchAimPoint = {
      x: px,
      y: py,
      timestamp,
      value: first.value,
      dataIndex: idx ?? -1,
      kline,
    };
    lastClient = { x: clientX, y: clientY };
    lastAim = aim;

    const wasVisible = visible;
    visible = true;
    applyLineColor();
    root.style.display = 'block';
    if (!wasVisible) {
      hideBuiltin();
    }

    // Lines span the pane only (like the built-in crosshair).
    vline.style.left = `${ox + px}px`;
    vline.style.top = `${oy + main.top}px`;
    vline.style.height = `${main.height}px`;
    hline.style.top = `${oy + py}px`;
    hline.style.left = `${ox + main.left}px`;
    hline.style.width = `${main.width}px`;
    // Price tag in the y-axis strip, time tag in the x-axis strip.
    const axisX = ox + main.left + main.width;
    priceLabel.style.left = `${axisX}px`;
    priceLabel.style.top = `${oy + py - LABEL_H / 2}px`;
    priceLabel.style.width = `${Math.max(0, rect.width - (main.left + main.width))}px`;
    priceLabel.textContent = formatPrice(first.value);
    const timeX = clamp(px, 40, rect.width - 40);
    timeLabel.style.left = `${ox + timeX}px`;
    timeLabel.style.top = `${oy + main.top + main.height}px`;
    timeLabel.textContent = deps.formatTime(timestamp);

    return aim;
  };

  const hide: TouchCrosshair['hide'] = () => {
    if (disposed) return;
    visible = false;
    root.style.display = 'none';
    restoreBuiltin();
  };

  return {
    move,
    hide,
    isVisible: () => visible,
    getLastClientPoint: () => lastClient,
    getLastAim: () => lastAim,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      hide();
      root.remove();
    },
  };
}
