/**
 * The Lunch line for `genesis check`: time of the last lunch break, breaks and rollbacks over the
 * last 7 days. Reads the `lunch_breaks` table of the board database; information only, it never
 * warns or fails check.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;

const pad = (n: number): string => String(n).padStart(2, '0');

/** Local time as `YYYY-MM-DD HH:MM`. */
export function formatLocalTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * @param db board database, or undefined when there is no board yet
 * @param nowMs clock in epoch ms (injected for tests)
 */
export function checkLunch(db: DatabaseSync | undefined, nowMs: number = Date.now()): CheckResult {
  const none: CheckResult = { ok: true, message: 'no breaks yet' };
  if (!db) return none;
  try {
    const last = db.prepare('SELECT MAX(started_at) AS last FROM lunch_breaks').get() as { last: number | null };
    if (last.last === null) return none;
    const week = db
      .prepare("SELECT COUNT(*) AS breaks, COALESCE(SUM(outcome = 'rolled-back'), 0) AS rolled FROM lunch_breaks WHERE started_at >= ?")
      .get(nowMs - WINDOW_DAYS * DAY_MS) as { breaks: number; rolled: number };
    return {
      ok: true,
      message: `last ${formatLocalTime(last.last)}, ${week.breaks} in ${WINDOW_DAYS} days, ${week.rolled} rolled back`,
    };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return /no such table/i.test(text) ? none : { ok: true, message: `could not read lunch breaks: ${text}` };
  }
}
