import { describe, expect, it } from 'vitest';
import type { Event } from '../events/types.js';
import { collectFactoryStats, factoryHealthLines, FACTORY_HEALTH_MAX_LINES } from './factory-stats.js';

const now = Date.UTC(2026, 9, 8);
const DAY = 86_400_000;
const f = 'f';
// Ignores the range, so the collector's own window filter is what's tested.
const log = (events: Event[]) => ({ readSince: () => events });

const fixture: Event[] = [
  { kind: 'escalation', factory: f, issue: 1, fromRung: 0, toRung: 1, reason: 'x', timestamp: now - DAY },
  { kind: 'escalation', factory: f, issue: 1, fromRung: 1, toRung: 2, reason: 'x', timestamp: now - DAY },
  { kind: 'escalation', factory: f, issue: 2, fromRung: 0, toRung: 1, reason: 'x', timestamp: now - DAY },
  { kind: 'run_progress', factory: f, issue: 3, stage: 'worker_round', round: 3, timestamp: now - DAY },
  { kind: 'run_progress', factory: f, issue: 4, stage: 'worker_round', round: 2, timestamp: now - DAY },
  { kind: 'run_progress', factory: f, issue: 3, stage: 'needs_you', timestamp: now - DAY },
  { kind: 'ci_red', factory: f, pr: 9, cause: 'drift', timestamp: now - DAY },
  { kind: 'ci_red', factory: f, pr: 10, cause: 'other', timestamp: now - DAY },
  { kind: 'laya_fallback', factory: f, phase: 'started', timestamp: now - DAY },
  { kind: 'laya_fallback', factory: f, phase: 'recovered', timestamp: now - DAY },
];

describe('collectFactoryStats', () => {
  it('counts each category', () => {
    expect(collectFactoryStats(log(fixture), now)).toEqual({
      rescues: 2,
      multiRoundTickets: 1,
      ciRedByCause: { drift: 1, other: 1 },
      needsYou: 1,
      layaFallbacks: 1,
      driftReverts: 1,
    });
  });

  it('ignores events older than 7 days', () => {
    const old: Event[] = [
      { kind: 'escalation', factory: f, issue: 1, fromRung: 0, toRung: 1, reason: 'x', timestamp: now - 8 * DAY },
      { kind: 'escalation', factory: f, issue: 2, fromRung: 0, toRung: 1, reason: 'x', timestamp: now - 6 * DAY },
    ];
    expect(collectFactoryStats(log(old), now).rescues).toBe(1);
  });
});

describe('factoryHealthLines', () => {
  it('is empty with no history', () => {
    expect(factoryHealthLines(log([]), now)).toEqual([]);
  });

  it('never goes over the line cap', () => {
    const many: Event[] = [];
    for (let i = 0; i < 500; i++) {
      many.push({ kind: 'escalation', factory: f, issue: i, fromRung: 0, toRung: 1, reason: 'x', timestamp: now - DAY });
      many.push({ kind: 'ci_red', factory: f, pr: i, cause: 'other', timestamp: now - DAY });
    }
    expect(factoryHealthLines(log(many), now).length).toBeLessThanOrEqual(FACTORY_HEALTH_MAX_LINES);
    expect(factoryHealthLines(log(fixture), now).length).toBeLessThanOrEqual(FACTORY_HEALTH_MAX_LINES);
  });
});
