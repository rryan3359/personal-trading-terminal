/**
 * PeakLogo.tsx — PEAK brand mark (v2, Ryan 2026-12-10): bold mountain
 * peaks under a thick circular arc, recreated as a clean inline SVG
 * from the approved logo (no raster image, no tagline, no K-line /
 * candlestick elements).
 *
 * The SVG paints with `currentColor` only — no ink colour is
 * hardcoded here. The parent sets the colour from the background the
 * logo sits on (StatusBar derives it via logoColorForBackground in
 * lib/logo-color.ts), so the mark is white on dark surfaces and
 * black on light ones.
 */

export default function PeakLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-testid="peak-logo-mark"
      className={className}
    >
      {/* Thick circular arc over the peaks (ends at the base line). */}
      <path
        d="M2 27 A 15 15 0 0 1 30 27"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="butt"
      />
      {/* Three peaks with deep valleys so each peak reads separately:
          left, centre (tallest), right. The range sits well inside
          the arc — peaks stop clear of it, and the arc ends land
          outside the mountain base, so the two never merge into a
          blob. Valleys stop short of the base line. */}
      <path
        d="M6 27 L11 20 L14 24.5 L18 17 L22 24.5 L25 20.5 L26 27 Z"
        fill="currentColor"
      />
    </svg>
  );
}
