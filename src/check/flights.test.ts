import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkFlights } from './flights.js';

const NOW = Date.parse('2026-10-09T12:00:00Z');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

describe('flights line', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-flights-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const seed = (events: { status: string; items?: number[]; at: number }[]) => {
    const byDay = new Map<string, string[]>();
    events.forEach((e, i) => {
      const day = new Date(e.at).toISOString().split('T')[0];
      const line = JSON.stringify({
        kind: 'flight',
        factory: 'f',
        flight: i,
        status: e.status,
        items: e.items ?? [],
        message: '',
        timestamp: e.at,
      });
      byDay.set(day, [...(byDay.get(day) ?? []), line]);
    });
    for (const [day, lines] of byDay) {
      writeFileSync(join(dir, `events.${day}.jsonl`), lines.join('\n') + '\n');
    }
  };

  it('counts flown, skipped and crates in the last 7 days', () => {
    seed([
      { status: 'shipped', items: [1, 2, 3], at: NOW - 10 * DAY },
      { status: 'shipped', items: [4, 5], at: NOW - 3 * DAY },
      { status: 'shipped', items: [6, 7, 8], at: NOW - 12 * MIN },
      { status: 'skipped', at: NOW - 2 * DAY },
      { status: 'skipped', at: NOW - 40 * MIN },
      { status: 'grounded', items: [9], at: NOW - 20 * MIN },
    ]);
    expect(checkFlights(dir, 30, NOW)).toEqual({
      ok: true,
      message: 'last flight 12m ago, 2 flown, 2 skipped, 1 grounded, 5 crates in 7 days',
    });
  });

  it('flags the line when the last flight is older than 2 intervals', () => {
    seed([{ status: 'shipped', items: [1], at: NOW - 61 * MIN }]);
    const result = checkFlights(dir, 30, NOW);
    expect(result.ok).toBe(true);
    expect(result.warn).toBe(true);
    expect(result.message).toContain('last flight 1h 1m ago');
    expect(result.message).toContain('older than 2 flight intervals of 30m');
  });

  it('does not flag at 2 intervals or without a schedule', () => {
    seed([{ status: 'shipped', items: [1], at: NOW - 60 * MIN }]);
    expect(checkFlights(dir, 30, NOW).warn).toBeUndefined();
    expect(checkFlights(dir, undefined, NOW).warn).toBeUndefined();
  });

  it('reads "no flights yet" without failing when there are no flight events', () => {
    expect(checkFlights(dir, 30, NOW)).toEqual({ ok: true, message: 'no flights yet' });
    expect(checkFlights(join(dir, 'nope'), 30, NOW)).toEqual({ ok: true, message: 'no flights yet' });
  });
});
