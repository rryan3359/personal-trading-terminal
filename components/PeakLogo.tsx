/**
 * PeakLogo.tsx — PEAK brand lockup (v2, Ryan 2026-12-10/11), STACKED
 * layout (Ryan 2026-12-11 02:27): the arc+mountain mark sits on TOP
 * and dominates, the geometric PEAK wordmark sits BELOW it, smaller
 * — like the PEAKFORGE reference Ryan sent (big arc + three peaks
 * on top, bold condensed text underneath, no tagline).
 *
 * REFERENCE (authoritative): the ORIGINAL PEAKFORGE logo Ryan first
 * sent in the logo side chat, ~/workspace/user/media_library/image/
 * image-b69d9e51.png (594x510). It is NOT the JPEG Ryan sent on
 * 2026-12-11 10:32 — that JPEG is QQ's earlier modified v1 design
 * output from the side chat, and Ryan corrected this on 2026-12-11
 * 10:38. The JPEG is only a secondary check, never ground truth.
 *
 * Reference measurements (pixel analysis of image-b69d9e51.png,
 * 2026-12-11, this batch — supersedes the brief's guessed numbers):
 * - Mark (arc+peaks): 289 wide x 187 tall (arc apex y=119 to
 *   mountain base y=306), aspect 1.545. Text "PEAKFORGE STUDIO":
 *   377 wide x 50 tall. Mark height : text height = 3.74.
 *   Mark width : full-text width = 0.767; mark width : "PEAK"
 *   letters alone (118 wide) = 2.45.
 * - Arc: OUTER edge is a true circle — least-squares fit to the
 *   topmost ink per column: centre (289.0, 263.4), R=144.3,
 *   residual rms 0.24px (n=289). Arc tips at (154, 310.5) and
 *   (424, 310.5): chord 270.5, sagitta 191.5, sagitta/chord =
 *   0.708 (brief guessed 0.65 — the real arc is even deeper).
 *   The chord sits 47.1px BELOW the centre, so the arc spans
 *   218 deg — a MAJOR arc, deeper than a semicircle. Stroke
 *   ~13px at the apex (13/289 = 0.045 of mark width).
 * - Mountains (ONE connected silhouette, marching-squares trace
 *   of image-b69d9e51.png with the arc masked out; the earlier
 *   "three separate triangles" reading was wrong — arc-masked
 *   the mountains are a single component, 8383px, x 153..425,
 *   y 200..307):
 *   top edge: left tip (205, 251.5), valley (227, 272.5),
 *   centre tip (288, 208.5), valley (351, 272.5), right tip
 *   (373, 251.5); slopes straight. Valleys are V-notches that
 *   do NOT reach the base. Bottom edge (jagged): corners
 *   (162, 306.5)/(414, 303.5) where the mass meets the arc,
 *   two downward spikes at (245, 303.5) and (379, 301.5),
 *   centre bottom raised to (268, 254.5)/(288, 272.5).
 *   Mountain base is ~5px above the arc tips.
 * - CAUTION (earlier mis-measurement): the mark component's raw
 *   bbox is 289x243 because the arc tip touches the "E" stem of
 *   the text, merging it into the component (ink to y=361). The
 *   true mark height is 187 (apex to mountain base), not 243.
 *
 * WHY THE OLD MARK LOOKED WRONG (937a3ace): it matched only the
 * ink ratio 3.74. Its arc was a shallow cap (sagitta/chord 0.41,
 * 11.4/28, minor arc ~100 deg) versus the reference's deep dome
 * (0.708, major arc 218 deg); its mark aspect was 2.46 versus
 * 1.545; and it was wider than the text (1.03x) versus the
 * reference mark being narrower than the text block (0.77x).
 * This redraw fixes the SHAPE: major arc, aspect 1.55, bold
 * mountains, mark narrower than the text.
 *
 * TRADE-OFF (stated, not silently picked): the site's wordmark is
 * the traced v2 geometric PEAK (viewBox 389x43, aspect 9.05) —
 * far wider than the reference's condensed "PEAK" (118x50,
 * aspect 2.36) or its full text (377x50, aspect 7.54). So the
 * three reference ratios cannot all hold at once: matching mark
 * aspect (1.55) + mark:text-height (3.74) forces mark:text-width
 * = 0.61, below the reference's 0.77 (vs full text) and far below
 * 2.45 (vs "PEAK" alone — unreachable, it would need a 15.5em
 * mark). This batch matches aspect + height ratio and accepts
 * 0.61; a wider mark would need a taller mark (ink ratio ~4.5)
 * or a flatter mark (aspect ~1.9). Ryan to decide if he wants
 * that instead.
 *
 * New SVG geometry (chord C=28 at y=27, scale 28/270.5):
 * - Arc centreline: R = (S^2 + (C/2)^2) / (2S) with S = 0.708*28
 *   = 19.82 -> R = 14.85, centre (16, 22.03), apex y = 7.18.
 *   Path "M2 27 A 14.85 14.85 0 1 1 30 27" (large-arc=1,
 *   sweep=1: the 218 deg major arc over the top).
 *   Stroke 1.4 (= 0.045 * 31.1 mark width, as in the reference).
 * - Mountains (traced silhouette, same scale): one connected
 *   path, 18 vertices — top edge (3.06,25.35) left slope base,
 *   (7.30,20.90) left tip, (9.58,23.07) valley, (15.90,16.44)
 *   centre tip, (22.42,23.07) valley, (24.70,20.90) right tip,
 *   (28.94,25.35) right slope base; bottom edge (28.94,26.28)
 *   corner, (25.42,23.79), (24.02,24.47), (25.32,26.07) spike,
 *   (17.24,22.14), (15.90,23.07), (13.83,21.21), (10.36,24.36),
 *   (11.45,26.28) spike, (6.79,24.31), (2.85,26.59) corner.
 *   Mountain bbox 26.09 x 10.14 units, inside the arc's
 *   31.1 x 20.78 ink — mark aspect and ink ratio unchanged.
 * - viewBox "0 6 32 22" (ink x 0.45..31.55, y 6.48..27.26).
 *   Mark ink 31.1 x 20.78 units, aspect 1.50 (measured by
 *   canvas ink scan; the first draft of this comment used
 *   19.95, the sagitta, by mistake — the ink height is the full
 *   apex-to-tip extent, 20.78).
 * - Mark width w-[3.92em] (was 6.5em): ink height = 20.78/32 *
 *   3.92 = 2.55em; wordmark ink height = 42/43 * 0.7 = 0.684em;
 *   ink ratio = 2.55/0.684 = 3.74. Lockup footprint stays
 *   ~101x61px desktop (was 104x58), 82x50px mobile.
 *
 * Font note (2026-12-11): the wordmark is NOT a font. The status
 * bar rendered "PEAK" as plain HTML text in a generic sans-serif,
 * which is why it never matched the v2 geometric lettering Ryan
 * approved. There is no licensed font file for this custom
 * lettering, so the four letters are traced outlines of the
 * approved v2 artwork (marching-squares trace of the reference,
 * Douglas-Peucker simplified, IoU 0.89–0.95 per letter) — the
 * lockup renders identically everywhere with no font dependency.
 * Do not swap in a look-alike font without Ryan deciding it.
 *
 * The SVG paints with `currentColor` only — no ink colour is
 * hardcoded here. The parent sets the colour (the chart overlay
 * uses the --peak-logo-ink token), so the lockup is white on dark
 * surfaces and black on light ones.
 *
 * Sizing is em-based: the overlay wrapper sets the font-size
 * (desktop 16px, mobile 13px) and the whole lockup scales.
 */

