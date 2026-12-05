/**
 * lib/replay-format.ts — K-line replay time formatting (single source).
 *
 * Moved from components/MobileReplayBar.tsx (2026-12-05 replay-line-tv):
 * the engine needs the same `重播：週五 2026-12-04 20:05` string for
 * the blue start-time label on the replay line, and the mobile bar
 * shows it for the current replay bar. One formatter, no drift.
 */

/** `重播：週五 2026-12-04 13:30` (TV format, browser local time —
 *  same as the chart's time axis). */
const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];

export function formatReplayTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `重播：${WEEKDAYS[d.getDay()]} ${d.getFullYear()}-${pad(
    d.getMonth() + 1,
  )}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
