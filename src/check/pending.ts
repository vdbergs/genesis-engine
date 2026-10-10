/**
 * The "waiting to go live" line for `genesis check`: changes merged to local main that the running
 * build does not have yet, split into urgent and routine, and how long the oldest has waited.
 * A wait longer than `lunch.warn_wait_hours` warns; the line never fails check.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boardDbPath } from '../board/index.js';
import type { GitRunner } from '../git/worktrees.js';
import {
  PENDING_BASELINE_FILE,
  PendingTracker,
  formatClock,
  readPendingBaseline,
  type PendingState,
} from '../pending/index.js';
import type { CheckResult } from './index.js';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

/** `5h 12m`. */
function formatWait(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS));
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * @param state changes waiting to go live
 * @param limitHours warn when the oldest has waited longer than this
 * @param now clock in epoch ms (injected for tests)
 */
export function checkPending(state: PendingState, limitHours: number, now: number = Date.now()): CheckResult {
  const total = state.changes.length;
  if (total === 0 || state.oldestAt === null) return { ok: true, message: '0 waiting' };
  const urgent = state.changes.filter((change) => change.urgency === 'urgent').length;
  const age = now - state.oldestAt;
  const message =
    `${total} waiting (${urgent} urgent, ${total - urgent} routine), ` +
    `oldest ${formatWait(age)} (since ${formatClock(state.oldestAt)})`;
  return age > limitHours * HOUR_MS ? { ok: true, warn: true, message: `${message}, over ${limitHours}h` } : { ok: true, message };
}

/**
 * The line from the baseline saved by the running server, the git history and the board labels.
 * Read-only: git `rev-parse`/`log` and a read-only board database, so a check never creates board.db.
 */
export async function checkBoardPending(
  stateDir: string,
  repoRoot: string,
  limitHours: number,
  now: number = Date.now(),
  git?: GitRunner,
): Promise<CheckResult> {
  const baseline = readPendingBaseline(join(stateDir, PENDING_BASELINE_FILE));
  if (baseline === null) return { ok: true, message: 'no baseline yet (start Genesis first)' };
  const dbPath = boardDbPath(stateDir);
  let db: DatabaseSync | undefined;
  try {
    if (existsSync(dbPath)) db = new DatabaseSync(dbPath, { readOnly: true });
    const labelsOf = (ticket: number): string[] => {
      try {
        const row = db?.prepare('SELECT labels FROM items WHERE number = ?').get(ticket) as { labels: string } | undefined;
        return row ? (JSON.parse(row.labels) as string[]) : [];
      } catch {
        return [];
      }
    };
    const tracker = new PendingTracker({ repoRoot, labelsOf, now: () => now, ...(git ? { git } : {}) });
    tracker.startFrom(baseline);
    return checkPending(await tracker.refresh(), limitHours, now);
  } catch (error) {
    return { ok: true, message: `could not read pending changes: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    db?.close();
  }
}
