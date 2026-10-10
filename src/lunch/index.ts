/**
 * Lunch break decision: when Genesis should drain and restart to pick up changes merged to itself.
 *
 * Pure: no I/O, no model call. The caller reads the pending changes, the last break and what is busy,
 * and acts on the answer.
 */
import type { GenesisConfig, LunchConfig } from '../config/types.js';
import type { PendingState } from '../pending/index.js';

const MINUTE_MS = 60_000;

export const LUNCH_DEFAULTS: LunchConfig = {
  max_wait_minutes: 180,
  min_gap_minutes: 120,
  max_drain_minutes: 45,
  max_running: 1,
  warn_wait_hours: 6,
};

/** The lunch settings with the built-in defaults filled in. */
export function lunchSettings(config: Pick<GenesisConfig, 'lunch'>): LunchConfig {
  return { ...LUNCH_DEFAULTS, ...config.lunch };
}

/**
 * What is going on right now. The caller counts: review, critic and qa are the tickets in those board
 * columns, merging the tickets being merged (no board column; the caller decides how to count them),
 * and flights the flights in the air.
 */
export interface LunchBusy {
  review: number;
  critic: number;
  qa: number;
  /** Tickets in planning, plan review or in progress. */
  running: number;
  merging: number;
  flights: number;
}

export interface LunchInput {
  /** Epoch ms. */
  now: number;
  pending: PendingState;
  /** Epoch ms of the last lunch break, or null when there has been none. */
  lastLunchAt: number | null;
  busy: LunchBusy;
  lunch: LunchConfig;
}

export interface LunchDecision {
  lunch: boolean;
  reason: string;
}

/**
 * Break now? In order: nothing pending, no; inside min_gap of the last break, no (urgent or not);
 * a ticket in review, critic, QA or merging, or a flight in the air, no (wait for a quiet moment);
 * an urgent change, yes; routine changes only, yes once the oldest has waited max_wait.
 */
export function decideLunch(input: LunchInput): LunchDecision {
  const { now, pending, lastLunchAt, busy, lunch } = input;
  if (pending.changes.length === 0) return { lunch: false, reason: 'nothing is pending' };

  if (lastLunchAt !== null && now - lastLunchAt < lunch.min_gap_minutes * MINUTE_MS) {
    return { lunch: false, reason: `the last break was less than ${lunch.min_gap_minutes} minutes ago` };
  }

  const busyWith: Array<[string, number]> = [
    ['in review', busy.review],
    ['in critic review', busy.critic],
    ['in QA', busy.qa],
    ['merging', busy.merging],
    ['in a flight', busy.flights],
  ];
  const busyNow = busyWith.find(([, count]) => count > 0);
  if (busyNow) return { lunch: false, reason: `not quiet: ${busyNow[1]} ticket(s) ${busyNow[0]}` };
  if (busy.running > lunch.max_running) {
    return { lunch: false, reason: `not quiet: ${busy.running} tickets running (at most ${lunch.max_running})` };
  }

  if (pending.changes.some((change) => change.urgency === 'urgent')) {
    return { lunch: true, reason: 'an urgent change is waiting and it is quiet' };
  }

  const waited = pending.oldestAt === null ? 0 : now - pending.oldestAt;
  if (waited >= lunch.max_wait_minutes * MINUTE_MS) {
    return { lunch: true, reason: `a routine change has waited ${lunch.max_wait_minutes} minutes and it is quiet` };
  }
  return { lunch: false, reason: 'only routine changes, and they have not waited long enough' };
}
