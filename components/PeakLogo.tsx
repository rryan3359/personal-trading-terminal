/**
 * PeakLogo.tsx — PEAK brand lockup (v2, Ryan 2026-12-10/11), STACKED
 * layout (Ryan 2026-12-11 02:27): the arc+mountain mark sits on TOP
 * and dominates, the geometric PEAK wordmark sits BELOW it, smaller
 * — like the PEAKFORGE STUDIO reference Ryan sent (big arc + three
 * peaks on top, bold condensed text underneath, no tagline).
 *
 * The first version was an INLINE horizontal lockup (small mark left
 * of the text); Ryan said the text was too big, the mark too small,
 * "看起來很廉價" (looks cheap). Proportions now follow the
 * reference: mark ink height : text ink height ≈ 3.74:1, the
 * PEAKFORGE STUDIO reference's true ratio (pixel analysis of the
 * reference image: mark 187px tall — arc apex to mountain base —
 * over text 50px tall; mark 289 wide, text 377 wide). No tagline,
 * no "FORGE STUDIO", no K-line / candlestick elements.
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
 * (desktop 16px, mobile 13px) and the whole lockup scales. The
 * mark SVG viewBox is cropped to its drawn content (ink top
 * y≈14.5, base y=27) so the flex column has no dead space at the
 * top; the wordmark viewBox is already tight.
 *
 * Arc geometry (2026-12-11, corrected — the earlier comment's
 * "arc top y=12" was wrong, and the stacked batch's 4.46 ratio
 * was computed from that false premise): the arc spans the
 * 28-unit chord x=2..30 at y=27 with radius 14.3, so its
 * sagitta is ≈11.4 and its centreline apex is y≈15.6 (ink top
 * y≈14.6 with the 2-unit stroke). Mark ink height is therefore
 * ≈12.5 units, giving an ink ratio ≈3.7 by canvas scan. A full
 * semicircle (r=14, apex y=13) would give an ink ratio ≈4.5
 * and overshoot the reference 3.74, so the radius is set by
 * the ratio target, not by the y=12 figure (an apex at y=12
 * would give ≈4.9). Ratio is measured by canvas ink scan, not
 * by box ratio: the mark box still carries a small margin, so
 * box ratio (≈ mark box / text box) reads slightly higher than
 * the ink ratio.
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

export default function PeakLogo({ className }: { className?: string }) {
  return (
    <span className={`inline-flex flex-col items-center ${className ?? ''}`}>
      <svg
        viewBox="0 14 32 13"
        fill="none"
        aria-hidden="true"
        data-testid="peak-logo-mark"
        className="h-auto w-[6.5em] shrink-0"
      >
        {/* Thick circular arc over the peaks (ends at the base line). */}
        <path
          d="M2 27 A 14.3 14.3 0 0 1 30 27"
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
