/**
 * History store (Phase 2): interface + in-memory implementation ONLY.
 *
 * No database is added in this phase (adding Postgres/KV would be a core
 * architecture change needing Ryan's approval — research §5). This module
 * defines the storage contract so Phase 3/4 can add a durable backend
 * without touching callers, and provides an in-memory implementation for
 * the hot path (recent series held in process memory).
 *
 * TERMS GATE (the point of this file): `put` refuses any provider whose
 * terms do not permit storage. Default-deny — unknown providers are
 * 'unverified' and refused. Current verdicts (Phase 0, 2026-12-03):
 * - binance: 'allowed' (public market-data endpoint, no key; in-memory
 *   transient holding for our own personal-use terminal).
 * - tiingo: 'forbidden' — VERIFIED, ToS §1.6(a) bans Starter writing to
 *   any persistent storage. The store must refuse Tiingo bars even if a
 *   Tiingo adapter exists one day.
 * - alpaca / massive / fugle / finmind: 'unverified' — no confirmed
 *   storage permission yet (Phase 0); refused until confirmed.
 *
 * Durable (cross-restart) persistence permission must be re-confirmed
 * per provider before any durable backend is added in Phase 4.
 */

import type { Kline, Market } from '../types';
import type { Interval } from '../types';

export type PersistenceVerdict = 'allowed' | 'forbidden' | 'unverified';

export const PERSISTENCE_POLICY: Record<string, PersistenceVerdict> = {
  binance: 'allowed',
  tiingo: 'forbidden',
  alpaca: 'unverified',
  massive: 'unverified',
  fugle: 'unverified',
  finmind: 'unverified',
  // Yahoo: no terms check confirms storage, and its terms prohibit
  // automated collection/redistribution — the store must refuse.
  // Private single-user use + Ryan's explicit risk acceptance covers
  // display, not persistence.
  yahoo: 'unverified',
};

export function persistenceVerdict(providerId: string): PersistenceVerdict {
  return PERSISTENCE_POLICY[providerId] ?? 'unverified';
}

export interface StoredSeries {
  symbol: string;
  market: Market;
  interval: Interval;
  adjusted: boolean;
  /** Provider id the bars came from (drives the terms gate). */
  source: string;
  updatedAt: number;
  klines: Kline[];
}

export interface HistoryStore {
  /** Terms gate: may this provider's bars be stored at all? */
  isPersistenceAllowed(providerId: string): boolean;
  get(symbol: string, market: Market, interval: Interval, adjusted: boolean): Promise<StoredSeries | null>;
  getRange(
    symbol: string,
    market: Market,
    interval: Interval,
    adjusted: boolean,
    fromMs: number,
    toMs: number,
  ): Promise<Kline[]>;
  /** Upsert by open time (a forming bar overwrites itself on update). */
  put(series: StoredSeries): Promise<void>;
  remove(symbol: string, market: Market, interval: Interval, adjusted: boolean): Promise<void>;
}

function seriesKey(symbol: string, market: Market, interval: Interval, adjusted: boolean): string {
  return `${market}|${symbol}|${interval}|${adjusted ? 'adj' : 'raw'}`;
}

/** In-memory implementation. Process-local; lost on restart by design. */
export class InMemoryHistoryStore implements HistoryStore {
  private readonly series = new Map<string, StoredSeries>();

  isPersistenceAllowed(providerId: string): boolean {
    return persistenceVerdict(providerId) === 'allowed';
  }

  async get(
    symbol: string,
    market: Market,
    interval: Interval,
    adjusted: boolean,
  ): Promise<StoredSeries | null> {
    return this.series.get(seriesKey(symbol, market, interval, adjusted)) ?? null;
  }

  async getRange(
    symbol: string,
    market: Market,
    interval: Interval,
    adjusted: boolean,
    fromMs: number,
    toMs: number,
  ): Promise<Kline[]> {
    const stored = await this.get(symbol, market, interval, adjusted);
    if (!stored) return [];
    return stored.klines.filter((k) => k.timestamp >= fromMs && k.timestamp <= toMs);
  }

  async put(input: StoredSeries): Promise<void> {
    if (!this.isPersistenceAllowed(input.source)) {
      throw new Error(
        `history store refuses provider '${input.source}': persistence verdict is '${persistenceVerdict(input.source)}'`,
      );
    }
    const key = seriesKey(input.symbol, input.market, input.interval, input.adjusted);
    const existing = this.series.get(key);
    const byTimestamp = new Map<number, Kline>();
    if (existing) {
      for (const k of existing.klines) byTimestamp.set(k.timestamp, k);
    }
    for (const k of input.klines) byTimestamp.set(k.timestamp, k);
    const klines = [...byTimestamp.values()].sort((a, b) => a.timestamp - b.timestamp);
    this.series.set(key, { ...input, klines, updatedAt: Date.now() });
  }

  async remove(symbol: string, market: Market, interval: Interval, adjusted: boolean): Promise<void> {
    this.series.delete(seriesKey(symbol, market, interval, adjusted));
  }
}

/** Process-wide in-memory store (Phase 2: not yet wired into the route). */
export const historyStore = new InMemoryHistoryStore();
