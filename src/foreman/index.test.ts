import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { FakeNotifier } from '../notify/fake.js';
import { StaffLog, type StaffMember } from '../staff/index.js';
import { coolingText } from '../board/owner.js';
import { FOREMAN_DEFAULTS, createForeman, foremanCheck, foremanConfig, summaryText, ticketLine } from './index.js';

const MIN = 60_000;
const NOW = 1_000 * MIN;

function member(over: Partial<StaffMember>): StaffMember {
  return {
    id: 's-1',
    role: 'worker',
    model: 'sonnet',
    issue: 390,
    title: 'Recycling yard',
    round: 1,
    status: 'working',
    startedAt: NOW - 10 * MIN,
    endedAt: null,
    lastActivityAt: NOW - MIN,
    turns: 5,
    tokens: { input: 0, output: 0 },
    lastLine: 'Edit: src/world/town.ts',
    outcome: null,
    ...over,
  };
}

const check = (working: StaffMember[], over: { failed?: number; active?: { number: number; title: string }[]; ended?: number } = {}) =>
  foremanCheck({
    working,
    active: over.active ?? [],
    failedChecks: () => over.failed ?? 0,
    lastEndedAt: () => over.ended,
    now: NOW,
    config: FOREMAN_DEFAULTS,
  });

describe('foremanCheck cooldowns', () => {
  it('says why a ticket waits, with the end time', () => {
    const until = NOW + 20 * MIN;
    const tickets = foremanCheck({
      working: [],
      active: [],
      cooling: [
        { number: 465, title: 'Failed', until },
        { number: 466, title: 'Over', until: NOW - MIN },
      ],
      failedChecks: () => 0,
      lastEndedAt: () => undefined,
      now: NOW,
      config: FOREMAN_DEFAULTS,
    });
    expect(tickets).toHaveLength(1);
    const line = ticketLine(tickets[0]!);
    expect(line).toBe(`#465 ${coolingText(until)}`);
    expect(line).toMatch(/^#465 cooling down after a failure until \d\d:\d\d$/);
  });
});

describe('foremanCheck', () => {
  it('reports a busy agent as moving, with its step, minutes and last action', () => {
    const [ticket] = check([member({})]);
    expect(ticket).toMatchObject({ issue: 390, role: 'worker', status: 'ok', minutes: 10, idleMinutes: 1, last: 'Edit: src/world/town.ts' });
    expect(ticketLine(ticket!)).toBe('#390 worker r1 (sonnet), 10 min in step, active 1 min ago: Edit: src/world/town.ts. OK');
  });

  it('marks a long step slow, then stuck', () => {
    expect(check([member({ startedAt: NOW - 50 * MIN })])[0]).toMatchObject({ status: 'slow', reason: '50 min in this step' });
    expect(check([member({ startedAt: NOW - 120 * MIN })])[0]).toMatchObject({ status: 'stuck', reason: '120 min in this step' });
  });

  it('marks a silent agent stuck, giving a test run or slot wait twice as long', () => {
    expect(check([member({ lastActivityAt: NOW - 20 * MIN })])[0]).toMatchObject({ status: 'stuck', reason: 'no activity for 20 min' });
    expect(check([member({ lastActivityAt: NOW - 20 * MIN, lastLine: 'Running the full tests (verify)' })])[0]!.status).toBe('ok');
    expect(check([member({ role: 'checks', lastActivityAt: NOW - 20 * MIN, lastLine: null })])[0]!.status).toBe('ok');
    expect(check([member({ lastActivityAt: NOW - 31 * MIN, lastLine: 'Waiting for a test slot (2 checks running)' })])[0]!.status).toBe('stuck');
  });

  it('marks a worker whose full check failed three times this round stuck', () => {
    expect(check([member({})], { failed: 3 })[0]).toMatchObject({ status: 'stuck', reason: 'the full check failed 3 times this round' });
  });

  it('reports a ticket in progress on the board with no agent on it, and ignores factory work (issue 0)', () => {
    const tickets = check([member({ issue: 0, role: 'auditor' })], { active: [{ number: 410, title: 'Lunch' }], ended: NOW - 30 * MIN });
    expect(tickets).toEqual([expect.objectContaining({ issue: 410, role: 'none', status: 'stuck', idleMinutes: 30 })]);
    expect(check([], { active: [{ number: 410, title: 'Lunch' }], ended: NOW - 2 * MIN })).toEqual([]);
  });

  it('summarises the counts', () => {
    const tickets = check([member({}), member({ issue: 391, startedAt: NOW - 50 * MIN }), member({ issue: 392, lastActivityAt: NOW - 40 * MIN })]);
    expect(summaryText(tickets)).toBe('3 tickets: 1 moving, 1 slow, 1 stuck');
    expect(summaryText([])).toBe('No tickets in progress');
  });
});

describe('createForeman', () => {
  it('records its report on the staff board and notifies about a stuck ticket once', async () => {
    let clock = NOW;
    const db = new DatabaseSync(':memory:');
    const staff = new StaffLog({ db, now: () => clock });
    const worker = staff.start({ issue: 390, title: 'Recycling yard', role: 'worker', model: 'opus', round: 2 });
    worker.line('test', 'Tests failed\n…timed out');
    worker.line('test', 'Tests failed\n…timed out');
    worker.line('test', 'Tests failed\n…timed out');
    const notifier = new FakeNotifier();
    const foreman = createForeman({ staff, activeTickets: async () => [], notifier, config: FOREMAN_DEFAULTS, now: () => clock });

    const tickets = await foreman.check();
    expect(tickets[0]).toMatchObject({ issue: 390, status: 'stuck' });
    const report = staff.view().recent.find((m) => m.role === 'foreman');
    expect(report).toMatchObject({ issue: 0, status: 'done', outcome: '1 ticket: 0 moving, 1 stuck' });
    expect(staff.detail(report!.id)!.lines.map((l) => l.text)).toEqual([
      '#390 worker r2 (opus), 0 min in step, active just now: Tests failed. STUCK: the full check failed 3 times this round',
    ]);
    expect(notifier.messages).toHaveLength(1);
    expect(notifier.messages[0]).toMatchObject({ type: 'foreman_alert' });

    clock += 10 * MIN;
    await foreman.check();
    expect(notifier.messages).toHaveLength(1);
  });

  it('uses the shipped config', () => {
    expect(foremanConfig(testConfig())).toMatchObject({ interval_minutes: 10, round_limit_minutes: 60 });
  });
});
