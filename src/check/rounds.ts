/**
 * The round failures line for `genesis check`: the top 3 reasons rounds ended without a merge over
 * the last 7 days, with counts, and how many tickets needed 3 or more rounds. Reads the
 * `round_failed` events in the daily event log; the round is its index within one pick of a ticket,
 * so a restart or requeue starts counting again from 1.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROUND_FAILURE_REASONS, type RoundFailedEvent, type RoundFailureReason } from '../events/types.js';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;
const TOP = 3;
const MANY_ROUNDS = 3;

/** The `round_failed` events of the last 7 days. */
export function readRoundEvents(eventsDir: string, nowMs: number): RoundFailedEvent[] {
  const days = new Set<string>();
  for (let i = 0; i <= WINDOW_DAYS; i++) {
    days.add(new Date(nowMs - i * DAY_MS).toISOString().split('T')[0]);
  }
  const found: RoundFailedEvent[] = [];
  for (const day of days) {
    const file = join(eventsDir, `events.${day}.jsonl`);
    if (!existsSync(file)) {
      continue;
    }
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      try {
        const event = JSON.parse(line) as Partial<RoundFailedEvent>;
        if (
          event.kind === 'round_failed' &&
          typeof event.timestamp === 'number' &&
          event.timestamp >= nowMs - WINDOW_DAYS * DAY_MS &&
          typeof event.issue === 'number' &&
          typeof event.round === 'number'
        ) {
          const reason = ROUND_FAILURE_REASONS.includes(event.reason as RoundFailureReason) ? event.reason : 'other';
          found.push({ ...(event as RoundFailedEvent), reason: reason as RoundFailureReason });
        }
      } catch {
        // A blank or malformed line is skipped.
      }
    }
  }
  return found;
}

/** The top reasons by count (ties in the order of the defined set) and the tickets with 3+ rounds. */
export function summarizeRounds(events: RoundFailedEvent[]): { top: Array<[RoundFailureReason, number]>; manyRounds: number } {
  const counts = new Map<RoundFailureReason, number>();
  const highest = new Map<number, number>();
  for (const event of events) {
    counts.set(event.reason, (counts.get(event.reason) ?? 0) + 1);
    highest.set(event.issue, Math.max(highest.get(event.issue) ?? 0, event.round));
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || ROUND_FAILURE_REASONS.indexOf(a[0]) - ROUND_FAILURE_REASONS.indexOf(b[0]))
    .slice(0, TOP);
  return { top, manyRounds: [...highest.values()].filter((round) => round >= MANY_ROUNDS).length };
}

/** The check line; information only, it never fails the check. */
export function checkRounds(eventsDir: string, nowMs: number = Date.now()): CheckResult {
  const { top, manyRounds } = summarizeRounds(readRoundEvents(eventsDir, nowMs));
  if (top.length === 0) {
    return { ok: true, message: `no failed rounds in ${WINDOW_DAYS} days` };
  }
  const reasons = top.map(([reason, count]) => `${reason} ${count}`).join(', ');
  return { ok: true, message: `top: ${reasons} | ${manyRounds} tickets needed ${MANY_ROUNDS}+ rounds` };
}
