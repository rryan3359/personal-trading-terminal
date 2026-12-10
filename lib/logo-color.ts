/**
 * logo-color.ts — pick a logo ink colour for a given background.
 *
 * The PEAK mark paints with `currentColor` only (see
 * components/PeakLogo.tsx) — no ink is hardcoded in the SVG. The
 * caller derives the colour from the background the logo actually
 * sits on, so the logo is white on dark surfaces and black on light
 * ones (Ryan 2026-12-10: "LOGO 要跟著底色走").
 *
 * The decision is WCAG relative luminance (sRGB): backgrounds with
 * luminance above 0.179 get black ink, below it white ink. The
 * threshold is the point where black and white text have equal
 * contrast against the background.
 */

/** Relative luminance of an sRGB colour, 0 (black) to 1 (white). */
function relativeLuminance(r: number, g: number, b: number): number {
  const linear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/**
 * Parse a `#rgb` / `#rrggbb` hex colour. Returns null for anything
 * else (named colours, rgb(), malformed input).
 */
export function parseHexColor(
  hex: string,
): { r: number; g: number; b: number; a?: number } | null {
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const h = m[1];
  if (h.length === 3) {
    return {
      r: parseInt(h[0] + h[0], 16),
      g: parseInt(h[1] + h[1], 16),
      b: parseInt(h[2] + h[2], 16),
    };
  }
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

/**
 * Ink colour for the PEAK logo on `background`: `'#ffffff'` on dark
 * backgrounds, `'#000000'` on light ones. `background` may be a
 * `#rgb` / `#rrggbb` hex string or a CSS `rgb()` / `rgba()` colour
 * (what `getComputedStyle` returns). Fully transparent or
 * unparseable input falls back to white — the terminal is dark by
 * default, so white stays legible.
 */
export function logoColorForBackground(
  background: string,
): '#ffffff' | '#000000' {
  const rgb = parseHexColor(background) ?? parseRgbColor(background);
  if (!rgb) return '#ffffff';
  if (rgb.a !== undefined && rgb.a < 0.5) return '#ffffff';
  return relativeLuminance(rgb.r, rgb.g, rgb.b) > 0.179
    ? '#000000'
    : '#ffffff';
}

/**
 * Parse a CSS `rgb()` / `rgba()` colour. Returns null for anything
 * else. The alpha channel (when present) is kept so the caller can
 * decide what a mostly-transparent background means.
 */
export function parseRgbColor(
  css: string,
): { r: number; g: number; b: number; a?: number } | null {
  const m =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9]*\.?[0-9]+)\s*)?\)$/.exec(
      css.trim(),
    );
  if (!m) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  if (r > 255 || g > 255 || b > 255) return null;
  return m[4] === undefined
    ? { r, g, b }
    : { r, g, b, a: Number(m[4]) };
}