const WORDMARK_D =
  // P — top bar with slanted right edge, mid bar slanting back.
  'M78.5 43 L76.5 48 L67 54.5 L26 54.5 L25.5 69 L15.5 69 L15.5 46 L17 44.5 ' +
  'L67 44.5 L68.5 43 L67 36.5 L16 36.5 L16 27.5 L70 27.5 L76.5 33 Z ' +
  // E — three horizontal bars only, no vertical stem; mid bar shorter.
  'M181.5 36 L125 36.5 L124.5 28 L181 27.5 Z ' +
  'M177.5 52 L125 52.5 L124.5 45 L177 44.5 Z ' +
  'M181.5 69 L125 69.5 L124.5 62 L126 60.5 L181 60.5 Z ' +
  // A — peak / Λ, hollow centre open at the base.
  'M299 69.5 L288 69.5 L263 40.5 L238 69.5 L225.5 69 L258.5 31 L264 27.5 ' +
  'L298.5 67 Z ' +
  // K — left stem, upper diagonal down-left to the junction, lower
  // diagonal down-right to the base.
  'M403.5 69 L387 69.5 L358 52.5 L357.5 69 L348 69.5 L347.5 28 L357.5 28 ' +
  'L356.5 34 L357.5 43 L359 43.5 L387 27.5 L403 27.5 L369.5 48 Z';

// Mountains as ONE connected silhouette traced from the reference
// (marching squares on image-b69d9e51.png, arc masked out,
// Douglas-Peucker tol 2px, mapped into mark space at 28/270.5):
// a jagged range, centre peak tallest, valleys V-notches that do
// NOT reach the base, bottom edge jagged with two downward spikes
// (ref (245,303.5) and (379,301.5)) and a raised centre. The
// previous batch's "three separate triangles with white gaps" was
// WRONG — the reference mountains are one connected component
// (arc masked out: 1 component, 8383px, x 153..425, y 200..307);
// the per-column white gaps it saw are the notches between the
// upper mass and the lower spikes, connected around the spike
// bases. See the header comment for the measurements.
const MOUNTAINS_D =
  'M3.06 25.35 L7.30 20.90 L9.58 23.07 L15.90 16.44 L22.42 23.07 ' +
  'L24.70 20.90 L28.94 25.35 L28.94 26.28 L25.42 23.79 L24.02 24.47 ' +
  'L25.32 26.07 L17.24 22.14 L15.90 23.07 L13.83 21.21 L10.36 24.36 ' +
  'L11.45 26.28 L6.79 24.31 L2.85 26.59 Z';

export default function PeakLogo({ className }: { className?: string }) {
  return (
    <span className={`inline-flex flex-col items-center ${className ?? ''}`}>
      <svg
        viewBox="0 6 32 22"
        fill="none"
        aria-hidden="true"
        data-testid="peak-logo-mark"
        className="h-auto w-[3.92em] shrink-0"
      >
        {/* Deep major arc over the peaks (218 deg, sagitta/chord
            0.708 — deeper than a semicircle, as in the reference).
            Ends at the base line, just outside the mountain base. */}
        <path
          d="M2 27 A 14.85 14.85 0 1 1 30 27"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="butt"
        />
        {/* One connected mountain range (traced from the
            reference): centre peak tallest, valleys V-notches
            that stop short of the base, jagged bottom edge
            with two downward spikes. Peaks stop clear of the
            arc; the mass meets the arc at the bottom corners. */}
        <path d={MOUNTAINS_D} fill="currentColor" fillRule="evenodd" />
      </svg>
      <svg
        viewBox="15 27 389 43"
        fill="currentColor"
        aria-hidden="true"
        data-testid="peak-logo-wordmark"
        className="mt-[0.3em] h-[0.7em] w-auto shrink-0"
      >
        <path d={WORDMARK_D} fillRule="evenodd" />
      </svg>
    </span>
  );
}
