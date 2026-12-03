/**
 * Normalisation (Phase 2).
 *
 * Every provider payload becomes the unified `Kline` shape:
 * `{ timestamp (ms, candle OPEN time), open, high, low, close, volume }`,
 * oldest first, one bar per open time.
 *
 * Hard rules (Ryan's Option A spec §4 + §5):
 * - Invalid rows are DROPPED and counted, never zero-filled, never
 *   "repaired" by guessing a value. A price must be finite and > 0;
 *   high must be >= low; volume must be finite and >= 0.
 * - String numbers (TWSE/TPEx style, e.g. " 1,234.5 ") are trimmed and
 *   parsed; thousands separators are stripped. Anything unparsable drops.
 * - No-trade days whose OHLC is all 0 (FinMind) drop here via the > 0 rule.
 * - `closed` survives the pass when the source states it; Binance rows
 *   derive it from closeTime (see normalizeBinanceRows).
 */

import type { Kline } from '../types';

export interface NormalizeResult {
  klines: Kline[];
  /** Rows dropped as invalid (count only — values are never logged). */
  dropped: number;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/,/g, '');
    if (cleaned === '') return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toTimestamp(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const s = value.trim();
    // ISO 8601 / yyyy-MM-dd date strings (Fugle style).
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return ms;
    const n = Number(s.replace(/,/g, ''));
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  return null;
}

interface RawRow {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed?: boolean;
}

/** Parse one row in either positional-array or object form. Null = invalid. */
function parseRow(row: unknown): RawRow | null {
  let timestamp: number | null;
  let open: number | null;
  let high: number | null;
  let low: number | null;
  let close: number | null;
  let volume: number | null;
  let closed: boolean | undefined;

  if (Array.isArray(row)) {
    // Binance positional form:
    // [ openTime, open, high, low, close, volume, closeTime, ... ]
    if (row.length < 6) return null;
    timestamp = toTimestamp(row[0]);
    open = toNumber(row[1]);
    high = toNumber(row[2]);
    low = toNumber(row[3]);
    close = toNumber(row[4]);
    volume = toNumber(row[5]);
    // closeTime (index 6) marks the bar closed once it has passed.
    if (typeof row[6] === 'number' && Number.isFinite(row[6])) {
      closed = row[6] < Date.now();
    }
  } else if (row !== null && typeof row === 'object') {
    const o = row as Record<string, unknown>;
    const tsRaw = o.timestamp ?? o.time ?? o.openTime ?? o.date;
    timestamp = toTimestamp(tsRaw);
    open = toNumber(o.open);
    high = toNumber(o.high);
    low = toNumber(o.low);
    close = toNumber(o.close);
    volume = toNumber(o.volume);
    if (typeof o.closed === 'boolean') closed = o.closed;
  } else {
    return null;
  }

  if (
    timestamp === null ||
    open === null ||
    high === null ||
    low === null ||
    close === null ||
    volume === null
  ) {
    return null;
  }
  // Prices must be positive; high >= low; volume must not be negative.
  // (All-zero OHLC rows — FinMind no-trade days — drop via the > 0 rule.)
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0) return null;
  if (high < low) return null;
  if (volume < 0) return null;

  return { timestamp, open, high, low, close, volume, closed };
}

/**
 * Normalise an array of raw provider rows into unified, validated Klines.
 * Output is sorted oldest-first with duplicate open times removed
 * (last occurrence wins).
 */
export function normalizeKlines(rows: unknown[]): NormalizeResult {
  const byTimestamp = new Map<number, Kline>();
  let dropped = 0;
  for (const row of rows) {
    const parsed = parseRow(row);
    if (parsed === null) {
      dropped += 1;
      continue;
    }
    byTimestamp.set(parsed.timestamp, {
      timestamp: parsed.timestamp,
      open: parsed.open,
      high: parsed.high,
      low: parsed.low,
      close: parsed.close,
      volume: parsed.volume,
      ...(parsed.closed !== undefined ? { closed: parsed.closed } : {}),
    });
  }
  const klines = [...byTimestamp.values()].sort((a, b) => a.timestamp - b.timestamp);
  return { klines, dropped };
}

/**
 * Binance fast path: positional rows only, deriving `closed` from the
 * closeTime column (index 6). Values are identical to parsing the same
 * rows with `normalizeKlines` — this is the same code path, not a second
 * implementation (it delegates to the same row parser via normalizeKlines
 * and only exists so the adapter's intent is explicit).
 */
export function normalizeBinanceRows(rows: unknown[]): NormalizeResult {
  return normalizeKlines(rows);
}

/** Final safety net: true only if the bars are sorted, finite and sane. */
export function validateKlines(klines: Kline[]): { valid: boolean; problems: string[] } {
  const problems: string[] = [];
  for (let i = 0; i < klines.length; i += 1) {
    const k = klines[i];
    if (!Number.isInteger(k.timestamp) || k.timestamp <= 0) {
      problems.push(`bar ${i}: bad timestamp`);
    }
    for (const f of ['open', 'high', 'low', 'close', 'volume'] as const) {
      if (!Number.isFinite(k[f])) problems.push(`bar ${i}: ${f} not finite`);
    }
    if (k.open <= 0 || k.high <= 0 || k.low <= 0 || k.close <= 0) {
      problems.push(`bar ${i}: non-positive price`);
    }
    if (k.high < k.low) problems.push(`bar ${i}: high < low`);
    if (k.volume < 0) problems.push(`bar ${i}: negative volume`);
    if (i > 0 && k.timestamp <= klines[i - 1].timestamp) {
      problems.push(`bar ${i}: not strictly increasing`);
    }
  }
  return { valid: problems.length === 0, problems };
}
