/**
 * theme.ts — dark / light theme (Ryan 2026-12-10 23:43).
 *
 * Three preferences: 'system' (default — follow
 * prefers-color-scheme), 'dark' (the current all-black terminal),
 * 'light'. The preference persists in localStorage
 * (`ptt:theme-preference`, see lib/store.ts); the resolved theme
 * (dark | light) is what the UI actually renders. No preference
 * saved yet means 'system'.
 *
 * How the theme reaches the UI:
 * - App shell: the resolved theme is written to
 *   `document.documentElement` as `data-theme` (page.tsx effect;
 *   an inline script in layout.tsx sets it before first paint so
 *   a light user never flashes black). app/globals.css redefines
 *   the `--color-tv-*` tokens under `[data-theme='light']`, so
 *   every `tv-*` Tailwind utility flips automatically.
 * - Chart: the page derives an EFFECTIVE appearance from the saved
 *   appearance (applyThemeToAppearance) and passes that to Chart —
 *   the saved appearance is the dark palette, untouched, so
 *   switching back to dark restores it exactly. Structural colours
 *   (background / grid / axis / crosshair / separator) are
 *   theme-driven; candle colours, price line, area line and all
 *   toggles are the user's own and identical in both themes.
 *   Overlay figure colours that are light-on-dark literals in
 *   lib/chart-theme.ts (position entry line, text-annotation
 *   default) read the resolved theme through setOverlayTheme,
 *   called from Chart's appearance effect; control-point borders
 *   come from buildThemeChartStyles, merged into the same
 *   setStyles calls as the appearance styles.
 * - PEAK logo: the mark paints with currentColor only (see
 *   components/PeakLogo.tsx), so it follows the surrounding text
 *   colour — white on the dark status bar, dark on the light one.
 *   `--peak-logo-ink` (globals.css) is the explicit ink token for
 *   any place that sets the logo colour directly.
 *
 * Only a TYPE import from klinecharts, so this module is safe to
 * import from server-rendered code (page.tsx) — same rule as
 * lib/chart-appearance.ts.
 */

import type { DeepPartial, Styles } from 'klinecharts';
import type { AppearanceSettings } from './chart-appearance';

/** What the user chose: follow the OS, or force dark / light. */
export type ThemePreference = 'system' | 'dark' | 'light';

/** What the UI renders: dark or light. */
export type ResolvedTheme = 'dark' | 'light';

export const THEME_PREFERENCES: { value: ThemePreference; label: string }[] =
  [
    { value: 'system', label: '跟隨系統' },
    { value: 'dark', label: '深色' },
    { value: 'light', label: '淺色' },
  ];

/** Resolve a preference against the OS dark-mode flag. */
export function resolveTheme(
  preference: ThemePreference,
  systemDark: boolean,
): ResolvedTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

/** Clamp a loaded value to a valid preference; anything else (or
 *  nothing saved) means 'system'. */
export function normalizeThemePreference(v: unknown): ThemePreference {
  return v === 'dark' || v === 'light' || v === 'system' ? v : 'system';
}

/**
 * Light-theme structural chart colours (TradingView light
 * terminal): white background, light-grey grid / axis lines, the
 * same mid-grey axis text (#787b86 — readable on white) and
 * crosshair (#758696 — the touch-crosshair labels are white text
 * on this colour, so it must stay mid-grey, not pale). Candle
 * up/down, area line and price line are NOT here — they are the
 * user's own colours and work on both backgrounds.
 */
export const LIGHT_CHART_COLORS = {
  background: '#ffffff',
  gridColor: '#e5e7eb',
  axisTextColor: '#787b86',
  axisLineColor: '#d1d5db',
  crosshairColor: '#758696',
  separatorColor: '#e5e7eb',
} as const;

/**
 * Saved appearance -> effective appearance for `theme`. Dark returns
 * the saved appearance unchanged (the current look, byte for byte).
 * Light overrides only the six structural colours above; everything
 * else (candle colours, price line, toggles, watermark, font size,
 * y-axis type) passes through untouched.
 */
export function applyThemeToAppearance(
  base: AppearanceSettings,
  theme: ResolvedTheme,
): AppearanceSettings {
  if (theme === 'dark') return base;
  return {
    ...base,
    background: LIGHT_CHART_COLORS.background,
    gridColor: LIGHT_CHART_COLORS.gridColor,
    axisTextColor: LIGHT_CHART_COLORS.axisTextColor,
    axisLineColor: LIGHT_CHART_COLORS.axisLineColor,
    crosshairColor: LIGHT_CHART_COLORS.crosshairColor,
    separatorColor: LIGHT_CHART_COLORS.separatorColor,
  };
}

/**
 * Chart Styles that are theme-driven but NOT part of
 * AppearanceSettings (buildAppearanceStyles covers the rest):
 * overlay control-point borders — white on the dark chart, mid-grey
 * on the light one (a white ring is invisible on a white chart).
 * Both themes are spelled out explicitly: setStyles deep-merges, so
 * a light-only override would survive a switch back to dark.
 * Merged into the same setStyles calls as the appearance styles
 * (engine init + Chart's appearance effect).
 */
export function buildThemeChartStyles(
  theme: ResolvedTheme,
): DeepPartial<Styles> {
  const border = theme === 'light' ? '#9ca3af' : '#ffffff';
  return {
    overlay: {
      point: {
        borderColor: border,
        activeBorderColor: border,
      },
    },
  };
}
