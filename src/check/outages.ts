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
/** More than this many watchdog restarts within 24 hours flags the line. */
const MAX_RESTARTS_PER_DAY = 3;

type OutageEvent = HeadroomOutageStartEvent | HeadroomOutageEndEvent;

/** Events of the last 7 days from the daily logs whose parsed line passes `accept`, oldest first. */
function readWindowEvents<T extends { timestamp: number }>(
  eventsDir: string,
  nowMs: number,
  accept: (event: { kind?: string; durationMs?: unknown }) => boolean,
): T[] {
  const days = new Set<string>();
  for (let i = 0; i <= WINDOW_DAYS; i++) {
    days.add(new Date(nowMs - i * DAY_MS).toISOString().split('T')[0]);
  }
  const found: T[] = [];
  for (const day of days) {
    const file = join(eventsDir, `events.${day}.jsonl`);
    if (!existsSync(file)) {
      continue;
    }
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      try {
        const event = JSON.parse(line) as { kind?: string; timestamp?: unknown; durationMs?: unknown };
        if (typeof event.timestamp === 'number' && event.timestamp >= nowMs - WINDOW_DAYS * DAY_MS && accept(event)) {
          found.push(event as unknown as T);
        }
      } catch {
        // A blank or malformed line is skipped.
      }
    }
  }
  return found.sort((a, b) => a.timestamp - b.timestamp);
}

/** The outage start and end events of the last 7 days, oldest first. */
export function readOutageEvents(eventsDir: string, nowMs: number): OutageEvent[] {
  return readWindowEvents<OutageEvent>(
    eventsDir,
    nowMs,
    (event) =>
      (event.kind === 'headroom_outage_start' || event.kind === 'headroom_outage_end') &&
      (event.kind === 'headroom_outage_start' || typeof event.durationMs === 'number'),
  );
}

/** Timestamps of the watchdog restarts of the last 7 days, oldest first. */
export function readWatchdogRestarts(eventsDir: string, nowMs: number): number[] {
  return readWindowEvents<{ timestamp: number }>(eventsDir, nowMs, (event) => event.kind === 'headroom_restart').map(
    (event) => event.timestamp,
  );
}

/** Restart total over the window, the count in the 24 hours before now, and whether that is flapping. */
export function summarizeRestarts(
  timestamps: number[],
  nowMs: number,
): { total: number; last24h: number; flagged: boolean } {
  const last24h = timestamps.filter((t) => t >= nowMs - DAY_MS).length;
  return { total: timestamps.length, last24h, flagged: last24h > MAX_RESTARTS_PER_DAY };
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
  const restarts = summarizeRestarts(readWatchdogRestarts(eventsDir, nowMs), nowMs);
  let message =
    count === 0
      ? `no headroom outages in ${WINDOW_DAYS} days`
      : `${count} ${count === 1 ? 'outage' : 'outages'}, ${formatDuration(downMs)} down in ${WINDOW_DAYS} days`;
  if (ongoingMs !== undefined) {
    message += ` | ongoing: ${formatDuration(ongoingMs)} so far (or loop restarted)`;
  }
  if (restarts.total > 0) {
    message += ` | ${restarts.total} watchdog ${restarts.total === 1 ? 'restart' : 'restarts'} in ${WINDOW_DAYS} days`;
  }
  if (restarts.flagged) {
    message += ` | ⚠ flapping: ${restarts.last24h} restarts in 24h`;
  }
  return { ok: true, message };
}
