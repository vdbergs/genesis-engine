/**
 * Tests for the drift requeue line: a requeue then a passing or failing full check, a ticket
 * requeued twice counted once, and events older than 7 days left out.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Event } from '../events/types.js';
import { checkDriftRequeue, readDriftRequeueEvents, summarizeDriftRequeue } from './drift-requeue.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.parse('2026-10-09T12:00:00Z');

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'drift-requeue-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function requeue(issue: number, ageMs: number): Event {
  return { kind: 'drift_requeue', factory: 'f1', pr: issue + 100, issue, timestamp: NOW - ageMs };
}

function result(issue: number, pass: boolean, ageMs: number): Event {
  return { kind: 'full_check_result', factory: 'f1', issue, pass, timestamp: NOW - ageMs };
}

function seed(events: Event[]): void {
  const byDay = new Map<string, string[]>();
  for (const event of events) {
    const day = new Date(event.timestamp).toISOString().split('T')[0];
    byDay.set(day, [...(byDay.get(day) ?? []), JSON.stringify(event)]);
  }
  for (const [day, lines] of byDay) {
    writeFileSync(join(dir, `events.${day}.jsonl`), lines.join('\n') + '\nnot json\n');
  }
}

describe('checkDriftRequeue', () => {
  it('counts a requeue followed by a passing full check as 1 requeued and 1 passed', () => {
    seed([requeue(1, 2 * HOUR_MS), result(1, true, HOUR_MS)]);
    expect(summarizeDriftRequeue(readDriftRequeueEvents(dir, NOW))).toEqual({ requeued: 1, passed: 1, failedAgain: 0 });
    expect(checkDriftRequeue(dir, NOW)).toEqual({ ok: true, message: 'requeued 1, passed after requeue 1, failed again 0' });
  });

  it('counts a requeue followed by a failing full check as 1 failed again', () => {
    seed([requeue(1, 2 * HOUR_MS), result(1, false, HOUR_MS)]);
    expect(summarizeDriftRequeue(readDriftRequeueEvents(dir, NOW))).toEqual({ requeued: 1, passed: 0, failedAgain: 1 });
  });

  it('counts a ticket requeued twice once, by the outcome of its first requeue', () => {
    seed([
      requeue(1, 4 * HOUR_MS),
      result(1, false, 3 * HOUR_MS),
      requeue(1, 2 * HOUR_MS),
      result(1, true, HOUR_MS),
    ]);
    expect(summarizeDriftRequeue(readDriftRequeueEvents(dir, NOW))).toEqual({ requeued: 1, passed: 0, failedAgain: 1 });
  });

  it('leaves out events older than 7 days', () => {
    seed([requeue(1, 8 * DAY_MS), result(1, true, 8 * DAY_MS - HOUR_MS), requeue(2, HOUR_MS)]);
    expect(summarizeDriftRequeue(readDriftRequeueEvents(dir, NOW))).toEqual({ requeued: 1, passed: 0, failedAgain: 0 });
  });

  it('ignores a full check from before the requeue', () => {
    seed([result(1, true, 3 * HOUR_MS), requeue(1, 2 * HOUR_MS)]);
    expect(summarizeDriftRequeue(readDriftRequeueEvents(dir, NOW))).toEqual({ requeued: 1, passed: 0, failedAgain: 0 });
  });

  it('says so when there are none, and still passes', () => {
    expect(checkDriftRequeue(dir, NOW)).toEqual({ ok: true, message: 'none in the last 7 days' });
  });
});
