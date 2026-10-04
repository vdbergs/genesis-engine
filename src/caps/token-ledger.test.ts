import { describe, it, expect } from 'vitest';
import { TokenLedger } from './token-ledger.js';

describe('TokenLedger', () => {
  describe('recording and budget checks', () => {
    it('records token usage from provider responses', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 1000, output: 2000 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(3000);
    });

    it('allows spending when under budget', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 1000, output: 2000 });
      const result = ledger.canSpend('factory-1', 'claude');
      expect(result).toEqual({ allowed: true });
    });

    it('allows spending when no budget is configured', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: {},
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 1000000, output: 2000000 });
      const result = ledger.canSpend('factory-1', 'claude');
      expect(result).toEqual({ allowed: true });
    });

    it('denies spending at the budget boundary', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 60000, output: 40000 });
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
    });

    it('denies spending when budget is exceeded', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 60000, output: 50000 });
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
    });

    it('tracks usage separately by factory', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock: () => now,
      });

      // First factory uses 80000
      ledger.record('factory-1', 'claude', { input: 40000, output: 40000 });
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: true });

      // Second factory tries to use 40000, which brings total to 120000, exceeding budget
      ledger.record('factory-2', 'claude', { input: 20000, output: 20000 });
      expect(ledger.canSpend('factory-2', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });

      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(80000);
      expect(ledger.getCurrentUsage('factory-2', 'claude')).toBe(40000);
    });

    it('tracks usage separately by provider class', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 50000, opencode: 100000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 30000, output: 20000 });
      ledger.record('factory-1', 'opencode', { input: 60000, output: 40000 });

      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
      expect(ledger.canSpend('factory-1', 'opencode')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(50000);
      expect(ledger.getCurrentUsage('factory-1', 'opencode')).toBe(100000);
    });

    it('accumulates usage over multiple records', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 10000, output: 5000 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(15000);

      ledger.record('factory-1', 'claude', { input: 20000, output: 10000 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(45000);

      ledger.record('factory-1', 'claude', { input: 30000, output: 25000 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(100000);

      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
    });
  });

  describe('midnight reset with injected clock', () => {
    it('resets counters at local midnight', () => {
      let now = new Date('2026-10-04T23:30:00').getTime();
      const clock = () => now;
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock,
      });

      ledger.record('factory-1', 'claude', { input: 40000, output: 40000 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(80000);

      // Advance time past midnight
      now = new Date('2026-10-05T00:05:00').getTime();
      ledger.record('factory-1', 'claude', { input: 10000, output: 10000 });

      // Usage should be reset on the new day
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(20000);
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: true });
    });

    it('detects new day when checking canSpend', () => {
      let now = new Date('2026-10-04T23:59:00').getTime();
      const clock = () => now;
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock,
      });

      ledger.record('factory-1', 'claude', { input: 60000, output: 40000 });
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });

      // Advance past midnight
      now = new Date('2026-10-05T00:01:00').getTime();

      // After reset, should be able to spend again
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: true });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(0);
    });

    it('handles timezone offset correctly', () => {
      // Test that midnight is determined in local time, not UTC.
      // Create ledger at 11 PM local time (could be any timezone).
      let now = new Date('2026-10-04T23:00:00').getTime();
      const clock = () => now;
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock,
      });

      ledger.record('factory-1', 'claude', { input: 40000, output: 40000 });
      const usage1 = ledger.getCurrentUsage('factory-1', 'claude');
      expect(usage1).toBe(80000);

      // Advance 1 hour (now at midnight locally)
      now += 60 * 60 * 1000;
      ledger.record('factory-1', 'claude', { input: 10000, output: 10000 });

      // Should be reset
      const usage2 = ledger.getCurrentUsage('factory-1', 'claude');
      expect(usage2).toBe(20000);
    });

    it('does not reset when still on the same day', () => {
      let now = new Date('2026-10-04T10:00:00').getTime();
      const clock = () => now;
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock,
      });

      ledger.record('factory-1', 'claude', { input: 20000, output: 20000 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(40000);

      // Advance 6 hours (still same day)
      now += 6 * 60 * 60 * 1000;
      ledger.record('factory-1', 'claude', { input: 20000, output: 20000 });

      // Should accumulate, not reset
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(80000);
    });
  });

  describe('config validation and defaults', () => {
    it('handles missing budget gracefully (unlimited)', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: {},
        clock: () => now,
      });

      ledger.record('factory-1', 'unknown-provider', { input: 1000000, output: 2000000 });
      expect(ledger.canSpend('factory-1', 'unknown-provider')).toEqual({ allowed: true });
    });

    it('treats zero or negative budget as unlimited', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 0, muse: -1 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 10000000, output: 20000000 });
      ledger.record('factory-1', 'muse', { input: 10000000, output: 20000000 });

      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: true });
      expect(ledger.canSpend('factory-1', 'muse')).toEqual({ allowed: true });
    });

    it('uses Date.now by default when no clock is provided', () => {
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
      });

      ledger.record('factory-1', 'claude', { input: 10000, output: 5000 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(15000);
    });

    it('retrieves budget for a provider class', () => {
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000, opencode: 200000 },
      });

      expect(ledger.getBudget('claude')).toBe(100000);
      expect(ledger.getBudget('opencode')).toBe(200000);
      expect(ledger.getBudget('unknown')).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('handles zero-token usage', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 100000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 0, output: 0 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(0);
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: true });
    });

    it('handles very large token counts', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 1000000000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 500000000, output: 400000000 });
      expect(ledger.getCurrentUsage('factory-1', 'claude')).toBe(900000000);
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: true });

      ledger.record('factory-1', 'claude', { input: 100000000, output: 10000000 });
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
    });

    it('tracks multiple factories and providers independently', () => {
      const now = new Date('2026-10-04T12:00:00Z').getTime();
      const ledger = new TokenLedger({
        dailyBudgets: { claude: 50000, opencode: 30000 },
        clock: () => now,
      });

      ledger.record('factory-1', 'claude', { input: 25000, output: 25000 });
      ledger.record('factory-1', 'opencode', { input: 15000, output: 15000 });
      ledger.record('factory-2', 'claude', { input: 10000, output: 10000 });
      ledger.record('factory-2', 'opencode', { input: 10000, output: 10000 });

      // claude: factory-1 (50000) + factory-2 (20000) = 70000 >= 50000 budget
      // opencode: factory-1 (30000) + factory-2 (20000) = 50000 >= 30000 budget
      // Both providers' budgets are exhausted after recording all usage
      expect(ledger.canSpend('factory-1', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
      expect(ledger.canSpend('factory-1', 'opencode')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
      expect(ledger.canSpend('factory-2', 'claude')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
      expect(ledger.canSpend('factory-2', 'opencode')).toEqual({ allowed: false, reason: 'daily_budget_reached' });
    });
  });
});
