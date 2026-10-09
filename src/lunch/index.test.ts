import { describe, expect, it } from 'vitest';
import type { PendingChange, PendingState } from '../pending/index.js';
import { decideLunch, lunchSettings, type LunchBusy } from './index.js';
import { testConfig } from '../config/test-config.js';

const MIN = 60_000;
const NOW = 10_000 * MIN;
const lunch = { max_wait_minutes: 120, min_gap_minutes: 60, max_drain_minutes: 45 };
const quiet: LunchBusy = { review: 0, critic: 0, qa: 0, merging: 0, flights: 0 };

const pendingOf = (urgency: PendingChange['urgency'], ageMin: number): PendingState => {
  const at = NOW - ageMin * MIN;
  return { changes: [{ sha: 'a', ticket: 1, urgency, at }], oldestAt: at };
};

const decide = (over: Partial<Parameters<typeof decideLunch>[0]> = {}) =>
  decideLunch({ now: NOW, pending: pendingOf('urgent', 1), lastLunchAt: null, busy: quiet, lunch, ...over });

describe('decideLunch', () => {
  it('uses the shipped config values', () => {
    expect(lunchSettings(testConfig())).toEqual(lunch);
  });

  it('schedules a break for an urgent change once it is quiet', () => {
    expect(decide().lunch).toBe(true);
  });

  it('gives no break when nothing is pending', () => {
    expect(decide({ pending: { changes: [], oldestAt: null } }).lunch).toBe(false);
  });

  it('holds routine changes until max_wait, then breaks', () => {
    expect(decide({ pending: pendingOf('routine', 119) }).lunch).toBe(false);
    expect(decide({ pending: pendingOf('routine', 120) }).lunch).toBe(true);
  });

  it('never breaks within min_gap, even for an urgent change', () => {
    expect(decide({ lastLunchAt: NOW - 59 * MIN }).lunch).toBe(false);
    expect(decide({ lastLunchAt: NOW - 60 * MIN }).lunch).toBe(true);
    expect(decide({ pending: pendingOf('routine', 500), lastLunchAt: NOW - 10 * MIN }).lunch).toBe(false);
  });

  it.each(['review', 'critic', 'qa', 'merging', 'flights'] as const)(
    'gives no break while %s is busy, and breaks once quiet',
    (stage) => {
      expect(decide({ busy: { ...quiet, [stage]: 1 } }).lunch).toBe(false);
      expect(decide({ busy: { ...quiet, [stage]: 1 }, pending: pendingOf('routine', 500) }).lunch).toBe(false);
      expect(decide({ busy: quiet }).lunch).toBe(true);
    },
  );
});
