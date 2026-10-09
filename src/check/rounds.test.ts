/**
 * Tests for the round failures line: the top 3 reasons in descending order, rounds older than
 * 7 days left out, and the number of tickets that needed 3+ rounds.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RoundFailedEvent, RoundFailureReason } from '../events/types.js';
import { checkRounds } from './rounds.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-10-09T12:00:00Z');

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rounds-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function failed(issue: number, round: number, reason: RoundFailureReason, ageMs = 0): RoundFailedEvent {
  return { kind: 'round_failed', factory: 'f1', issue, round, reason, step: reason, timestamp: NOW - ageMs };
}

function seed(events: RoundFailedEvent[]): void {
  const byDay = new Map<string, string[]>();
  for (const event of events) {
    const day = new Date(event.timestamp).toISOString().split('T')[0];
    byDay.set(day, [...(byDay.get(day) ?? []), JSON.stringify(event)]);
  }
  for (const [day, lines] of byDay) {
    writeFileSync(join(dir, `events.${day}.jsonl`), lines.join('\n') + '\nnot json\n');
  }
}

describe('checkRounds', () => {
  it('lists the top 3 reasons in descending order and leaves out rounds older than 7 days', () => {
    seed([
      ...[1, 2, 3].map((i) => failed(i, 1, 'full_check')),
      ...[1, 2, 3, 4, 5].map((i) => failed(10 + i, 1, 'unit_tests')),
      failed(20, 1, 'other'),
      failed(21, 1, 'other'),
      failed(22, 1, 'drift'),
      // Older than 7 days: would make browser_tests the top reason if counted.
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => failed(30 + i, 1, 'browser_tests', 8 * DAY_MS)),
    ]);

    const result = checkRounds(dir, NOW);

    expect(result.ok).toBe(true);
    expect(result.message).toBe('top: unit_tests 5, full_check 3, other 2 | 0 tickets needed 3+ rounds');
  });

  it('counts the tickets that needed 3+ rounds, not counting old rounds', () => {
    seed([
      failed(1, 1, 'other'),
      failed(2, 1, 'other'),
      failed(2, 2, 'other'),
      failed(3, 1, 'other'),
      failed(3, 2, 'other'),
      failed(3, 3, 'other'),
      ...[1, 2, 3, 4, 5].map((round) => failed(4, round, 'other')),
      failed(5, 3, 'other', 8 * DAY_MS),
    ]);

    expect(checkRounds(dir, NOW).message).toContain('| 2 tickets needed 3+ rounds');
  });

  it('says so when there are no failed rounds, and still passes', () => {
    expect(checkRounds(dir, NOW)).toEqual({ ok: true, message: 'no failed rounds in 7 days' });
  });
});
