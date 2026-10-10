/**
 * The flights line for `genesis check`: how long ago the last flight left, plus flights flown,
 * flights skipped and crates shipped over the last 7 days. Reads `flight` events in the daily
 * event log. With no flight events it reads "no flights yet", even when a schedule is configured
 * and the plane has stalled since the factory started.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FlightEvent } from '../events/types.js';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;

/** flight events from the last 7 days, oldest first. */
export function readFlightEvents(eventsDir: string, nowMs: number): FlightEvent[] {
  const days = new Set<string>();
  for (let i = 0; i <= WINDOW_DAYS; i++) {
    days.add(new Date(nowMs - i * DAY_MS).toISOString().split('T')[0]);
  }
  const found: FlightEvent[] = [];
  for (const day of days) {
    const file = join(eventsDir, `events.${day}.jsonl`);
    if (!existsSync(file)) {
      continue;
    }
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      try {
        const event = JSON.parse(line) as { kind?: string; timestamp?: unknown };
        if (
          event.kind === 'flight' &&
          typeof event.timestamp === 'number' &&
          event.timestamp >= nowMs - WINDOW_DAYS * DAY_MS
        ) {
          found.push(event as FlightEvent);
        }
      } catch {
        // A blank or malformed line is skipped.
      }
    }
  }
  found.sort((a, b) => a.timestamp - b.timestamp);
  return found;
}

/**
 * Count flights flown (shipped), skipped and grounded, and the crates (tickets) the shipped
 * flights carried. The last flight is the newest shipped one: a grounded flight or a skipped
 * slot is not a departure.
 */
export function summarizeFlights(events: FlightEvent[]): {
  flown: number;
  skipped: number;
  grounded: number;
  crates: number;
  lastFlightAt?: number;
} {
  let flown = 0;
  let skipped = 0;
  let grounded = 0;
  let crates = 0;
  let lastFlightAt: number | undefined;
  for (const event of events) {
    if (event.status === 'shipped') {
      flown += 1;
      crates += Array.isArray(event.items) ? event.items.length : 0;
      if (lastFlightAt === undefined || event.timestamp > lastFlightAt) {
        lastFlightAt = event.timestamp;
      }
    } else if (event.status === 'skipped') {
      skipped += 1;
    } else if (event.status === 'grounded') {
      grounded += 1;
    }
  }
  return { flown, skipped, grounded, crates, lastFlightAt };
}

export function formatAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d`;
}

/**
 * check line; information only, it never fails check. Warns when the last flight is older than
 * two flight intervals (no warning without a flight schedule).
 * @param eventsDir folder holding the event log
 * @param flightMinutes minutes between flights, when flights are configured
 * @param nowMs clock in epoch ms (injected for tests)
 */
export function checkFlights(eventsDir: string, flightMinutes?: number, nowMs: number = Date.now()): CheckResult {
  let events: FlightEvent[];
  try {
    events = readFlightEvents(eventsDir, nowMs);
  } catch (error) {
    return { ok: true, message: `could not read event log: ${error instanceof Error ? error.message : String(error)}` };
  }
  const { flown, skipped, grounded, crates, lastFlightAt } = summarizeFlights(events);
  if (events.length === 0) {
    return { ok: true, message: 'no flights yet' };
  }
  const last = lastFlightAt === undefined ? 'no flight left' : `last flight ${formatAge(nowMs - lastFlightAt)} ago`;
  const groundedPart = grounded > 0 ? `, ${grounded} grounded` : '';
  const message = `${last}, ${flown} flown, ${skipped} skipped${groundedPart}, ${crates} ${crates === 1 ? 'crate' : 'crates'} in ${WINDOW_DAYS} days`;
  if (flightMinutes === undefined) {
    return { ok: true, message };
  }
  const limit = 2 * flightMinutes * 60_000;
  const stale = lastFlightAt === undefined || nowMs - lastFlightAt > limit;
  return stale
    ? { ok: true, warn: true, message: `${message} (older than 2 flight intervals of ${flightMinutes}m)` }
    : { ok: true, message };
}
