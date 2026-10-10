import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { checkLunch, formatLocalTime } from './lunch.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);

type Row = [number, 'ceo' | 'owner', 'restarted' | 'rolled-back' | 'aborted' | null];

function seeded(rows: Row[]): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE lunch_breaks (id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER, trigger TEXT NOT NULL, outcome TEXT)');
  for (const [at, trigger, outcome] of rows) {
    db.prepare('INSERT INTO lunch_breaks (started_at, trigger, outcome) VALUES (?, ?, ?)').run(at, trigger, outcome);
  }
  return db;
}

describe('checkLunch', () => {
  it('prints the last break, the 7-day count and the rollback count', () => {
    const last = NOW - 3 * HOUR;
    const db = seeded([
      [NOW - 2 * DAY, 'ceo', 'rolled-back'],
      [NOW - DAY, 'owner', 'restarted'],
      [last, 'ceo', 'restarted'],
    ]);
    expect(checkLunch(db, NOW)).toEqual({ ok: true, message: `last ${formatLocalTime(last)}, 3 in 7 days, 1 rolled back` });
  });

  it('does not count breaks older than 7 days', () => {
    const last = NOW - (6 * DAY + 23 * HOUR);
    const db = seeded([
      [NOW - 8 * DAY, 'ceo', 'rolled-back'],
      [NOW - (7 * DAY + HOUR), 'ceo', 'restarted'],
      [last, 'owner', 'restarted'],
    ]);
    expect(checkLunch(db, NOW).message).toBe(`last ${formatLocalTime(last)}, 1 in 7 days, 0 rolled back`);
  });

  it('still shows the last break when every break is older than 7 days', () => {
    const last = NOW - 9 * DAY;
    expect(checkLunch(seeded([[last, 'ceo', 'rolled-back']]), NOW).message).toBe(`last ${formatLocalTime(last)}, 0 in 7 days, 0 rolled back`);
  });

  it('prints no breaks yet without records, a table or a board', () => {
    expect(checkLunch(seeded([]), NOW).message).toBe('no breaks yet');
    expect(checkLunch(new DatabaseSync(':memory:'), NOW).message).toBe('no breaks yet');
    expect(checkLunch(undefined, NOW).message).toBe('no breaks yet');
  });
});
