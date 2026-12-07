/**
 * Per-provider quota budget (Phase 2).
 *
 * Rolling windows (per-minute + per-day call counts, optional credit
 * counts) per provider. The dispatcher consumes budget only when it is
 * about to call the upstream — cache hits never consume budget, and
 * concurrent duplicate requests share one consumption via cache dedup.
 *
 * Limits are SELF-IMPOSED guards, set below official caps where known;
 * where no official number is asserted in our research they are plain
 * conservative defaults. Over budget the caller gets `allowed: false`
 * and must stop calling and report status — never silently queue.
 *
 * LIMITATION (honest): counts live in process memory, so on Vercel
 * serverless each instance counts separately and the total can exceed
 * the budget. Shared counting needs a shared store (provider_usage table
 * or Redis, research §5.2) — a Phase 4 decision, not this phase.
 */

export interface BudgetLimits {
  /** Max upstream calls in any rolling 60s window. */
  perMinute?: number;
  /** Max upstream calls in any rolling 24h window. */
  perDay?: number;
  /** Max metered credits in any rolling 24h window (providers that meter). */
  creditsPerDay?: number;
}

export interface BudgetDecision {
  allowed: boolean;
  /** Milliseconds to wait before retrying, when not allowed. */
  retryAfterMs?: number;
}

export interface BudgetUsage {
  minute: number;
  day: number;
  creditsDay: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

interface ProviderCounters {
  calls: number[]; // epoch ms of each consumed call
  credits: number[]; // epoch ms of each consumed credit
}

/**
 * Self-imposed defaults (NOT vendor limits — see the note above).
 * Binance: the public klines endpoint needs no key; 1200/min is a
 * conservative guard so a frontend refresh storm can never hammer the
 * upstream. The official Binance per-endpoint weight is [待查] in our
 * research; the guard is deliberately far below any plausible cap.
 */
export const DEFAULT_BUDGETS: Record<string, BudgetLimits> = {
  binance: { perMinute: 1200 },
  // Yahoo: the unauthenticated chart endpoint publishes no limit
  // ([待查] — no official number found); 60/min + 2000/day is a
  // self-imposed conservative guard. One user polling the last bar
  // every 5s uses 12/min, so this leaves ample headroom while a
  // frontend refresh storm can never hammer the upstream.
  yahoo: { perMinute: 60, perDay: 2000 },
  // OKX: public market-data endpoints are IP-limited (official docs,
  // verified 2026-12-07): /candles 40 req/2s (1200/min),
  // /history-candles 20 req/2s (600/min). 600/min is the safe common
  // denominator, self-imposed; the tighter history endpoint binds.
  okx: { perMinute: 600 },
};

export class BudgetTracker {
  private readonly limits: Readonly<Record<string, BudgetLimits>>;
  private readonly counters = new Map<string, ProviderCounters>();
  private readonly now: () => number;

  constructor(limits: Record<string, BudgetLimits> = DEFAULT_BUDGETS, nowFn: () => number = Date.now) {
    this.limits = { ...limits };
    this.now = nowFn;
  }

  private getCounters(providerId: string): ProviderCounters {
    let c = this.counters.get(providerId);
    if (!c) {
      c = { calls: [], credits: [] };
      this.counters.set(providerId, c);
    }
    return c;
  }

  private prune(c: ProviderCounters, now: number): void {
    while (c.calls.length > 0 && c.calls[0] <= now - DAY_MS) c.calls.shift();
    while (c.credits.length > 0 && c.credits[0] <= now - DAY_MS) c.credits.shift();
  }

  private countIn(calls: number[], sinceMs: number): number {
    let n = 0;
    for (let i = calls.length - 1; i >= 0; i -= 1) {
      if (calls[i] > sinceMs) n += 1;
      else break;
    }
    return n;
  }

  /**
   * Try to consume `cost` calls (and `credits` metered credits) for a
   * provider. Returns `allowed: false` with a retry delay when any
   * window would be exceeded; nothing is consumed in that case.
   */
  tryConsume(providerId: string, cost: number = 1, credits: number = 0): BudgetDecision {
    const limits = this.limits[providerId];
    const now = this.now();
    const c = this.getCounters(providerId);
    this.prune(c, now);

    if (limits?.perMinute !== undefined) {
      const used = this.countIn(c.calls, now - MINUTE_MS);
      if (used + cost > limits.perMinute) {
        // Oldest call still inside the window is at index length - used.
        const oldest = c.calls[c.calls.length - used];
        const retryAfterMs = oldest !== undefined ? oldest + MINUTE_MS - now : MINUTE_MS;
        return { allowed: false, retryAfterMs: Math.max(0, retryAfterMs) };
      }
    }
    if (limits?.perDay !== undefined) {
      const used = this.countIn(c.calls, now - DAY_MS);
      if (used + cost > limits.perDay) {
        return { allowed: false, retryAfterMs: DAY_MS };
      }
    }
    if (limits?.creditsPerDay !== undefined && credits > 0) {
      const used = this.countIn(c.credits, now - DAY_MS);
      if (used + credits > limits.creditsPerDay) {
        return { allowed: false, retryAfterMs: DAY_MS };
      }
    }

    for (let i = 0; i < cost; i += 1) c.calls.push(now);
    for (let i = 0; i < credits; i += 1) c.credits.push(now);
    return { allowed: true };
  }

  getUsage(providerId: string): BudgetUsage {
    const now = this.now();
    const c = this.getCounters(providerId);
    this.prune(c, now);
    return {
      minute: this.countIn(c.calls, now - MINUTE_MS),
      day: this.countIn(c.calls, now - DAY_MS),
      creditsDay: this.countIn(c.credits, now - DAY_MS),
    };
  }

  /** Test / reset helper. */
  reset(providerId?: string): void {
    if (providerId) this.counters.delete(providerId);
    else this.counters.clear();
  }
}
