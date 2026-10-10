import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkReviews } from './reviews.js';

const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE review_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL, answered_at INTEGER)`);
});

const open = (ageMs: number) => db.prepare('INSERT INTO review_requests (created_at) VALUES (?)').run(NOW - ageMs);
const answered = (ageMs: number) =>
  db.prepare("INSERT INTO review_requests (status, created_at, answered_at) VALUES ('approved', ?, ?)").run(NOW - ageMs - MIN, NOW - ageMs);

describe('checkReviews', () => {
  it('prints the open count, oldest age and answered in 7 days', () => {
    open(30 * MIN);
    open(5 * 60 * MIN + 10 * MIN);
    open(60 * MIN);
    answered(DAY);
    answered(6 * DAY);
    answered(8 * DAY);
    expect(checkReviews(db, 240, NOW)).toEqual({
      ok: true,
      warn: true,
      message: '3 open, oldest 5h 10m, 2 answered in 7 days (over the 4h 0m limit)',
    });
  });

  it('does not warn at exactly the limit but warns just past it', () => {
    open(240 * MIN);
    expect(checkReviews(db, 240, NOW)).toEqual({ ok: true, message: '1 open, oldest 4h 0m, 0 answered in 7 days' });
    open(241 * MIN);
    expect(checkReviews(db, 240, NOW).warn).toBe(true);
  });

  it('uses the limit it is given', () => {
    open(90 * MIN);
    expect(checkReviews(db, 240, NOW).warn).toBeUndefined();
    expect(checkReviews(db, 60, NOW).warn).toBe(true);
  });

  it('defaults the limit to 4 hours', () => {
    open(239 * MIN);
    expect(checkReviews(db, undefined, NOW).warn).toBeUndefined();
    open(241 * MIN);
    expect(checkReviews(db, undefined, NOW).warn).toBe(true);
  });

  it('reads 0 open with no requests, no table or no board', () => {
    expect(checkReviews(db, 240, NOW)).toEqual({ ok: true, message: '0 open, 0 answered in 7 days' });
    expect(checkReviews(new DatabaseSync(':memory:'), 240, NOW).message).toMatch(/^0 open/);
    expect(checkReviews(undefined, 240, NOW).message).toMatch(/^0 open/);
  });
});
