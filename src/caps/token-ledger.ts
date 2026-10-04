import type { TokenUsage } from '../providers/types.js';

/**
 * Typed reason a spend check failed (daily token budget exhausted).
 */
export type CapExhaustedReason = 'daily_budget_reached';

/**
 * Result of a canSpend check: true if spending is allowed, false with a reason if not.
 */
export type CanSpendResult =
  | { allowed: true }
  | { allowed: false; reason: CapExhaustedReason };

/**
 * TokenLedger records token usage per factory per provider class per day.
 * Records TokenUsage from each provider response and resets at local midnight.
 * canSpend(factory, providerClass) returns false when the daily budget is exhausted.
 *
 * Budget tracking works per provider class (e.g. 'claude', 'opencode') because
 * the cap is configured per class. Time is passed in (local midnight reference)
 * so tests can inject a different clock.
 */
export class TokenLedger {
  private dailyBudgets: Record<string, number>; // budgets by provider class
  private usage: Map<string, number>; // key: `factory:providerClass:dateKey`
  private lastMidnightUtc: number; // UTC ms of the last known local midnight
  private clock: () => number; // injected clock (defaults to Date.now)

  constructor(options?: {
    dailyBudgets?: Record<string, number>;
    clock?: () => number;
  }) {
    this.dailyBudgets = options?.dailyBudgets ?? {};
    this.usage = new Map();
    this.clock = options?.clock ?? (() => Date.now());
    this.lastMidnightUtc = this.computeLocalMidnightUtc(this.clock());
  }

  /**
   * Compute the UTC epoch time of the most recent local midnight (00:00:00).
   * This correctly handles timezone offsets so the reset happens at the
   * user's local midnight, not UTC midnight.
   */
  private computeLocalMidnightUtc(nowMs: number): number {
    // Convert now to local time, find midnight of that day in local time,
    // then convert back to UTC.
    const now = new Date(nowMs);
    const localYear = now.getFullYear();
    const localMonth = now.getMonth();
    const localDate = now.getDate();
    // Create a date object representing local midnight.
    const midnight = new Date(localYear, localMonth, localDate, 0, 0, 0, 0);
    return midnight.getTime();
  }

  /**
   * Record token usage for a factory and provider class.
   * Automatically resets daily counters at local midnight.
   * Per-factory usage is tracked for diagnostics; the budget is global per provider class.
   */
  record(factory: string, providerClass: string, usage: TokenUsage): void {
    const now = this.clock();
    const midnight = this.computeLocalMidnightUtc(now);

    // Check if we've crossed into a new day.
    if (midnight > this.lastMidnightUtc) {
      // New day started; reset all counters.
      this.usage.clear();
      this.lastMidnightUtc = midnight;
    }

    const tokensUsed = usage.input + usage.output;

    // Record per-factory usage for diagnostics.
    const factoryKey = `${factory}:${providerClass}:${midnight}`;
    const currentFactory = this.usage.get(factoryKey) ?? 0;
    this.usage.set(factoryKey, currentFactory + tokensUsed);

    // Also track global usage for budget checking (sum across all factories).
    const globalKey = `__global__:${providerClass}:${midnight}`;
    const currentGlobal = this.usage.get(globalKey) ?? 0;
    this.usage.set(globalKey, currentGlobal + tokensUsed);
  }

  /**
   * Check if spending is allowed for a provider class based on the global daily budget.
   * The budget is shared across all factories for a given provider class.
   * The factory parameter is accepted for API consistency but the budget check is global.
   * Returns true if the global budget has not been exhausted, false with a reason if it has.
   */
  canSpend(_factory: string, providerClass: string): CanSpendResult {
    const now = this.clock();
    const midnight = this.computeLocalMidnightUtc(now);
    const budget = this.dailyBudgets[providerClass];

    // No budget configured means unlimited spending for this provider.
    if (budget === undefined || budget <= 0) {
      return { allowed: true };
    }

    const globalKey = `__global__:${providerClass}:${midnight}`;
    const used = this.usage.get(globalKey) ?? 0;

    if (used >= budget) {
      return { allowed: false, reason: 'daily_budget_reached' };
    }

    return { allowed: true };
  }

  /**
   * Get the current per-factory daily usage for a provider class.
   * Returns only this factory's usage, not the global total.
   */
  getCurrentUsage(factory: string, providerClass: string): number {
    const now = this.clock();
    const midnight = this.computeLocalMidnightUtc(now);
    const key = `${factory}:${providerClass}:${midnight}`;
    return this.usage.get(key) ?? 0;
  }

  /**
   * Get the daily budget for a provider class.
   */
  getBudget(providerClass: string): number | undefined {
    return this.dailyBudgets[providerClass];
  }
}
