/**
 * The Cooldowns line for `genesis check`: tickets in failure cooldown now, the one with the longest
 * time left, and cooldowns started in the last 7 days. Reads the `cooldowns` table of the board
 * database; information only, it never warns or fails check.
 *
 * With no ticket in cooldown the line reads `none`, even when cooldowns started in the last 7 days.
 * The board deletes a cooldown row when it clears, so the 7-day count only covers cooldowns still on it.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const WINDOW_DAYS = 7;

/**
 * @param db board database, or undefined when there is no board yet
 * @param nowMs clock in epoch ms (injected for tests)
 */
export function checkCooldowns(db: DatabaseSync | undefined, nowMs: number = Date.now()): CheckResult {
  const none: CheckResult = { ok: true, message: 'none' };
  if (!db) return none;
  try {
    // Longest remaining first; the ticket number breaks ties so the ticket shown is stable.
    const active = db
      .prepare('SELECT number, until FROM cooldowns WHERE until > ? ORDER BY until DESC, number ASC')
      .all(nowMs) as Array<{ number: number; until: number }>;
    if (active.length === 0) return none;
    const week = db
      .prepare('SELECT COUNT(*) AS started FROM cooldowns WHERE failed_at >= ?')
      .get(nowMs - WINDOW_DAYS * DAY_MS) as { started: number };
    const longest = active[0]!;
    const minutes = Math.ceil((longest.until - nowMs) / MINUTE_MS);
    return {
      ok: true,
      message: `${active.length} in cooldown, longest #${longest.number} (${minutes} min left), ${week.started} in ${WINDOW_DAYS} days`,
    };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return /no such table/i.test(text) ? none : { ok: true, message: `could not read cooldowns: ${text}` };
  }
}
