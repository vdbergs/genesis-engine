/**
 * Tests for the Headroom outage line: totals of seeded events, events older than 7 days left out,
 * and an open outage reported as ongoing with its elapsed time.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkOutages } from './outages.js';

const MIN_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MIN_MS;
const NOW = Date.parse('2026-10-09T12:00:00Z');

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'outages-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

type Seed = { kind: 'headroom_outage_start' | 'headroom_outage_end' | 'headroom_restart'; timestamp: number; durationMs?: number };

function seed(events: Seed[]): void {
  const byDay = new Map<string, string[]>();
  for (const event of events) {
    const day = new Date(event.timestamp).toISOString().split('T')[0];
    byDay.set(day, [...(byDay.get(day) ?? []), JSON.stringify({ factory: 'f1', ...event })]);
  }
  for (const [day, lines] of byDay) {
    writeFileSync(join(dir, `events.${day}.jsonl`), lines.join('\n') + '\n');
  }
}

const start = (ageMs: number): Seed => ({ kind: 'headroom_outage_start', timestamp: NOW - ageMs });
const restart = (ageMs: number): Seed => ({ kind: 'headroom_restart', timestamp: NOW - ageMs });
const end = (ageMs: number, durationMs: number): Seed => ({ kind: 'headroom_outage_end', timestamp: NOW - ageMs, durationMs });

describe('checkOutages', () => {
  it('reports no outages when there are none', () => {
    expect(checkOutages(dir, NOW)).toEqual({ ok: true, message: 'no headroom outages in 7 days' });
  });

  it('totals the count and downtime and leaves out events older than 7 days', () => {
    seed([
      start(8 * DAY_MS + 10 * MIN_MS),
      end(8 * DAY_MS, 30 * MIN_MS),
      start(3 * DAY_MS + 10 * MIN_MS),
      end(3 * DAY_MS, 10 * MIN_MS),
      start(DAY_MS + 4 * MIN_MS),
      end(DAY_MS, 4 * MIN_MS),
    ]);
    expect(checkOutages(dir, NOW)).toEqual({ ok: true, message: '2 outages, 14m down in 7 days' });
  });

  it('counts an end whose start is older than the window', () => {
    seed([start(8 * DAY_MS), end(6 * DAY_MS, 2 * DAY_MS)]);
    expect(checkOutages(dir, NOW).message).toBe('1 outage, 48h down in 7 days');
  });

  it('reports an open outage as ongoing with its elapsed time', () => {
    seed([start(3 * DAY_MS + 10 * MIN_MS), end(3 * DAY_MS, 10 * MIN_MS), start(3 * MIN_MS)]);
    const { ok, message } = checkOutages(dir, NOW);
    expect(ok).toBe(true);
    expect(message).toContain('2 outages, 13m down in 7 days');
    expect(message).toContain('ongoing: 3m so far');
  });

  it('closes an earlier unmatched start when a newer start appears', () => {
    seed([start(2 * DAY_MS), start(5 * MIN_MS)]);
    const { message } = checkOutages(dir, NOW);
    expect(message).toContain('2 outages, 5m down');
    expect(message).toContain('ongoing: 5m so far');
  });

  it('counts the watchdog restarts of the last 7 days and leaves out older ones', () => {
    seed([restart(DAY_MS), restart(3 * DAY_MS), restart(6 * DAY_MS), restart(8 * DAY_MS)]);
    expect(checkOutages(dir, NOW)).toEqual({
      ok: true,
      message: 'no headroom outages in 7 days | 3 watchdog restarts in 7 days',
    });
  });

  it('adds the restart count after the outage totals', () => {
    seed([start(2 * DAY_MS), end(2 * DAY_MS - 5 * MIN_MS, 5 * MIN_MS), restart(2 * DAY_MS)]);
    expect(checkOutages(dir, NOW).message).toBe('1 outage, 5m down in 7 days | 1 watchdog restart in 7 days');
  });

  it('flags the line for 4 restarts within 24 hours', () => {
    seed([restart(60 * MIN_MS), restart(180 * MIN_MS), restart(360 * MIN_MS), restart(600 * MIN_MS)]);
    expect(checkOutages(dir, NOW).message).toBe(
      'no headroom outages in 7 days | 4 watchdog restarts in 7 days | ⚠ flapping: 4 restarts in 24h',
    );
  });

  it('does not flag 3 restarts in 24 hours or 4 restarts spread over 3 days', () => {
    seed([restart(60 * MIN_MS), restart(180 * MIN_MS), restart(360 * MIN_MS)]);
    expect(checkOutages(dir, NOW).message).not.toContain('flapping');
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), 'outages-test-'));
    seed([restart(60 * MIN_MS), restart(DAY_MS + 60 * MIN_MS), restart(2 * DAY_MS), restart(2.5 * DAY_MS)]);
    expect(checkOutages(dir, NOW).message).not.toContain('flapping');
  });
});
