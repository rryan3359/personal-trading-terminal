/**
 * Resilience (Phase 2): error classification + circuit breaker.
 *
 * Classification turns any thrown value into a `ProviderErrorKind` so the
 * dispatcher, the route and the logs can tell a rate limit (back off, try
 * the next provider) from a server error (retry later) from an empty
 * result (no data — walk the fallback chain) from a network failure.
 *
 * Circuit breaker (pattern: research §7.2, fail_threshold=3, cooldown
 * 120s, half-open probe): after N consecutive failures a provider is
 * paused; after the cooldown one trial request is allowed; success closes
 * the breaker, failure re-opens it. While open, the dispatcher serves
 * warm cache as stale instead of hammering the provider.
 */

import { ProviderError, isProviderError, type ProviderErrorKind } from './provider';

export function classifyUpstreamError(err: unknown): ProviderErrorKind {
  if (isProviderError(err)) return err.kind;
  if (err instanceof Error) {
    const name = err.name;
    if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';
    if (/timed out|timeout|aborted/i.test(err.message)) return 'timeout';
    const status = (err as Error & { status?: unknown }).status;
    if (typeof status === 'number') return classifyStatus(status);
    // Undici / fetch network failures surface as TypeError.
    if (err instanceof TypeError) return 'network';
  }
  if (typeof err === 'object' && err !== null) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number') return classifyStatus(status);
  }
  return 'unknown';
}

export function classifyStatus(status: number): ProviderErrorKind {
  if (status === 429) return 'rate_limited';
  if (status === 403) return 'forbidden';
  if (status === 402) return 'payment_required';
  if (status >= 500) return 'server';
  if (status === 408) return 'timeout';
  return 'unknown';
}

/** Wrap any thrown value into a ProviderError for one provider. */
export function toProviderError(err: unknown, providerId: string): ProviderError {
  if (isProviderError(err)) return err;
  const kind = classifyUpstreamError(err);
  const message = err instanceof Error ? err.message : 'upstream request failed';
  const status =
    typeof err === 'object' && err !== null && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : undefined;
  return new ProviderError(message.slice(0, 300), kind, providerId, { status });
}

export type BreakerState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  /** Consecutive failures that open the breaker. Default 3 (research §7.2). */
  failureThreshold?: number;
  /** Milliseconds the breaker stays open before a trial is allowed. Default 120s. */
  cooldownMs?: number;
}

export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private consecutiveFailures = 0;
  private openedAtMs: number | null = null;
  private halfOpenTrial = false;

  constructor(opts: CircuitBreakerOptions = {}, nowFn: () => number = Date.now) {
    this.failureThreshold = opts.failureThreshold ?? 3;
    this.cooldownMs = opts.cooldownMs ?? 120_000;
    this.now = nowFn;
  }

  getState(): BreakerState {
    if (this.openedAtMs === null) return 'closed';
    return this.now() - this.openedAtMs >= this.cooldownMs ? 'half-open' : 'open';
  }

  /** True when a call may proceed (closed, or half-open and no trial running). */
  canCall(): boolean {
    const state = this.getState();
    if (state === 'closed') return true;
    if (state === 'open') return false;
    // half-open: allow exactly one trial request.
    if (this.halfOpenTrial) return false;
    this.halfOpenTrial = true;
    return true;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.halfOpenTrial = false;
  }

  recordFailure(): void {
    this.halfOpenTrial = false;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.openedAtMs = this.now();
    }
  }

  /** Force the breaker open (e.g. daily quota exhausted) without failures. */
  forceOpen(): void {
    this.openedAtMs = this.now();
    this.halfOpenTrial = false;
  }

  getConsecutiveFailures(): number {
    return this.consecutiveFailures;
  }
}
