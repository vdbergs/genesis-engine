/**
 * The Reviews line for `genesis check`: open review requests, how long the oldest has waited and
 * how many were answered over the last 7 days. Reads the `review_requests` table of the board
 * database. Warns when the oldest open request waited longer than the limit; never fails check.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { CheckResult } from './index.js';
import { formatAge } from './flights.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;

/** Minutes an open request may wait before the line warns. */
export const DEFAULT_REVIEW_LIMIT_MINUTES = 240;

/**
 * @param db board database, or undefined when there is no board yet
 * @param limitMinutes longest an open request may wait before warning (default 240)
 * @param nowMs clock in epoch ms (injected for tests)
 */
export function checkReviews(
  db: DatabaseSync | undefined,
  limitMinutes: number = DEFAULT_REVIEW_LIMIT_MINUTES,
  nowMs: number = Date.now(),
): CheckResult {
  let open = 0;
  let oldest: number | null = null;
  let answered = 0;
  if (db) {
    try {
      const openRow = db
        .prepare("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM review_requests WHERE status = 'open'")
        .get() as { n: number; oldest: number | null };
      open = openRow.n;
      oldest = openRow.oldest;
      answered = (
        db.prepare('SELECT COUNT(*) AS n FROM review_requests WHERE answered_at >= ?').get(nowMs - WINDOW_DAYS * DAY_MS) as { n: number }
      ).n;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (!/no such table/i.test(text)) return { ok: true, message: `could not read review requests: ${text}` };
    }
  }
  const answeredPart = `${answered} answered in ${WINDOW_DAYS} days`;
  if (open === 0 || oldest === null) return { ok: true, message: `0 open, ${answeredPart}` };
  const waited = nowMs - oldest;
  const message = `${open} open, oldest ${formatAge(waited)}, ${answeredPart}`;
  return waited > limitMinutes * 60_000
    ? { ok: true, warn: true, message: `${message} (over the ${formatAge(limitMinutes * 60_000)} limit)` }
    : { ok: true, message };
}
