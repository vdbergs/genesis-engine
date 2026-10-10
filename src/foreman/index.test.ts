import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { FakeNotifier } from '../notify/fake.js';
import { StaffLog, type StaffMember } from '../staff/index.js';
import { coolingText } from '../board/owner.js';
import type { Event } from '../events/types.js';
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

  it('records line_stalled once with the line and ticket, and line_resumed when activity returns', async () => {
    let clock = NOW;
    const staff = new StaffLog({ db: new DatabaseSync(':memory:'), now: () => clock });
    const worker = staff.start({ issue: 390, title: 'Recycling yard', role: 'worker', model: 'opus', round: 1 });
    const recorded: Event[] = [];
    const foreman = createForeman({
      staff,
      activeTickets: async () => [],
      events: { record: (e) => recorded.push(e) },
      factory: 'f',
      lineOf: () => 2,
      config: FOREMAN_DEFAULTS,
      now: () => clock,
    });

    clock += 20 * MIN;
    await foreman.check();
    expect(recorded).toEqual([{ kind: 'line_stalled', factory: 'f', line: 2, ticket: 390, timestamp: clock }]);
    clock += 10 * MIN;
    await foreman.check();
    expect(recorded).toHaveLength(1);

    worker.line('status', 'Edit: src/a.ts');
    await foreman.check();
    expect(recorded.map((e) => e.kind)).toEqual(['line_stalled', 'line_resumed']);
    expect(recorded[1]).toMatchObject({ line: 2, ticket: 390 });
  });

  it('records line_resumed when a stalled round is stopped', async () => {
    let clock = NOW;
    const staff = new StaffLog({ db: new DatabaseSync(':memory:'), now: () => clock });
    const worker = staff.start({ issue: 390, title: 'Recycling yard', role: 'worker', model: 'opus', round: 1 });
    const recorded: Event[] = [];
    const foreman = createForeman({ staff, activeTickets: async () => [], events: { record: (e) => recorded.push(e) }, config: FOREMAN_DEFAULTS, now: () => clock });
    clock += 20 * MIN;
    await foreman.check();
    worker.end('failed', 'stopped');
    await foreman.check();
    expect(recorded.map((e) => e.kind)).toEqual(['line_stalled', 'line_resumed']);
  });

  it.each([
    ['done', 'tests passed'],
    ['failed', 'time limit'],
  ] as const)('leaves no stalled line once its ticket ends %s (%s), and does not stall it again', async (status, outcome) => {
    let clock = NOW;
    const staff = new StaffLog({ db: new DatabaseSync(':memory:'), now: () => clock });
    const worker = staff.start({ issue: 390, title: 'Recycling yard', role: 'worker', model: 'opus', round: 1 });
    const recorded: Event[] = [];
    const foreman = createForeman({ staff, activeTickets: async () => [], events: { record: (e) => recorded.push(e) }, lineOf: () => 2, config: FOREMAN_DEFAULTS, now: () => clock });
    clock += 20 * MIN;
    await foreman.check();
    await foreman.check();
    expect(recorded.map((e) => e.kind)).toEqual(['line_stalled']);

    worker.end(status, outcome);
    await foreman.check();
    clock += 20 * MIN;
    await foreman.check();
    expect(recorded.map((e) => e.kind)).toEqual(['line_stalled', 'line_resumed']);
    expect(recorded[1]).toMatchObject({ line: 2, ticket: 390 });
  });

  it('uses the shipped config', () => {
    expect(foremanConfig(testConfig())).toMatchObject({ interval_minutes: 10, round_limit_minutes: 60 });
  });
});

describe('stalled marker on a line', () => {
  const markedLines = (recorded: Event[]) => {
    const marked = new Set<number>();
    for (const e of recorded) {
      if (e.kind === 'line_stalled' && e.line !== undefined) marked.add(e.line);
      if (e.kind === 'line_resumed' && e.line !== undefined) marked.delete(e.line);
    }
    return marked;
  };

  function setup() {
    let clock = NOW;
    const staff = new StaffLog({ db: new DatabaseSync(':memory:'), now: () => clock });
    const worker = staff.start({ issue: 390, title: 'Recycling yard', role: 'worker', model: 'opus', round: 1 });
    const recorded: Event[] = [];
    const foreman = createForeman({ staff, activeTickets: async () => [], events: { record: (e) => recorded.push(e) }, lineOf: () => 2, config: FOREMAN_DEFAULTS, now: () => clock });
    return { worker, recorded, foreman, advance: (minutes: number) => (clock += minutes * MIN) };
  }

  it('marks the line stalled after two checks with no progress', async () => {
    const { recorded, foreman, advance } = setup();
    advance(20);
    await foreman.check();
    await foreman.check();
    expect(markedLines(recorded)).toEqual(new Set([2]));
    expect(recorded.filter((e) => e.kind === 'line_stalled')).toHaveLength(1);
  });

  it('clears the marker on the next check that finds progress', async () => {
    const { worker, recorded, foreman, advance } = setup();
    advance(20);
    await foreman.check();
    await foreman.check();
    expect(markedLines(recorded)).toEqual(new Set([2]));

    worker.line('status', 'Edit: src/a.ts');
    await foreman.check();
    expect(markedLines(recorded).size).toBe(0);
  });

  it.each([
    ['done', 'merged'],
    ['failed', 'parked'],
  ] as const)('never keeps a stalled marker once the ticket is %s', async (status, outcome) => {
    const { worker, recorded, foreman, advance } = setup();
    advance(20);
    await foreman.check();
    await foreman.check();
    expect(markedLines(recorded)).toEqual(new Set([2]));

    worker.end(status, outcome);
    await foreman.check();
    expect(markedLines(recorded).size).toBe(0);
    advance(20);
    await foreman.check();
    expect(markedLines(recorded).size).toBe(0);
    expect(recorded.filter((e) => e.kind === 'line_stalled')).toHaveLength(1);
  });
});

