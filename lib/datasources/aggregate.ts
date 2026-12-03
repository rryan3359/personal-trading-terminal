/**
 * Aggregation (Phase 2): daily (or finer) bars -> weekly / monthly bars.
 *
 * Rules (Ryan's Option A spec §5):
 * - Bucketing is by the EXCHANGE's timezone, never server UTC:
 *   US = America/New_York, TW = Asia/Taipei.
 * - Weeks start Monday 00:00 local (ISO week). Months start on the 1st
 *   00:00 local. (Binance native 1w is Monday 00:00 *UTC*; the aggregated
 *   week deliberately differs by the exchange offset — documented, not a bug.)
 * - OHLC: first Open, max High, min Low, last Close; Volume summed.
 * - Weeks/months with no bars produce NO bar (never zero-filled).
 * - An aggregated bar is `closed` only once its whole bucket has elapsed
 *   in the exchange timezone; the current week/month is forming.
 * - Adjusted and raw series are aggregated separately (never mixed) — the
 *   caller passes one series at a time.
 */

import type { Kline } from '../types';

export type AggregateTarget = '1w' | '1M';

/** Offset (local - UTC) in ms for `timeZone` at the given instant. */
function tzOffsetMs(timeZone: string, utcMs: number): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = fmt.formatToParts(new Date(utcMs));
  const v = (t: string): number => {
    const p = parts.find((x) => x.type === t);
    return p ? Number(p.value) : 0;
  };
  // Some ICU builds render midnight hour as '24' with hour12:false.
  let hour = v('hour');
  if (hour === 24) hour = 0;
  const asUTC = Date.UTC(v('year'), v('month') - 1, v('day'), hour, v('minute'), v('second'));
  return asUTC - Math.floor(utcMs / 1000) * 1000;
}

interface LocalDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

function localDateParts(timeZone: string, utcMs: number): LocalDate {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = fmt.formatToParts(new Date(utcMs));
  const v = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  return { year: v('year'), month: v('month'), day: v('day') };
}

/** UTC ms of a local midnight. Iterates once so DST transitions are exact. */
function utcMsFromLocalMidnight(timeZone: string, y: number, m: number, d: number): number {
  const guess = Date.UTC(y, m - 1, d);
  const off1 = tzOffsetMs(timeZone, guess);
  const c1 = guess - off1;
  const off2 = tzOffsetMs(timeZone, c1);
  return off2 === off1 ? c1 : guess - off2;
}

function addDays(date: LocalDate, days: number): LocalDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

/** Bucket start (UTC ms) of the week/month containing `timestampMs`. */
export function getBucketStart(
  timestampMs: number,
  target: AggregateTarget,
  timeZone: string,
): number {
  const local = localDateParts(timeZone, timestampMs);
  if (target === '1M') {
    return utcMsFromLocalMidnight(timeZone, local.year, local.month, 1);
  }
  // Monday-start week: 0=Sun..6=Sat in UTC-day terms of the local date.
  const dow = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
  const monday = addDays(local, -((dow + 6) % 7));
  return utcMsFromLocalMidnight(timeZone, monday.year, monday.month, monday.day);
}

/** Bucket end (UTC ms) = start of the next bucket. */
export function getBucketEnd(bucketStartMs: number, target: AggregateTarget, timeZone: string): number {
  const local = localDateParts(timeZone, bucketStartMs);
  if (target === '1M') {
    const next = local.month === 12
      ? { year: local.year + 1, month: 1, day: 1 }
      : { year: local.year, month: local.month + 1, day: 1 };
    return utcMsFromLocalMidnight(timeZone, next.year, next.month, next.day);
  }
  const nextMonday = addDays(local, 7);
  return utcMsFromLocalMidnight(timeZone, nextMonday.year, nextMonday.month, nextMonday.day);
}

interface Bucket {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  end: number;
}

/**
 * Aggregate bars into weekly or monthly bars. Input may be any interval
 * finer than the target (designed for daily -> weekly/monthly); output is
 * sorted oldest-first. Bars are grouped by bucket; the output bar's
 * timestamp is the bucket start (local midnight, as UTC ms).
 */
export function aggregateKlines(
  klines: Kline[],
  target: AggregateTarget,
  timeZone: string,
  nowMs: number = Date.now(),
): Kline[] {
  const sorted = [...klines].sort((a, b) => a.timestamp - b.timestamp);
  const buckets = new Map<number, Bucket>();
  for (const bar of sorted) {
    const start = getBucketStart(bar.timestamp, target, timeZone);
    const existing = buckets.get(start);
    if (existing) {
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      existing.volume += bar.volume;
    } else {
      buckets.set(start, {
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        end: getBucketEnd(start, target, timeZone),
      });
    }
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, b]) => ({
      timestamp: start,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
      closed: b.end <= nowMs,
    }));
}

/** Daily -> weekly, Monday-start weeks in the exchange timezone. */
export function aggregateDailyToWeekly(daily: Kline[], timeZone: string, nowMs?: number): Kline[] {
  return aggregateKlines(daily, '1w', timeZone, nowMs);
}

/** Daily -> monthly, calendar months in the exchange timezone. */
export function aggregateDailyToMonthly(daily: Kline[], timeZone: string, nowMs?: number): Kline[] {
  return aggregateKlines(daily, '1M', timeZone, nowMs);
}
