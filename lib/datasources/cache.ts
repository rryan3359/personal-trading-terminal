/**
 * In-memory cache (Phase 2).
 *
 * - TTL policy (research §7.2): intraday intervals 15s, daily and above
 *   5 minutes. The forming bar updates live via WebSocket for crypto, so
 *   a 5-minute-old daily snapshot is safe for history loads.
 * - Request dedup: identical concurrent requests share one in-flight
 *   promise (one upstream call), so a frontend refresh storm cannot
 *   multiply quota burn.
 * - Stale-on-failure: when the upstream fails and a warm entry exists
 *   (fetched within TTL + maxStaleMs, default 60s), the old value is
 *   served with `stale: true`. The caller must surface that flag — the
 *   data must never be presented as live.
 *
 * LIMITATION (honest): process memory only. Vercel serverless instances
 * do not share this cache; each instance warms its own. A shared cache
 * (Redis/KV) is a Phase 4 decision, not this phase.
 */

import type { Interval } from '../types';

export interface CacheFetchResult<T> {
  value: T;
  /** True only when served from a warm entry after an upstream failure. */
  stale: boolean;
  /** True when the value came from a cache entry (fresh or stale). */
  fromCache: boolean;
}

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
  ttlMs: number;
}

export interface FetchWithCacheOptions {
  /** How long past TTL a warm entry may still be served as stale. Default 60s. */
  maxStaleMs?: number;
}

const INTRADAY_INTERVALS: Interval[] = [
  '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h',
];

/** TTL for an interval: 15s intraday, 5 minutes daily and above. */
export function ttlForInterval(interval: Interval): number {
  return INTRADAY_INTERVALS.includes(interval) ? 15_000 : 300_000;
}

/** Deterministic cache key for one klines request. */
export function klinesCacheKey(parts: {
  providerId: string;
  symbol: string;
  interval: Interval;
  limit?: number;
  startTime?: number;
  endTime?: number;
  adjusted?: boolean;
}): string {
  return [
    'klines',
    parts.providerId,
    parts.symbol,
    parts.interval,
    parts.limit ?? '',
    parts.startTime ?? '',
    parts.endTime ?? '',
    parts.adjusted ? 'adj' : 'raw',
  ].join('|');
}

export class KlinesCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly now: () => number;

  constructor(nowFn: () => number = Date.now) {
    this.now = nowFn;
  }

  /** Warm entry regardless of staleness (for breaker-open fallback). */
  getStale<T>(key: string, maxStaleMs: number = 60_000): T | null {
    const entry = this.entries.get(key) as CacheEntry<T> | undefined;
    if (!entry) return null;
    if (this.now() - entry.fetchedAt > entry.ttlMs + maxStaleMs) return null;
    return entry.value;
  }

  /**
   * Fetch through the cache. Fresh hit returns immediately; concurrent
   * identical calls share one upstream fetch; upstream failure serves a
   * warm entry as stale when one exists, otherwise rethrows.
   */
  async getOrFetch<T>(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    opts: FetchWithCacheOptions = {},
  ): Promise<CacheFetchResult<T>> {
    const now = this.now();
    const entry = this.entries.get(key) as CacheEntry<T> | undefined;
    if (entry && now - entry.fetchedAt <= entry.ttlMs) {
      return { value: entry.value, stale: false, fromCache: true };
    }

    let pending = this.inFlight.get(key) as Promise<T> | undefined;
    let created = false;
    if (!pending) {
      created = true;
      pending = (async () => {
        try {
          const value = await fetcher();
          this.entries.set(key, { value, fetchedAt: this.now(), ttlMs });
          return value;
        } finally {
          this.inFlight.delete(key);
        }
      })();
      this.inFlight.set(key, pending);
    }

    try {
      const value = await pending;
      // Joined an in-flight fetch started by someone else: counts as cache.
      return { value, stale: false, fromCache: !created };
    } catch (err) {
      // Upstream failed: serve a warm entry as stale when one exists.
      const maxStaleMs = opts.maxStaleMs ?? 60_000;
      const staleValue = this.getStale<T>(key, maxStaleMs);
      if (staleValue !== null) {
        return { value: staleValue, stale: true, fromCache: true };
      }
      throw err;
    }
  }

  /** Test / diagnostics helper. */
  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
  }
}
