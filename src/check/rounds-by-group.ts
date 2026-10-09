/**
 * The rounds line for `genesis check`: of the tickets finished in the last 7 days, the share that
 * needed 3 or more rounds, by proposal category and by plan size (build steps), worst two groups.
 * Finished tickets are the closed issues on the local board; their round counts come from the
 * `worker_round` events in the daily event log (the staff log is pruned after 3 days).
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalBoard, boardDbPath } from '../board/index.js';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;
/** Tickets finished in the window may have started earlier. */
const EVENT_DAYS = 14;
const MANY_ROUNDS = 3;
const TOP = 2;
/** A group of one ticket would read 0% or 100%; it is not ranked. */
const MIN_GROUP = 2;

export type PlanBucket = '1-3' | '4-6' | '7+';

export interface FinishedTicket {
  number: number;
  category: string | null;
  planSteps: number | null;
  rounds: number;
}

export interface GroupShare {
  group: string;
  total: number;
  many: number;
  share: number;
}

/** The bucket for a plan's step count; undefined when the count is unknown (0). */
export function planBucket(steps: number): PlanBucket | undefined {
  if (!(steps >= 1)) return undefined;
  if (steps <= 3) return '1-3';
  if (steps <= 6) return '4-6';
  return '7+';
}

/** The highest `worker_round` per issue over the last 14 days of the event log. */
export function readRoundCounts(eventsDir: string, nowMs: number): Map<number, number> {
  const rounds = new Map<number, number>();
  for (let i = 0; i <= EVENT_DAYS; i++) {
    const file = join(eventsDir, `events.${new Date(nowMs - i * DAY_MS).toISOString().split('T')[0]}.jsonl`);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      try {
        const event = JSON.parse(line) as { kind?: string; stage?: string; issue?: unknown; round?: unknown };
        if (event.kind === 'run_progress' && event.stage === 'worker_round' && typeof event.issue === 'number' && typeof event.round === 'number') {
          rounds.set(event.issue, Math.max(rounds.get(event.issue) ?? 0, event.round));
        }
      } catch {
        // A blank or malformed line is skipped.
      }
    }
  }
  return rounds;
}

/** Closed issues of the last 7 days that have worker rounds logged. */
export function collectFinishedTickets(board: LocalBoard, eventsDir: string, nowMs: number): FinishedTicket[] {
  const rounds = readRoundCounts(eventsDir, nowMs);
  const tickets: FinishedTicket[] = [];
  for (const row of board.closedTicketsSince(nowMs - WINDOW_DAYS * DAY_MS)) {
    const count = rounds.get(row.number);
    if (count !== undefined) tickets.push({ ...row, rounds: count });
  }
  return tickets;
}

/** The 3+ round share of each category and each plan-size bucket (named `category:docs`, `steps:4-6`). */
export function groupShares(tickets: FinishedTicket[]): GroupShare[] {
  const groups = new Map<string, { total: number; many: number }>();
  const add = (group: string, ticket: FinishedTicket): void => {
    const entry = groups.get(group) ?? { total: 0, many: 0 };
    entry.total += 1;
    if (ticket.rounds >= MANY_ROUNDS) entry.many += 1;
    groups.set(group, entry);
  };
  for (const ticket of tickets) {
    if (ticket.category) add(`category:${ticket.category}`, ticket);
    const bucket = planBucket(ticket.planSteps ?? 0);
    if (bucket) add(`steps:${bucket}`, ticket);
  }
  return [...groups.entries()].map(([group, { total, many }]) => ({ group, total, many, share: many / total }));
}

/** The line text for the tickets: the worst two groups, or `no data`. */
export function formatRoundsByGroup(tickets: FinishedTicket[]): string {
  const ranked = groupShares(tickets)
    .filter((g) => g.total >= MIN_GROUP)
    .sort((a, b) => b.share - a.share || b.total - a.total || a.group.localeCompare(b.group))
    .slice(0, TOP);
  if (ranked.length === 0) return 'no data';
  const worst = ranked.map((g) => `${g.group} ${Math.round(g.share * 100)}% (${g.many}/${g.total})`).join(', ');
  return `${MANY_ROUNDS}+ rounds, worst: ${worst}`;
}

/** The check line; information only, it never fails the check. */
export function checkRoundsByGroup(stateDir: string, eventsDir: string, nowMs: number = Date.now()): CheckResult {
  const dbPath = boardDbPath(stateDir);
  if (!existsSync(dbPath)) return { ok: true, message: 'no data' };
  let board: LocalBoard | undefined;
  try {
    board = new LocalBoard({ dbPath, repoRoot: process.cwd() });
    return { ok: true, message: formatRoundsByGroup(collectFinishedTickets(board, eventsDir, nowMs)) };
  } catch {
    return { ok: true, message: 'no data' };
  } finally {
    board?.close();
  }
}
