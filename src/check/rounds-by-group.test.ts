/**
 * Tests for the rounds line: the 3+ round share per category and per plan-size bucket, the two
 * worst groups in the genesis check output, and `no data` when nothing finished.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalBoard, boardDbPath } from '../board/index.js';
import { printChecks, type CheckReport } from './index.js';
import { checkRoundsByGroup, collectFinishedTickets, groupShares, planBucket } from './rounds-by-group.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-10-09T12:00:00Z');

let dir: string;
let board: LocalBoard;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rounds-by-group-'));
  board = new LocalBoard({ dbPath: boardDbPath(dir), repoRoot: dir, now: () => NOW - DAY_MS });
});

afterEach(() => {
  board.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A closed issue (as `closeIssue` leaves it) with `rounds` worker rounds logged on the day. */
function finish(category: string | undefined, planSteps: number | undefined, rounds: number, ageDays = 1): number {
  const ticket = board.addTicket({ title: `t${Math.random()}`, state: 'closed' });
  board.setTicketMeta(ticket.number, { category, planSteps });
  const events = Array.from({ length: rounds }, (_, i) => ({
    kind: 'run_progress',
    factory: 'f1',
    issue: ticket.number,
    stage: 'worker_round',
    round: i + 1,
    timestamp: NOW - ageDays * DAY_MS,
  }));
  const day = new Date(NOW - ageDays * DAY_MS).toISOString().split('T')[0];
  writeFileSync(join(dir, `events.${day}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n', { flag: 'a' });
  return ticket.number;
}

describe('planBucket', () => {
  it('puts step counts in 1-3, 4-6 and 7+, and leaves 0 out', () => {
    expect([1, 3, 4, 6, 7, 12].map(planBucket)).toEqual(['1-3', '1-3', '4-6', '4-6', '7+', '7+']);
    expect(planBucket(0)).toBeUndefined();
  });
});

describe('groupShares', () => {
  it('computes the 3+ round share per category', () => {
    for (const rounds of [1, 1, 2, 3]) finish('docs', 2, rounds);
    for (const rounds of [3, 4, 5, 1, 2]) finish('feature', 8, rounds);
    finish(undefined, undefined, 3);
    const shares = groupShares(collectFinishedTickets(board, dir, NOW));
    const byGroup = Object.fromEntries(shares.map((g) => [g.group, `${g.many}/${g.total}`]));
    expect(byGroup['category:docs']).toBe('1/4');
    expect(byGroup['category:feature']).toBe('3/5');
    expect(shares.find((g) => g.group === 'category:feature')?.share).toBeCloseTo(0.6);
    expect(Object.keys(byGroup).filter((g) => g.startsWith('category:')).sort()).toEqual(['category:docs', 'category:feature']);
  });

  it('puts tickets in the right plan-size bucket', () => {
    finish('docs', 1, 1);
    finish('docs', 3, 3);
    finish('docs', 4, 1);
    finish('docs', 6, 1);
    finish('docs', 7, 3);
    finish('docs', undefined, 3);
    const byGroup = Object.fromEntries(groupShares(collectFinishedTickets(board, dir, NOW)).map((g) => [g.group, `${g.many}/${g.total}`]));
    expect(byGroup['steps:1-3']).toBe('1/2');
    expect(byGroup['steps:4-6']).toBe('0/2');
    expect(byGroup['steps:7+']).toBe('1/1');
  });
});

describe('collectFinishedTickets', () => {
  it('leaves out tickets finished more than 7 days ago and tickets without rounds', () => {
    const old = new LocalBoard({ dbPath: ':memory:', repoRoot: dir, now: () => NOW - 8 * DAY_MS });
    old.addTicket({ title: 'old', state: 'closed' });
    expect(collectFinishedTickets(old, dir, NOW)).toEqual([]);
    old.close();
    board.addTicket({ title: 'no rounds', state: 'closed' });
    expect(collectFinishedTickets(board, dir, NOW)).toEqual([]);
  });

  it('counts rounds logged before the window, from the event log', () => {
    const number = finish('docs', 2, 3, 10);
    expect(collectFinishedTickets(board, dir, NOW)).toMatchObject([{ number, rounds: 3 }]);
  });

  it('leaves out incident tickets', () => {
    const incident = board.addTicket({ title: 'inc', state: 'closed', ticketKind: 'incident' });
    writeFileSync(join(dir, 'events.2026-10-08.jsonl'), JSON.stringify({ kind: 'run_progress', stage: 'worker_round', issue: incident.number, round: 3 }) + '\n');
    expect(collectFinishedTickets(board, dir, NOW)).toEqual([]);
  });
});

describe('checkRoundsByGroup', () => {
  it('names the two groups with the highest share', () => {
    // docs 2/2 = 100%, feature 1/2 = 50%, fix 0/2 = 0%; no plan sizes, so only categories are ranked.
    for (const rounds of [3, 4]) finish('docs', undefined, rounds);
    for (const rounds of [3, 1]) finish('feature', undefined, rounds);
    for (const rounds of [1, 2]) finish('fix', undefined, rounds);
    board.close();
    const result = checkRoundsByGroup(dir, dir, NOW);
    board = new LocalBoard({ dbPath: boardDbPath(dir), repoRoot: dir });
    expect(result.ok).toBe(true);
    expect(result.message).toBe('3+ rounds, worst: category:docs 100% (2/2), category:feature 50% (1/2)');
  });

  it('does not rank a group of one ticket', () => {
    finish('docs', undefined, 5);
    board.close();
    const result = checkRoundsByGroup(dir, dir, NOW);
    board = new LocalBoard({ dbPath: boardDbPath(dir), repoRoot: dir });
    expect(result.message).toBe('no data');
  });

  it('reads no data on an empty board and without a board file, and never fails', () => {
    board.close();
    expect(checkRoundsByGroup(dir, dir, NOW)).toEqual({ ok: true, message: 'no data' });
    board = new LocalBoard({ dbPath: boardDbPath(dir), repoRoot: dir });
    expect(checkRoundsByGroup(join(dir, 'missing'), dir, NOW)).toEqual({ ok: true, message: 'no data' });
  });

  it('prints a rounds line in the check output', () => {
    for (const rounds of [3, 4]) finish('docs', 2, rounds);
    board.close();
    const report = {
      config: { ok: true, message: 'x' },
      headroom: { ok: true, message: 'x' },
      local: { ok: true, message: 'x' },
      claude: { ok: true, message: 'x' },
      github: { ok: true, message: 'x' },
      savings: { ok: true, message: 'x' },
      laya: { ok: true, message: 'x' },
      rounds: { ok: true, message: 'x' },
      driftRequeue: { ok: true, message: 'x' },
      outages: { ok: true, message: 'x' },
      loop: { ok: true, message: 'x' },
      needsYou: { ok: true, message: 'x' },
      roundsByGroup: checkRoundsByGroup(dir, dir, NOW),
      flights: { ok: true, message: 'x' },
      reviews: { ok: true, message: 'x' },
      lunch: { ok: true, message: 'x' },
      cooldowns: { ok: true, message: 'x' },
      tasks: { ok: true, message: 'x' },
      pending: { ok: true, message: 'x' },
      snapshots: { ok: true, message: 'x' },
      all_ok: true,
    } satisfies CheckReport;
    board = new LocalBoard({ dbPath: boardDbPath(dir), repoRoot: dir });
    let output = '';
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
    let code: number;
    try {
      code = printChecks(report);
    } finally {
      spy.mockRestore();
    }
    expect(code).toBe(0);
    expect(output).toMatch(/^rounds\s+ok\s+3\+ rounds, worst: category:docs 100% \(2\/2\), steps:1-3 100% \(2\/2\)$/m);
  });
});
