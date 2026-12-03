/**
 * Datasource dispatcher (Phase 2 — unified data architecture).
 *
 * The route handler and the frontend never talk to a provider directly.
 * Every klines request flows through this layer:
 *
 *   provider lookup -> cache (fresh hit / in-flight dedup)
 *     -> circuit breaker -> budget -> provider.fetchKlines
 *     -> validate -> cache store
 *   on upstream failure: serve a warm entry as stale, else throw.
 *
 * Phase 2 implements only Binance. Bybit / Hyperliquid / Yahoo / Alpaca /
 * Fugle / Tiingo / Massive / FinMind plug in later by adding an adapter
 * and a registry entry — the route handler and the frontend never change.
 * No new provider code exists in this phase; no API keys are handled.
 */

import type { DataSourceId, Interval, Kline, Market } from '../types';
import { binanceProvider } from './binance';
import { BudgetTracker } from './budget';
import { KlinesCache, klinesCacheKey, ttlForInterval } from './cache';
import { validateKlines } from './normalize';
import { ProviderError, type MarketDataProvider } from './provider';
import { CircuitBreaker, toProviderError } from './resilience';

export interface FetchKlinesParams {
  source: DataSourceId;
  symbol: string;
  interval: Interval;
  limit?: number;
  startTime?: number;
  endTime?: number;
}

export interface FetchKlinesResult {
  klines: Kline[];
  /** True only when served from cache after an upstream failure. */
  stale: boolean;
  source: DataSourceId;
}

/** Provider registry. Add adapters here; nothing else needs to change. */
const PROVIDERS: Record<string, MarketDataProvider> = {
  binance: binanceProvider,
};

export function getProvider(source: DataSourceId): MarketDataProvider | null {
  return PROVIDERS[source] ?? null;
}

// Process-wide singletons (in-memory; see each module for the limits).
const cache = new KlinesCache();
const budget = new BudgetTracker();
const breakers = new Map<string, CircuitBreaker>();

function getBreaker(providerId: string): CircuitBreaker {
  let breaker = breakers.get(providerId);
  if (!breaker) {
    breaker = new CircuitBreaker();
    breakers.set(providerId, breaker);
  }
  return breaker;
}

function marketForSource(source: DataSourceId): Market {
  // Phase 2: only Binance (crypto) exists. Stock markets arrive with
  // their providers in Phase 3; this mapping grows with the registry.
  switch (source) {
    case 'binance':
      return 'CRYPTO';
    default:
      return 'CRYPTO';
  }
}

export async function fetchKlinesWithMeta({
  source,
  symbol,
  interval,
  limit,
  startTime,
  endTime,
}: FetchKlinesParams): Promise<FetchKlinesResult> {
  const provider = getProvider(source);
  if (!provider) {
    switch (source) {
      case 'bybit':
      case 'hyperliquid':
      case 'yahoo':
        // Not implemented yet (Phase 3+). Keep the 400 at the route layer.
        throw new Error(`source not implemented yet: ${source}`);
      default:
        throw new Error(`unknown source: ${source as string}`);
    }
  }

  const breaker = getBreaker(provider.id);
  const key = klinesCacheKey({
    providerId: provider.id,
    symbol,
    interval,
    limit,
    startTime,
    endTime,
    adjusted: false,
  });
  const ttlMs = ttlForInterval(interval);

  const { value: klines, stale } = await cache.getOrFetch<Kline[]>(key, ttlMs, async () => {
    if (!breaker.canCall()) {
      throw new ProviderError(
        `provider '${provider.id}' is paused by the circuit breaker`,
        'server',
        provider.id,
      );
    }
    const decision = budget.tryConsume(provider.id);
    if (!decision.allowed) {
      throw new ProviderError(
        `provider '${provider.id}' budget exhausted`,
        'rate_limited',
        provider.id,
        { retryAfterMs: decision.retryAfterMs },
      );
    }
    try {
      const bars = await provider.fetchKlines({
        market: marketForSource(source),
        symbol,
        interval,
        adjusted: false,
        limit,
        startTime,
        endTime,
      });
      const { valid, problems } = validateKlines(bars);
      if (!valid) {
        throw new ProviderError(
          `provider '${provider.id}' returned invalid bars: ${problems.slice(0, 3).join('; ')}`,
          'unknown',
          provider.id,
        );
      }
      breaker.recordSuccess();
      return bars;
    } catch (err) {
      breaker.recordFailure();
      throw toProviderError(err, provider.id);
    }
  });

  return { klines, stale, source };
}

/**
 * Legacy shape (route-compatible): klines only. Prefer
 * `fetchKlinesWithMeta` when the caller needs the stale flag.
 */
export async function fetchKlines(params: FetchKlinesParams): Promise<Kline[]> {
  const { klines } = await fetchKlinesWithMeta(params);
  return klines;
}

/** Test-only helper: reset cache, budget and breakers between scenarios. */
export function resetDatasourceState(): void {
  cache.clear();
  budget.reset();
  breakers.clear();
}
