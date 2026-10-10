import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import type { Event } from '../events/types.js';
import { StaffLog } from '../staff/index.js';
import { formatAuditFacts, formatTurnLimits, gatherAuditFacts } from './facts.js';

const SINCE = Date.UTC(2026, 9, 9, 8, 0, 0);
const UNTIL = SINCE + 2 * 3_600_000;

describe('gatherAuditFacts', () => {
  let dir: string;
  let db: DatabaseSync;
  let clock: number;
  let eventLog: EventLog;
  let staff: StaffLog;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'audit-facts-'));
    db = new DatabaseSync(':memory:');
    clock = SINCE;
    eventLog = new EventLog({ stateDir: dir });
    staff = new StaffLog({ db, now: () => clock });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const progress = (issue: number, stage: string, timestamp: number, extra: object = {}) =>
    eventLog.record({ kind: 'run_progress', factory: 'f', issue, stage, timestamp, ...extra } as Event);

  const session = (role: 'worker' | 'critic' | 'planner' | 'foreman', startAt: number, endAt: number, status: 'done' | 'failed', outcome: string, issue = 1) => {
    clock = startAt;
    const s = staff.start({ issue, title: 'T', role, model: 'sonnet' });
    clock = endAt;
    s.end(status, outcome);
  };

  it('groups failed sessions by role and reason, with tickets and the retry-time total', () => {
    session('worker', SINCE + 1000, SINCE + 61_000, 'failed', 'self-check failed', 7);
    session('worker', SINCE + 1000, SINCE + 31_000, 'failed', 'timeout', 9);
    session('worker', SINCE + 1000, SINCE + 46_000, 'failed', 'timeout', 7);
    session('critic', SINCE + 1000, SINCE + 2000, 'failed', 'crash: boom', 12);
    session('worker', SINCE + 1000, SINCE + 900_000, 'done', 'ok', 3);

    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(facts.failedSessions.groups).toEqual([
      { role: 'critic', reason: 'crash', count: 1, tickets: ['#12'] },
      { role: 'worker', reason: 'self_check', count: 1, tickets: ['#7'] },
      { role: 'worker', reason: 'timeout', count: 2, tickets: ['#7', '#9'] },
    ]);
    expect(facts.failedSessions.retryMs).toBe(136_000);
    const text = formatAuditFacts(facts);
    expect(text).toContain('Failed sessions: 4');
    expect(text).toContain('- worker / timeout: 2 (#7, #9)');
    expect(text).toContain('Retry time: 136s');
  });

  it('says there are no failed sessions when none failed', () => {
    session('worker', SINCE + 1000, SINCE + 2000, 'done', 'ok');
    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(formatAuditFacts(facts)).toContain('Failed sessions: none');
  });

  it('counts plan verdicts from plan_verdict events, with reject counts per reason code', () => {
    const planVerdict = (session: string, verdict: 'approve' | 'reject' | 'split', timestamp: number, reason?: string) =>
      eventLog.record({ kind: 'plan_verdict', factory: 'f', issue: 7, revision: 1, session, verdict, ...(reason && { reason }), timestamp });
    planVerdict('s1', 'approve', SINCE + 1000);
    planVerdict('s2', 'reject', SINCE + 2000, 'too_big');
    planVerdict('s3', 'reject', SINCE + 3000, 'too_big');
    planVerdict('s4', 'reject', SINCE + 4000, 'missing_acceptance');
    planVerdict('s5', 'split', SINCE + 5000);
    planVerdict('old', 'approve', SINCE - 1000);
    // A plan_reviewer session that failed gave no verdict, so it is not counted.
    clock = SINCE + 6000;
    staff.start({ issue: 7, title: 'T', role: 'plan_reviewer', model: 'sonnet' }).end('failed', 'error');

    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });

    expect(facts.planVerdicts).toEqual({
      total: 5,
      approve: 1,
      reject: 3,
      split: 1,
      rejectByReason: { too_big: 2, missing_acceptance: 1 },
    });
    expect(formatAuditFacts(facts)).toContain(
      'Plan verdicts: 5 (approve 1, reject 3, split 1); rejects by reason: too_big 2, missing_acceptance 1',
    );
  });

  it('makes the plan verdict total equal the plan_reviewer sessions that gave a verdict', () => {
    const verdicts = [['approve'], ['reject', 'unclear_scope'], ['reject', 'duplicate']] as const;
    verdicts.forEach(([verdict, reason], i) => {
      clock = SINCE + (i + 1) * 1000;
      const s = staff.start({ issue: 7, title: 'T', role: 'plan_reviewer', model: 'sonnet' });
      eventLog.record({ kind: 'plan_verdict', factory: 'f', issue: 7, revision: i + 1, session: `s${i}`, verdict, ...(reason && { reason }), timestamp: clock });
      s.end('done', verdict);
    });
    clock = SINCE + 9000;
    staff.start({ issue: 7, title: 'T', role: 'plan_reviewer', model: 'sonnet' }).end('failed', 'error');

    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });

    expect(facts.sessions.byRole.plan_reviewer).toBe(4);
    const gaveVerdict = staff.endedSince(SINCE, UNTIL).filter((s) => s.role === 'plan_reviewer' && s.status === 'done').length;
    expect(facts.planVerdicts.total).toBe(gaveVerdict);
    expect(facts.planVerdicts.rejectByReason).toEqual({ unclear_scope: 1, duplicate: 1 });
  });

  it('counts rounds, failures, verdicts, timings and needs-you reasons in the period', () => {
    progress(7, 'worker_round', SINCE + 1000, { round: 1 });
    progress(7, 'worker_round', SINCE + 2000, { round: 2 });
    progress(7, 'worker_round', SINCE + 3000, { round: 3 });
    progress(8, 'worker_round', SINCE + 4000, { round: 1 });
    progress(7, 'needs_you', SINCE + 5000, { reason: 'ci-red' });
    progress(8, 'needs_you', SINCE + 6000, { reason: 'ci-red' });
    progress(9, 'needs_you', SINCE + 7000, { reason: 'conflict' });
    progress(8, 'merged', SINCE + 8000);
    session('worker', SINCE + 10_000, SINCE + 70_000, 'failed', 'turn limit');
    session('worker', SINCE + 10_000, SINCE + 130_000, 'done', 'pr opened');
    session('critic', SINCE + 20_000, SINCE + 50_000, 'done', 'reject');

    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(facts.rounds.total).toBe(4);
    expect(facts.rounds.multiRoundTickets).toEqual(['#7']);
    expect(facts.needsYou).toEqual({ total: 3, byReason: { 'ci-red': 2, conflict: 1 } });
    expect(facts.merged).toBe(1);
    expect(facts.sessions.total).toBe(3);
    expect(facts.sessions.failed).toBe(1);
    expect(facts.sessions.byRole).toEqual({ worker: 2, critic: 1 });
    expect(facts.sessions.byOutcome).toEqual({ 'turn limit': 1, 'pr opened': 1, reject: 1 });
    expect(facts.timings.worker).toEqual({ count: 2, avgMs: 90_000, maxMs: 120_000 });

    const text = formatAuditFacts(facts);
    expect(text).toContain('Worker rounds: 4');
    expect(text).toContain('ci-red 2');
  });

  it('includes since and excludes until, and ignores everything outside the period', () => {
    progress(1, 'worker_round', SINCE - 1);
    progress(2, 'worker_round', SINCE);
    progress(3, 'worker_round', UNTIL - 1);
    progress(4, 'worker_round', UNTIL);
    session('worker', SINCE - 5000, SINCE - 1, 'failed', 'x');
    session('worker', SINCE - 5000, SINCE, 'done', 'x');
    session('worker', UNTIL - 5000, UNTIL, 'failed', 'x');

    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(Object.keys(facts.rounds.byTicket).sort()).toEqual(['#2', '#3']);
    expect(facts.sessions.total).toBe(1);
    expect(facts.sessions.failed).toBe(0);
  });

  const turnLimit = (issue: number, timestamp: number, turns: number, lastStep: string, role = 'worker') =>
    eventLog.record({ kind: 'turn_limit', factory: 'f', issue, role, turns, lastStep, timestamp });

  it('groups turn-limit hits by ticket and role and flags repeated tickets', () => {
    turnLimit(8, SINCE + 3000, 30, 'Edit');
    turnLimit(7, SINCE + 1000, 40, 'Read');
    turnLimit(7, SINCE + 2000, 40, 'Bash');
    turnLimit(9, SINCE - 1, 40, 'Bash');
    turnLimit(9, UNTIL, 40, 'Bash');

    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(facts.turnLimits.total).toBe(3);
    expect(facts.turnLimits.groups).toEqual([
      { ticket: '#7', role: 'worker', hits: 2, lastStep: 'Bash', turns: [40, 40] },
      { ticket: '#8', role: 'worker', hits: 1, lastStep: 'Edit', turns: [30] },
    ]);
    expect(facts.turnLimits.repeatedTickets).toEqual(['#7']);

    const text = formatAuditFacts(facts);
    expect(text).toContain('Turn-limit hits: 3');
    expect(text).toContain('- #7 worker: 2 hits (repeated), turns 40/40, last step Bash');
    expect(text).toContain('- #8 worker: 1 hit, turns 30, last step Edit');
  });

  it('formats the turn-limit section in ticket order, marking only repeated tickets', () => {
    turnLimit(8, SINCE + 3000, 30, 'Edit');
    turnLimit(7, SINCE + 1000, 40, 'Read');
    turnLimit(7, SINCE + 2000, 40, 'Bash');
    turnLimit(7, SINCE + 4000, 20, 'Grep', 'critic');

    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(formatTurnLimits(facts.turnLimits)).toEqual([
      'Turn-limit hits: 4',
      '- #7 critic: 1 hit (repeated), turns 20, last step Grep',
      '- #7 worker: 2 hits (repeated), turns 40/40, last step Bash',
      '- #8 worker: 1 hit, turns 30, last step Edit',
    ]);
  });

  it('prints an empty turn-limit section when there are no hits', () => {
    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(facts.turnLimits).toEqual({ total: 0, groups: [], repeatedTickets: [] });
    expect(formatAuditFacts(facts)).toContain('Turn-limit hits: none');
    expect(formatTurnLimits(facts.turnLimits)).toEqual(['Turn-limit hits: none']);
  });

  it('counts foreman idle polls and their share of foreman sessions', () => {
    session('foreman', SINCE + 1000, SINCE + 1000, 'done', 'no tickets in progress', 0);
    session('foreman', SINCE + 2000, SINCE + 2000, 'done', 'no tickets in progress', 0);
    session('foreman', SINCE + 3000, SINCE + 3000, 'done', 'no tickets in progress', 0);
    session('foreman', SINCE + 4000, SINCE + 5000, 'done', 'started #5', 5);
    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(facts.foreman).toEqual({ total: 4, idle: 3, idleShare: 0.75 });
    expect(formatAuditFacts(facts)).toContain('Foreman idle polls: 3 of 4 (75%)');
  });

  it('measures time to merge from the first planner start to the merge', () => {
    session('planner', SINCE + 1000, SINCE + 2000, 'done', 'ok', 5);
    session('planner', SINCE + 5000, SINCE + 6000, 'done', 'ok', 5);
    progress(5, 'merged', SINCE + 61_000);
    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(facts.timeToMerge.tickets).toEqual([{ ticket: '#5', ms: 60_000 }]);
    expect(formatAuditFacts(facts)).toContain('- #5: 60s');
  });

  it('computes the average and longest time to merge over several tickets', () => {
    [[3, 60], [1, 120], [2, 300]].forEach(([issue, secs]) => {
      session('planner', SINCE + 1000, SINCE + 1500, 'done', 'ok', issue);
      progress(issue, 'merged', SINCE + 1000 + secs * 1000);
    });
    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(facts.timeToMerge.tickets.map((t) => t.ticket)).toEqual(['#1', '#2', '#3']);
    expect(facts.timeToMerge.avgMs).toBe(160_000);
    expect(facts.timeToMerge.maxMs).toBe(300_000);
    expect(formatAuditFacts(facts)).toContain('time to merge: avg 160s, longest 300s');
  });

  it('says none merged when nothing merged', () => {
    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(formatAuditFacts(facts)).toContain('Time to merge: none merged');
  });

  it('is all zeros for an empty period', () => {
    const facts = gatherAuditFacts({ eventLog, staff, since: SINCE, until: UNTIL });
    expect(facts.rounds.total).toBe(0);
    expect(facts.sessions.total).toBe(0);
    expect(formatAuditFacts(facts)).toContain('Needs-you: 0');
  });
});
