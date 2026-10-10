import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { checkCooldowns } from './cooldowns.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);

/** [number, failed_at, until] */
type Row = [number, number, number];

function seeded(rows: Row[]): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE cooldowns (number INTEGER PRIMARY KEY, failed_at INTEGER NOT NULL, until INTEGER NOT NULL)');
  for (const [number, failedAt, until] of rows) {
    db.prepare('INSERT INTO cooldowns (number, failed_at, until) VALUES (?, ?, ?)').run(number, failedAt, until);
  }
  return db;
}

describe('checkCooldowns', () => {
  it('counts the tickets in cooldown and names the one with the longest time left', () => {
    const db = seeded([
      [7, NOW - 10 * MINUTE, NOW + 20 * MINUTE],
      [12, NOW - 5 * MINUTE, NOW + 45 * MINUTE],
      [3, NOW - 2 * HOUR, NOW - HOUR],
    ]);
    const result = checkCooldowns(db, NOW);
    expect(result.ok).toBe(true);
    expect(result.warn).toBeUndefined();
    expect(result.message).toBe('2 in cooldown, longest #12 (45 min left), 3 in 7 days');
  });

  it('picks the lower ticket number when two cooldowns end together', () => {
    const db = seeded([
      [9, NOW, NOW + 30 * MINUTE],
      [4, NOW, NOW + 30 * MINUTE],
    ]);
    expect(checkCooldowns(db, NOW).message).toContain('longest #4 (30 min left)');
  });

  it('leaves cooldowns older than 7 days out of the 7-day count', () => {
    const db = seeded([
      [1, NOW - 8 * DAY, NOW + 10 * MINUTE],
      [2, NOW - (6 * DAY + 23 * HOUR), NOW + 20 * MINUTE],
    ]);
    expect(checkCooldowns(db, NOW).message).toBe('2 in cooldown, longest #2 (20 min left), 1 in 7 days');
  });

  it('reads none without cooldowns, a table or a board', () => {
    expect(checkCooldowns(seeded([]), NOW).message).toBe('none');
    expect(checkCooldowns(new DatabaseSync(':memory:'), NOW).message).toBe('none');
    expect(checkCooldowns(undefined, NOW).message).toBe('none');
  });

  it('reads none when every cooldown has expired', () => {
    expect(checkCooldowns(seeded([[5, NOW - DAY, NOW - 23 * HOUR]]), NOW).message).toBe('none');
  });
});
