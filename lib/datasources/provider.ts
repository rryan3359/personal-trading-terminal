/**
 * Provider contract (Phase 2 — unified data architecture).
 *
 * Every market-data source implements `MarketDataProvider`. The route
 * handler and the frontend never see a provider's native format: adapters
 * normalise to `Kline` (see normalize.ts) and throw `ProviderError` on any
 * failure, so the dispatcher can classify, retry or fall back without
 * knowing provider details.
 *
 * Rules every adapter must follow (Ryan's Option A spec §4 + research §4):
 * - Never return mock / sample / zero-filled data. Missing data is an error.
 * - Never return a partial bar as if it were complete: mark forming bars
 *   with `closed: false` (or leave `closed` undefined when unknown).
 * - An empty result is an error (`kind: 'empty'`), never an empty array
 *   handed to the chart as "no data".
 * - API keys (when a provider needs one in Phase 3+) are read only from
 *   server-side `process.env`, never bundled for the browser.
 */

import type { Interval, Kline, Market } from '../types';

/** How an upstream failure is classified (drives breaker / fallback / HTTP). */
export type ProviderErrorKind =
  | 'rate_limited' // 429 (or a provider-specific over-quota signal, e.g. FinMind 402)
  | 'forbidden' // 403 — key / permission problem
  | 'payment_required' // 402 — quota exhausted on a paid-metered endpoint
  | 'server' // 5xx, or the provider is paused by our circuit breaker
  | 'timeout' // request timed out / aborted
  | 'empty' // upstream answered OK but with no usable bars
  | 'network' // DNS / connection / TLS failure reaching the upstream
  | 'unknown'; // anything else

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly providerId: string;
  readonly status?: number;
  /** Milliseconds to wait before retrying, when the upstream says so. */
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    kind: ProviderErrorKind,
    providerId: string,
    opts?: { status?: number; retryAfterMs?: number },
  ) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.providerId = providerId;
    this.status = opts?.status;
    this.retryAfterMs = opts?.retryAfterMs;
  }
}

export function isProviderError(err: unknown): err is ProviderError {
  return err instanceof ProviderError;
}

/**
 * What a provider is allowed to do. `persistence` is the terms gate for
 * durable history storage (see history-store.ts): 'allowed' means the
 * provider's terms permit our personal-use terminal to store its bars;
 * 'forbidden' means they explicitly do not (Tiingo free tier, ToS §1.6(a)
 * — VERIFIED 2026-12-03); 'unverified' means no terms check has confirmed
 * it yet and the store must refuse (default-deny).
 */
export interface ProviderCapabilities {
  markets: Market[];
  intervals: Interval[];
  /** Whether the provider can serve split/dividend-adjusted series. */
  adjusted: boolean;
  /** Whether sub-daily (intraday) intervals are available. */
  intraday: boolean;
  /** Whether the provider offers a WebSocket feed (Phase 6). */
  websocket: boolean;
  persistence: 'allowed' | 'forbidden' | 'unverified';
}

export interface FetchKlinesRequest {
  market: Market;
  symbol: string;
  interval: Interval;
  /** Adjusted (split/dividend-corrected) series. False = raw prices. */
  adjusted?: boolean;
  /** 1..1000. */
  limit?: number;
  /** Inclusive lower bound (ms). */
  startTime?: number;
  /** Inclusive upper bound (ms). */
  endTime?: number;
}

/**
 * One market-data provider.
 *
 * `fetchKlines` returns normalised, validated `Kline[]`, oldest first.
 * It throws `ProviderError` on any failure (including an empty result)
 * and never returns mock, partial or zero-filled data.
 */
export interface MarketDataProvider {
  readonly id: string;
  readonly capabilities: ProviderCapabilities;
  fetchKlines(req: FetchKlinesRequest): Promise<Kline[]>;
}
