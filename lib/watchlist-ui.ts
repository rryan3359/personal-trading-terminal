/**
 * Shared watchlist row visuals (Watchlist + AddSymbolDialog).
 *
 * TV-style row icon: a fixed background colour hashed from the code
 * (no external logos), with the code's first letter on top. (Moved
 * here from Watchlist.tsx so the dialog can share it.)
 */

const ICON_COLORS = [
  '#2962ff',
  '#089981',
  '#f23645',
  '#ff9800',
  '#7e57c2',
  '#00acc1',
  '#8d6e63',
  '#5c6bc0',
];

export function iconColorFor(code: string): string {
  let h = 0;
  for (const ch of code) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return ICON_COLORS[h % ICON_COLORS.length];
}
