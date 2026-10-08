import { afterEach, describe, expect, it } from 'vitest';
import { LocalBoard } from './index.js';
import { boardView } from './owner.js';

const boards: LocalBoard[] = [];

function newBoard(): LocalBoard {
  const board = new LocalBoard({ dbPath: ':memory:', repoRoot: '.' });
  boards.push(board);
  return board;
}

afterEach(() => {
  for (const b of boards.splice(0)) b.close();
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
