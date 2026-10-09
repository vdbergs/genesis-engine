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
  { kind: 'run_progress', factory: f, issue: 3, stage: 'needs_you', reason: 'other', timestamp: now - DAY },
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
      needsYouByReason: { other: 1 },
      layaFallbacks: 1,
      driftReverts: 0,
      tickets: { ciRed: ['PR #9', 'PR #10'], drift: ['PR #9'], needsYou: ['#3'], driftReverts: [] },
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

describe('per-ticket counting', () => {
  it('counts one drift event as drift and red CI only', () => {
    const s = collectFactoryStats(log([{ kind: 'ci_red', factory: f, pr: 9, issue: 5, cause: 'drift', timestamp: now - DAY }]), now);
    expect(s.ciRedByCause).toEqual({ drift: 1 });
    expect(s.tickets.drift).toEqual(['#5']);
    expect(s.needsYou).toBe(0);
    expect(s.driftReverts).toBe(0);
  });

  it('counts the same red CI event once per ticket and round, again after a new round', () => {
    const red = (t: number): Event => ({ kind: 'ci_red', factory: f, pr: 9, issue: 5, cause: 'other', timestamp: now - t });
    const round = (n: number, t: number): Event => ({ kind: 'run_progress', factory: f, issue: 5, stage: 'worker_round', round: n, timestamp: now - t });
    expect(collectFactoryStats(log([round(1, 5000), red(4000), red(3000)]), now).ciRedByCause).toEqual({ other: 1 });
    expect(collectFactoryStats(log([round(1, 5000), red(4000), round(2, 3000), red(2000)]), now).ciRedByCause).toEqual({ other: 2 });
  });

  it('counts a PR-keyed red CI once per PR', () => {
    const red: Event = { kind: 'ci_red', factory: f, pr: 9, cause: 'other', timestamp: now - DAY };
    expect(collectFactoryStats(log([red, { ...red, timestamp: now - 1000 }]), now).ciRedByCause).toEqual({ other: 1 });
  });

  it('adds nothing to red CI for a needs-you event', () => {
    const s = collectFactoryStats(log([{ kind: 'run_progress', factory: f, issue: 7, stage: 'needs_you', reason: 'other', timestamp: now - DAY }]), now);
    expect(s.ciRedByCause).toEqual({});
    expect(s.needsYou).toBe(1);
  });

  it('lists the ticket numbers behind each counter', () => {
    const events: Event[] = [
      { kind: 'ci_red', factory: f, pr: 20, issue: 12, cause: 'drift', timestamp: now - DAY },
      { kind: 'ci_red', factory: f, pr: 21, issue: 15, cause: 'other', timestamp: now - DAY },
      { kind: 'ci_red', factory: f, pr: 22, cause: 'other', timestamp: now - DAY },
      { kind: 'run_progress', factory: f, issue: 8, stage: 'needs_you', reason: 'other', timestamp: now - DAY },
    ];
    const s = collectFactoryStats(log(events), now);
    expect(s.tickets).toEqual({ ciRed: ['#12', '#15', 'PR #22'], drift: ['#12'], needsYou: ['#8'], driftReverts: [] });
    const text = factoryHealthLines(log(events), now).join('\n');
    expect(text).toContain('#12, #15, PR #22');
    expect(text).toContain('Needs-you: 1 (other 1) — #8');
    expect(text).toContain('Drift: 1 — #12');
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

describe('needs-you reasons', () => {
  const needsYou = (issue: number, reason?: string): Event =>
    ({ kind: 'run_progress', factory: f, issue, stage: 'needs_you', ...(reason ? { reason } : {}), timestamp: now - DAY }) as Event;

  it('counts needs-you by reason, once per ticket per round, with old events as other', () => {
    const events = [needsYou(1, 'drift'), needsYou(1, 'drift'), needsYou(2, 'drift'), needsYou(3, 'limit-hit'), needsYou(4)];
    expect(collectFactoryStats(log(events), now).needsYouByReason).toEqual({ drift: 2, 'limit-hit': 1, other: 1 });
  });

  it('puts the top 3 reasons, sorted, on the Needs-you health line', () => {
    const events = [
      ...[1, 2, 3].map((i) => needsYou(i, 'drift')),
      ...[4, 5].map((i) => needsYou(i, 'limit-hit')),
      needsYou(6, 'plan-rejected'),
      needsYou(7, 'check-failed-3x'),
      needsYou(8, 'other'),
    ];
    const line = factoryHealthLines(log(events), now).find((l) => l.startsWith('- Needs-you'));
    expect(line).toContain('(drift 3, limit-hit 2, check-failed-3x 1)');
  });

  it('keeps the reasons inside the line budget when every stat is non-zero', () => {
    const events: Event[] = [
      ...fixture,
      { kind: 'ci_red', factory: f, pr: 11, issue: 5, cause: 'drift', timestamp: now - DAY },
      needsYou(30, 'drift'),
    ];
    const lines = factoryHealthLines(log(events), now);
    expect(lines.length).toBeLessThanOrEqual(FACTORY_HEALTH_MAX_LINES);
    expect(lines.some((l) => l.includes('drift 1'))).toBe(true);
  });
});
