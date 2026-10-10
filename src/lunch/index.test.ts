import { describe, expect, it } from 'vitest';
import { isUrgent, type PendingChange, type PendingState } from '../pending/index.js';
import { decideLunch, lunchSettings, type LunchBusy } from './index.js';
import { testConfig } from '../config/test-config.js';

const MIN = 60_000;
const NOW = 10_000 * MIN;
const lunch = { max_wait_minutes: 180, min_gap_minutes: 120, max_drain_minutes: 45, max_running: 1, warn_wait_hours: 6 };
const quiet: LunchBusy = { review: 0, critic: 0, qa: 0, running: 0, merging: 0, flights: 0 };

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
    expect(decide({ pending: pendingOf('routine', 179) }).lunch).toBe(false);
    expect(decide({ pending: pendingOf('routine', 180) }).lunch).toBe(true);
  });

  it('never breaks within min_gap, even for an urgent change', () => {
    expect(decide({ lastLunchAt: NOW - 119 * MIN }).lunch).toBe(false);
    expect(decide({ lastLunchAt: NOW - 120 * MIN }).lunch).toBe(true);
    expect(decide({ pending: pendingOf('routine', 500), lastLunchAt: NOW - 10 * MIN }).lunch).toBe(false);
  });

  it('is not quiet with more than max_running tickets in planning or in progress', () => {
    expect(decide({ busy: { ...quiet, running: 2 } }).lunch).toBe(false);
    expect(decide({ busy: { ...quiet, running: 1 } }).lunch).toBe(true);
    expect(decide({ busy: { ...quiet, running: 1 }, lunch: { ...lunch, max_running: 0 } }).lunch).toBe(false);
  });

  it('lets a reliability-labelled change alone wait for max_wait', () => {
    const urgency = isUrgent(['reliability']) ? 'urgent' : 'routine';
    expect(decide({ pending: pendingOf(urgency, 179) }).lunch).toBe(false);
    expect(decide({ pending: pendingOf(urgency, 180) }).lunch).toBe(true);
  });

  it('breaks for a restart-now change at the next quiet moment', () => {
    const urgency = isUrgent(['restart-now']) ? 'urgent' : 'routine';
    expect(decide({ pending: pendingOf(urgency, 0), busy: { ...quiet, qa: 1 } }).lunch).toBe(false);
    expect(decide({ pending: pendingOf(urgency, 0) }).lunch).toBe(true);
  });

  it('is not quiet while an approved ticket is merging', () => {
    expect(decide({ busy: { ...quiet, merging: 1 } }).lunch).toBe(false);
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
