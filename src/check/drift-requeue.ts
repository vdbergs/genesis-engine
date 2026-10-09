/**
 * drift requeue line for `genesis check`: over the last 7 days, how many tickets a drift revert
 * requeued, how many passed their next full check, and how many failed it again. Reads
 * `drift_requeue` and `full_check_result` events in the daily event log. Each ticket counts once,
 * keyed like factory health (`factory#issue`, or `factory#pr<N>` when the issue is unknown).
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DriftRequeueEvent, FullCheckResultEvent } from '../events/types.js';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;

export type DriftRequeueEvents = DriftRequeueEvent | FullCheckResultEvent;

export interface DriftRequeueSummary {
  requeued: number;
  passed: number;
  failedAgain: number;
}

/** `drift_requeue` and `full_check_result` events from the last 7 days. */
export function readDriftRequeueEvents(eventsDir: string, nowMs: number): DriftRequeueEvents[] {
  const days = new Set<string>();
  for (let i = 0; i <= WINDOW_DAYS; i++) {
    days.add(new Date(nowMs - i * DAY_MS).toISOString().split('T')[0]);
  }
  const found: DriftRequeueEvents[] = [];
  for (const day of days) {
    const file = join(eventsDir, `events.${day}.jsonl`);
    if (!existsSync(file)) {
      continue;
    }
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      try {
        const event = JSON.parse(line) as Partial<DriftRequeueEvents>;
        if (
          (event.kind === 'drift_requeue' || event.kind === 'full_check_result') &&
          typeof event.timestamp === 'number' &&
          event.timestamp >= nowMs - WINDOW_DAYS * DAY_MS
        ) {
          found.push(event as DriftRequeueEvents);
        }
      } catch {
        // a malformed line is skipped
      }
    }
  }
  return found;
}

/**
 * Count tickets requeued, and how their next full check ended. A ticket counts once: its first
 * requeue in the window decides, and the outcome is the first full check after that requeue.
 */
export function summarizeDriftRequeue(events: DriftRequeueEvents[]): DriftRequeueSummary {
  const sorted = [...events].sort((a, b) => a.timestamp - b.timestamp);
  const requeuedAt = new Map<string, number>();
  const outcome = new Map<string, boolean>();
  for (const event of sorted) {
    if (event.kind === 'drift_requeue') {
      const key = event.issue !== undefined ? `${event.factory}#${event.issue}` : `${event.factory}#pr${event.pr}`;
      if (!requeuedAt.has(key)) requeuedAt.set(key, event.timestamp);
    } else {
      const key = `${event.factory}#${event.issue}`;
      if (requeuedAt.has(key) && !outcome.has(key)) outcome.set(key, event.pass);
    }
  }
  const results = [...outcome.values()];
  return {
    requeued: requeuedAt.size,
    passed: results.filter((pass) => pass).length,
    failedAgain: results.filter((pass) => !pass).length,
  };
}

/** check line; information only, it never fails check. */
export function checkDriftRequeue(eventsDir: string, nowMs: number = Date.now()): CheckResult {
  try {
    const { requeued, passed, failedAgain } = summarizeDriftRequeue(readDriftRequeueEvents(eventsDir, nowMs));
    if (requeued === 0) return { ok: true, message: `none in the last ${WINDOW_DAYS} days` };
    return { ok: true, message: `requeued ${requeued}, passed after requeue ${passed}, failed again ${failedAgain}` };
  } catch (error) {
    return { ok: true, message: `could not read the event log: ${error instanceof Error ? error.message : String(error)}` };
  }
}
