/** The staff log on the board database: sessions, lines, the view and cleanup. */

import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_DETAIL_LINES, MAX_LINE_TEXT, MAX_RECENT, MAX_SESSION_LINES, STAFF_RETENTION_MS, StaffLog, verdictText } from './index.js';

describe('StaffLog', () => {
  let db: DatabaseSync;
  let clock: number;
  let staff: StaffLog;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    clock = 1_000;
    staff = new StaffLog({ db, now: () => (clock += 1) });
  });

  afterEach(() => {
    db.close();
  });

  const start = (issue = 7, role: 'worker' | 'reviewer' = 'worker') =>
    staff.start({ issue, title: `Ticket ${issue}`, role, model: 'sonnet', round: role === 'worker' ? 2 : undefined });

  it('records a session with its lines, progress and outcome', () => {
    const session = start();
    session.line('status', 'Started round 2 on sonnet');
    session.line('tool', 'Bash: npm test');
    session.progress({ turns: 3, tokens: { input: 100, output: 20 } });
    session.end('done', 'tests passed');

    const detail = staff.detail('s-1')!;
    expect(detail.member).toMatchObject({
      id: 's-1',
      role: 'worker',
      model: 'sonnet',
      issue: 7,
      title: 'Ticket 7',
      round: 2,
      status: 'done',
      turns: 3,
      tokens: { input: 100, output: 20 },
      lastLine: 'Bash: npm test',
      outcome: 'tests passed',
    });
    expect(detail.member.endedAt).not.toBeNull();
    expect(detail.member.lastActivityAt).toBe(detail.lines[1]!.at);
    expect(detail.lines.map((l) => [l.kind, l.text])).toEqual([
      ['status', 'Started round 2 on sonnet'],
      ['tool', 'Bash: npm test'],
    ]);
  });

  it('defaults the round to 1, and ignores lines and ends after the session ended', () => {
    const session = start(7, 'reviewer');
    session.end('done', 'approve');
    session.line('say', 'too late');
    session.end('failed', 'error');

    const detail = staff.detail('s-1')!;
    expect(detail.member).toMatchObject({ round: 1, status: 'done', outcome: 'approve', lastLine: null });
    expect(detail.lines).toEqual([]);
  });

  it('pages lines with the after cursor, at most 500 per call', () => {
    const session = start();
    for (let i = 0; i < 600; i++) session.line('say', `line ${i}`);

    const first = staff.detail('s-1')!;
    expect(first.lines).toHaveLength(MAX_DETAIL_LINES);
    expect(first.lines[0]!.text).toBe('line 0');
    const rest = staff.detail('s-1', first.lines.at(-1)!.id)!;
    expect(rest.lines.map((l) => l.text)).toEqual(Array.from({ length: 100 }, (_, i) => `line ${i + 500}`));
    expect(staff.detail('s-1', rest.lines.at(-1)!.id)!.lines).toEqual([]);
  });

  it('keeps at most 2000 lines per session, dropping the oldest', () => {
    const session = start();
    const other = start(8);
    other.line('say', 'kept');
    for (let i = 0; i < MAX_SESSION_LINES + 5; i++) session.line('say', `line ${i}`);

    const count = (db.prepare('SELECT COUNT(*) AS n FROM staff_lines WHERE session = 1').get() as { n: number }).n;
    expect(count).toBe(MAX_SESSION_LINES);
    expect(staff.detail('s-1')!.lines[0]!.text).toBe('line 5');
    expect(staff.detail('s-2')!.lines.map((l) => l.text)).toEqual(['kept']);
  });

  it('cuts long text with "…" and shows the first line, at most 160 characters, as the last line', () => {
    const session = start();
    session.line('output', `\n${'x'.repeat(5000)}\nsecond`);

    const line = staff.detail('s-1')!.lines[0]!;
    expect(line.text).toHaveLength(MAX_LINE_TEXT);
    expect(line.text.endsWith('…')).toBe(true);
    const last = staff.view().working[0]!.lastLine!;
    expect(last).toHaveLength(160);
    expect(last).toBe(`${'x'.repeat(159)}…`);
  });

  it('lists working sessions oldest first and at most 30 ended ones, newest first', () => {
    for (let i = 1; i <= MAX_RECENT + 2; i++) start(i).end('done', 'tests passed');
    start(100);
    start(101);

    const view = staff.view();
    expect(view.working.map((m) => m.issue)).toEqual([100, 101]);
    expect(view.recent).toHaveLength(MAX_RECENT);
    expect(view.recent[0]!.issue).toBe(MAX_RECENT + 2);
    expect(view.recent.at(-1)!.issue).toBe(3);
  });

  it('answers undefined for an unknown or malformed id', () => {
    expect(staff.detail('s-9')).toBeUndefined();
    expect(staff.detail('9')).toBeUndefined();
    expect(staff.detail('s-1; DROP TABLE staff_lines')).toBeUndefined();
  });

  it('marks sessions a dead process left working as stopped, and prunes sessions ended over 3 days ago', () => {
    const old = start(1);
    old.line('say', 'old work');
    old.end('done', 'tests passed');
    clock += STAFF_RETENTION_MS + 10;
    start(2).end('done', 'approve');
    start(3).line('say', 'working on it');

    // A new run process opens the same database.
    const restarted = new StaffLog({ db, now: () => (clock += 1) });
    restarted.markAbandoned();

    const view = restarted.view();
    expect(view.working).toEqual([]);
    expect(view.recent.map((m) => [m.issue, m.status, m.outcome])).toEqual([
      [3, 'stopped', 'stopped'],
      [2, 'done', 'approve'],
    ]);
    expect(restarted.detail('s-3')!.lines.map((l) => l.text)).toEqual(['working on it', 'Genesis restarted']);
    expect(restarted.detail('s-1')).toBeUndefined();
    expect((db.prepare('SELECT COUNT(*) AS n FROM staff_lines WHERE session = 1').get() as { n: number }).n).toBe(0);
  });

  it('line ids keep going up after old sessions are pruned, so a cursor never skips lines', () => {
    const first = start(1);
    first.line('say', 'a');
    first.end('done', 'x');
    clock += STAFF_RETENTION_MS + 10;
    staff.markAbandoned();
    start(2).line('say', 'b');
    expect(staff.detail('s-2')!.lines[0]!.id).toBeGreaterThan(1);
  });

  it('writes the verdict as "Approved" or "Rejected" with "- note" lines', () => {
    expect(verdictText('approve', [])).toBe('Approved');
    expect(verdictText('reject', ['Add a test', 'Fix the typo'])).toBe('Rejected\n- Add a test\n- Fix the typo');
  });

  it('never throws from a session when the database is gone', () => {
    const session = start();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    db.close();
    expect(() => {
      session.line('say', 'hello');
      session.progress({ turns: 1 });
      session.end('done', 'tests passed');
    }).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    db = new DatabaseSync(':memory:');
  });
});

describe('StaffLog.endedSince', () => {
  it('lists sessions that ended in [since, until), and holds the auditor roles', () => {
    const db = new DatabaseSync(':memory:');
    let clock = 100;
    const staff = new StaffLog({ db, now: () => clock });
    for (const [role, endAt] of [['worker', 99], ['auditor', 100], ['performance_reviewer', 199], ['worker', 200]] as const) {
      clock = endAt - 1;
      const s = staff.start({ issue: 0, title: 'Audit', role, model: 'haiku' });
      clock = endAt;
      s.end('done', 'ok');
    }
    const running = staff.start({ issue: 1, title: 'Still running', role: 'worker', model: 'haiku' });
    running.line('say', 'working');
    expect(staff.endedSince(100, 200).map((m) => m.role)).toEqual(['auditor', 'performance_reviewer']);
    db.close();
  });
});
