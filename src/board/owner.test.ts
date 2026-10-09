import { afterEach, describe, expect, it } from 'vitest';
import { LocalBoard } from './index.js';
import { archiveView, boardView, moveTicket } from './owner.js';

const boards: LocalBoard[] = [];

function newBoard(): LocalBoard {
  const board = new LocalBoard({ dbPath: ':memory:', repoRoot: '.' });
  boards.push(board);
  return board;
}

afterEach(() => {
  for (const b of boards.splice(0)) b.close();
});

describe('failure cooldowns', () => {
  const find = (board: LocalBoard, number: number, now: number) =>
    boardView(board, { now: () => now }).columns.flatMap((c) => c.items).find((i) => i.number === number)!;

  it('boardView carries coolingUntil while the cooldown runs, and omits it after', () => {
    const board = newBoard();
    const t = board.addTicket({ title: 'Failed once' });
    board.setCooldown(t.number, 1_000, 5_000);
    expect(find(board, t.number, 2_000).coolingUntil).toBe(5_000);
    expect(find(board, t.number, 5_000).coolingUntil).toBeUndefined();
  });

  it('moving a ticket to the Backlog clears its cooldown', () => {
    const board = newBoard();
    const t = board.addTicket({ title: 'Failed once', labels: ['genesis:parked', 'needs-you'] });
    board.setCooldown(t.number, 1_000, 5_000);
    moveTicket(board, t.number, 'backlog', { signedOff: true });
    expect(board.cooldowns()).toEqual([]);
  });

  it('lastOwnerRetryAt is the time of the newest owner retry comment', () => {
    let at = 100;
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: '.', now: () => at });
    boards.push(board);
    const t = board.addTicket({ title: 'Retried' });
    expect(board.lastOwnerRetryAt(t.number)).toBeUndefined();
    at = 200;
    board.addComment(t.number, 'owner', '**Owner:** retry from rung 1 (opus).');
    at = 300;
    board.addComment(t.number, 'genesis', 'Something else.');
    at = 400;
    board.addComment(t.number, 'owner', '**Owner:** retry from rung 2 (opus).');
    expect(board.lastOwnerRetryAt(t.number)).toBe(400);
  });
});

describe('boardView archive', () => {
  it('counts the archive and lists each sweep as one batch of tickets', () => {
    const HOUR = 3_600_000;
    let at = 1_000_000;
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: '.', now: () => at++ });
    boards.push(board);
    const ship = (title: string): number => {
      const t = board.addTicket({ title, labels: ['genesis:merged'], state: 'closed' });
      board.finishFlight(board.startFlight().id, { status: 'shipped', items: [t.number] });
      return t.number;
    };
    const a = ship('One');
    const b = ship('Two');
    const c = ship('Three');
    at += 3 * HOUR;
    board.sweepArchive(2 * HOUR);
    const view = boardView(board);
    expect(view.archived).toBe(board.listArchive().length);
    expect(view.archived).toBe(3);
    expect(view.archiveSweeps).toHaveLength(1);
    expect(view.archiveSweeps[0]!.tickets).toEqual([a, b, c]);
  });
});

describe('boardView flights', () => {
  it('reports N skipped flights as one summary entry', () => {
    const board = newBoard();
    for (let i = 0; i < 3; i++) board.recordSkippedFlight();
    expect(boardView(board).flights).toEqual([{ kind: 'skipped', count: 3 }]);
  });

  it('has no summary entry before any skip', () => {
    expect(boardView(newBoard()).flights).toEqual([]);
  });

  it('counts legacy empty flight rows in the summary and hides them', () => {
    const board = newBoard();
    for (let i = 0; i < 2; i++) board.finishFlight(board.startFlight().id, { status: 'shipped' });
    const db = (board as unknown as { db: { prepare(sql: string): { run(): void } } }).db;
    db.prepare("UPDATE flights SET status = 'empty'").run();
    board.recordSkippedFlight();
    expect(boardView(board).flights).toEqual([{ kind: 'skipped', count: 3 }]);
  });

  it('lists real flights beside the single summary', () => {
    const board = newBoard();
    board.recordSkippedFlight();
    board.recordSkippedFlight();
    const flight = board.finishFlight(board.startFlight().id, { status: 'shipped', message: 'ok' });
    const flights = boardView(board).flights;
    expect(flights.filter((f) => f.kind === 'skipped')).toEqual([{ kind: 'skipped', count: 2 }]);
    expect(flights.filter((f) => f.kind === 'flight')).toMatchObject([{ id: flight.id, status: 'shipped' }]);
  });
});

describe('archiveView', () => {
  const HOUR = 3_600_000;

  it('takes archived tickets off the board and lists them newest first, searchable by number or title', () => {
    let at = 100 * HOUR;
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: '.', now: () => at });
    boards.push(board);
    const ship = (title: string): number => {
      const t = board.addTicket({ title, labels: ['genesis:merged'], state: 'closed' });
      board.finishFlight(board.startFlight().id, { status: 'shipped', items: [t.number] });
      return t.number;
    };
    const first = ship('Config: claim timeout');
    at += 3 * HOUR;
    board.sweepArchive(2 * HOUR);
    const second = ship('Docs: the greybox palette');
    at += 3 * HOUR;
    board.sweepArchive(2 * HOUR);
    const recent = ship('Still on GitHub sync');

    expect(boardView(board).columns.flatMap((c) => c.items.map((i) => i.number))).toEqual([recent]);
    expect(archiveView(board).map((t) => t.number)).toEqual([second, first]);
    expect(archiveView(board, `#${first}`).map((t) => t.number)).toEqual([first]);
    expect(archiveView(board, String(second)).map((t) => t.number)).toEqual([second]);
    expect(archiveView(board, 'PALETTE').map((t) => t.number)).toEqual([second]);
    expect(archiveView(board, 'nothing')).toEqual([]);
  });
});