describe('createForeman fixes', () => {
  const PROCESSES = [
    { pid: 11, command: 'node vite --port 5173', cwd: 'E:\\SoftwareFactory\\.genesis\\worktrees\\issue-465' },
    { pid: 12, command: 'node vitest run', cwd: 'E:\\SoftwareFactory\\.genesis\\worktrees\\issue-4650' },
    { pid: 13, command: 'node playwright test E:/SoftwareFactory/.genesis/worktrees/issue-465/e2e' },
    { pid: 14, command: 'node vite --port 5174', cwd: 'E:\\SoftwareFactory\\.genesis\\worktrees\\issue-466' },
    { pid: 15, command: 'chrome.exe' },
  ];
  const setup = (over: Partial<Parameters<typeof createForeman>[0]> = {}) => {
    const db = new DatabaseSync(':memory:');
    const staff = new StaffLog({ db, now: () => NOW });
    const events: Event[] = [];
    const requeued: number[] = [];
    const cleared: number[] = [];
    const incidents: { title: string; body: string }[] = [];
    const killed: number[] = [];
    const foreman = createForeman({
      staff,
      activeTickets: async () => [],
      config: FOREMAN_DEFAULTS,
      now: () => NOW,
      factory: 'f',
      events: { record: (e) => events.push(e) },
      requeue: async (n) => void requeued.push(n),
      clearStageLabels: async (n) => void cleared.push(n),
      openIncident: async (title, body) => void incidents.push({ title, body }),
      holders: { list: async () => PROCESSES, kill: (pid) => void killed.push(pid) },
      ...over,
    });
    const lines = () => staff.detail(staff.view().recent.find((m) => m.role === 'foreman')!.id)!.lines.map((l) => l.text);
    return { foreman, events, requeued, cleared, incidents, killed, lines };
  };

  it('stops the processes holding a folder on EPERM, then requeues the ticket and logs it', async () => {
    const t = setup({ setupFailures: async () => [{ issue: 465, error: "EPERM: operation not permitted, rmdir 'issue-465'", holders: [15] }] });
    await t.foreman.check();
    expect(t.killed.sort()).toEqual([11, 13, 15]);
    expect(t.requeued).toEqual([465]);
    expect(t.lines().join('\n')).toMatch(/Fix: #465 worktree setup hit EPERM: stopped 11/);
    expect(t.events).toEqual([expect.objectContaining({ kind: 'foreman_fix', fix: 'holder_stopped', ticket: 465 })]);
  });

  it('leaves other setup failures alone', async () => {
    const t = setup({ setupFailures: async () => [{ issue: 465, error: 'fatal: not a git repository' }] });
    await t.foreman.check();
    expect(t.killed).toEqual([]);
    expect(t.requeued).toEqual([]);
  });

  it('clears the stage labels of a stageless ticket and requeues it', async () => {
    const t = setup({ activeTickets: async () => [{ number: 410, title: 'Lunch' }] });
    await t.foreman.check();
    expect(t.cleared).toEqual([410]);
    expect(t.requeued).toEqual([410]);
    expect(t.events).toEqual([expect.objectContaining({ fix: 'stageless_requeued', ticket: 410 })]);
    expect(t.lines().join('\n')).toMatch(/Fix: #410 had no agent/);
  });

  it('leaves a stageless ticket alone while it is younger than idle_minutes', async () => {
    const staff = new StaffLog({ db: new DatabaseSync(':memory:'), now: () => NOW });
    const young = Object.assign(Object.create(staff), { lastEndedAt: () => NOW - 60_000 });
    const t = setup({ staff: young, activeTickets: async () => [{ number: 410, title: 'Lunch' }] });
    await t.foreman.check();
    expect(t.cleared).toEqual([]);
    expect(t.requeued).toEqual([]);
  });

  it('keeps the stage labels when the requeue is refused', async () => {
    const t = setup({
      activeTickets: async () => [{ number: 410, title: 'Lunch' }],
      requeue: async () => {
        throw new Error('#410 is being worked');
      },
    });
    await t.foreman.check();
    expect(t.cleared).toEqual([]);
    expect(t.events).toEqual([]);
  });

  it('opens one incident when three tickets fail on the same untouched file, and none on a repeat', async () => {
    const fail = (issue: number, changed: string[] = []) => ({ issue, check: 'tsc', files: ['src/a.ts'], changed });
    const t = setup({ checkFailures: async () => [fail(1), fail(2), fail(3)] });
    await t.foreman.check();
    await t.foreman.check();
    expect(t.incidents).toHaveLength(1);
    expect(t.incidents[0]!.body).toMatch(/#1, #2, #3/);
    expect(t.events).toEqual([expect.objectContaining({ fix: 'incident_opened' })]);
  });

  it('opens no incident for two tickets, or when one of them changed the file', async () => {
    const fail = (issue: number, changed: string[] = []) => ({ issue, check: 'tsc', files: ['src/a.ts'], changed });
    const two = setup({ checkFailures: async () => [fail(1), fail(2)] });
    await two.foreman.check();
    const touched = setup({ checkFailures: async () => [fail(1), fail(2), fail(3, ['src/a.ts'])] });
    await touched.foreman.check();
    expect(two.incidents).toEqual([]);
    expect(touched.incidents).toEqual([]);
  });
});
