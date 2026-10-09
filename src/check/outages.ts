/**
 * The Headroom outage line for `genesis check`: outages and total downtime over the last 7 days,
 * plus any outage still open. Reads the `headroom_outage_start` / `headroom_outage_end` events in the
 * daily event log.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HeadroomOutageEndEvent, HeadroomOutageStartEvent } from '../events/types.js';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 7;

type OutageEvent = HeadroomOutageStartEvent | HeadroomOutageEndEvent;

/** The outage start and end events of the last 7 days, oldest first. */
export function readOutageEvents(eventsDir: string, nowMs: number): OutageEvent[] {
  const days = new Set<string>();
  for (let i = 0; i <= WINDOW_DAYS; i++) {
    days.add(new Date(nowMs - i * DAY_MS).toISOString().split('T')[0]);
  }
  const found: OutageEvent[] = [];
  for (const day of days) {
    const file = join(eventsDir, `events.${day}.jsonl`);
    if (!existsSync(file)) {
      continue;
    }
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      try {
        const event = JSON.parse(line) as { kind?: string; timestamp?: unknown; durationMs?: unknown };
        if (
          (event.kind === 'headroom_outage_start' || event.kind === 'headroom_outage_end') &&
          typeof event.timestamp === 'number' &&
          event.timestamp >= nowMs - WINDOW_DAYS * DAY_MS &&
          (event.kind === 'headroom_outage_start' || typeof event.durationMs === 'number')
        ) {
          found.push(event as OutageEvent);
        }
      } catch {
        // A blank or malformed line is skipped.
      }
    }
  }
  return found.sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Outages and downtime. Windowing is by event time, so an end whose start is older than the window
 * still counts its full duration. A start followed by another start (the loop restarted mid-outage)
 * counts as an outage with unknown downtime. A start with no later end is the ongoing outage.
 */
export function summarizeOutages(
  events: OutageEvent[],
  nowMs: number,
): { count: number; downMs: number; ongoingMs?: number } {
  let count = 0;
  let downMs = 0;
  let openSince: number | undefined;
  for (const event of events) {
    if (event.kind === 'headroom_outage_start') {
      if (openSince !== undefined) {
        count += 1;
      }
      openSince = event.timestamp;
    } else {
      count += 1;
      downMs += event.durationMs;
      openSince = undefined;
    }
  }
  if (openSince === undefined) {
    return { count, downMs };
  }
  const ongoingMs = Math.max(0, nowMs - openSince);
  return { count: count + 1, downMs: downMs + ongoingMs, ongoingMs };
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}

/** The check line; information only, it never fails the check. */
export function checkOutages(eventsDir: string, nowMs: number = Date.now()): CheckResult {
  const { count, downMs, ongoingMs } = summarizeOutages(readOutageEvents(eventsDir, nowMs), nowMs);
  if (count === 0) {
    return { ok: true, message: `no headroom outages in ${WINDOW_DAYS} days` };
  }
  const base = `${count} ${count === 1 ? 'outage' : 'outages'}, ${formatDuration(downMs)} down in ${WINDOW_DAYS} days`;
  if (ongoingMs === undefined) {
    return { ok: true, message: base };
  }
  return { ok: true, message: `${base} | ongoing: ${formatDuration(ongoingMs)} so far (or loop restarted)` };
}
