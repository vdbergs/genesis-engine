/** Recording and replaying a session: order, pacing, and the fixture's coverage of every mechanic. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventLog } from '../events/index.js';
import type { Event } from '../events/types.js';
import { mapEventToWorldEvent } from '../world/snapshot.js';
import { ReplaySource, parseSpeed, readRecording } from './index.js';
import { ReplayLive } from './serve.js';

const FIXTURE = join(process.cwd(), 'tests', 'fixtures', 'replay', 'greybox-session.jsonl');

const T0 = 1_780_000_000_000;
const session: Event[] = [
  { kind: 'run_progress', factory: 'f', issue: 1, stage: 'picked', timestamp: T0 },
  { kind: 'run_progress', factory: 'f', issue: 1, stage: 'worker_round', round: 1, model: 'muse', timestamp: T0 + 3_000 },
  { kind: 'review_verdict', factory: 'f', issue: 1, role: 'reviewer', rung: 0, pass: true, timestamp: T0 + 3_000 },
  { kind: 'run_progress', factory: 'f', issue: 1, stage: 'merged', pr: 4, timestamp: T0 + 12_000 },
  { kind: 'flight', factory: 'f', flight: 1, status: 'shipped', items: [1], message: 'ok', timestamp: T0 + 60_000 },
];

describe('replay', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-replay-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function record(events: Event[]): string {
    const file = join(dir, 'session.jsonl');
    const log = new EventLog({ stateDir: dir, recordTo: file });
    for (const event of events) log.record(event);
    return file;
  }

  it('replays a recorded session as the same events in the same order', async () => {
    const file = record(session);
    const source = new ReplaySource(readRecording(file));
    const seen: Event[] = [];
    await source.play((event) => seen.push(event), { sleep: async () => {} });
    expect(seen).toEqual(session);
  });

  it('at 60x waits the recorded gap divided by 60, within 5%', async () => {
    const source = new ReplaySource(readRecording(record(session)));
    const waits: number[] = [];
    await source.play(() => {}, { speed: 60, sleep: async (ms) => void waits.push(ms) });

    // The two events 3 s apart share a timestamp with the next: no wait for a zero gap.
    const gaps = session.slice(1).map((e, i) => e.timestamp - session[i].timestamp).filter((g) => g > 0);
    expect(waits).toHaveLength(gaps.length);
    gaps.forEach((gap, i) => {
      expect(Math.abs(waits[i] - gap / 60)).toBeLessThanOrEqual((gap / 60) * 0.05);
    });
  });

  it('really waits those gaps on the clock', async () => {
    vi.useFakeTimers();
    try {
      const source = new ReplaySource(readRecording(record(session)));
      const at: number[] = [];
      const start = Date.now();
      const done = source.play(() => at.push(Date.now() - start), { speed: 60 });
      await vi.advanceTimersByTimeAsync(60_000 / 60 + 1);
      await done;
      expect(at).toEqual([0, 50, 50, 200, 1000]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('parses --speed as 1, 10 or 60 and rejects the rest', () => {
    expect(parseSpeed(undefined)).toBe(1);
    expect(parseSpeed('10')).toBe(10);
    expect(parseSpeed('60x')).toBe(60);
    expect(() => parseSpeed('5')).toThrow(/--speed/);
    expect(() => parseSpeed('fast')).toThrow(/--speed/);
  });

  it('skips a malformed recording line', () => {
    const file = record(session.slice(0, 2));
    const lines = readFileSync(file, 'utf8').split('\n');
    writeFileSync(file, [lines[0], 'not json', lines[1], ''].join('\n'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(readRecording(file).map((r) => r.event)).toEqual(session.slice(0, 2));
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the greybox fixture', () => {
  const events = readRecording(FIXTURE).map((r) => r.event);
  const find = (predicate: (e: Event) => boolean): Event[] => events.filter(predicate);

  const mechanics: Record<string, (e: Event) => boolean> = {
    work: (e) => e.kind === 'run_progress' && (e.stage === 'picked' || e.stage === 'worker_round'),
    review: (e) => e.kind === 'review_verdict' && e.role === 'reviewer' && e.pass,
    rescue: (e) => e.kind === 'escalation' && e.fromRung === 0 && e.toRung === 1,
    cleaning: (e) => e.kind === 'compaction',
    'needs-you': (e) => e.kind === 'run_progress' && e.stage === 'needs_you',
    limits: (e) => e.kind === 'poller_alert' && e.eventType === 'weekly_limit',
    merge: (e) => e.kind === 'run_progress' && e.stage === 'merged',
    'plane departure': (e) => e.kind === 'flight' && e.status === 'shipped',
  };

  for (const [name, matches] of Object.entries(mechanics)) {
    it(`has a ${name} event that maps to a world event`, () => {
      const found = find(matches);
      expect(found.length).toBeGreaterThan(0);
      expect(mapEventToWorldEvent(found[0])).not.toBeNull();
    });
  }

  it('maps each mechanic to its own kind of world event', () => {
    const kinds = Object.values(mechanics).map((matches) => mapEventToWorldEvent(find(matches)[0])?.kind);
    expect(new Set(kinds).size).toBe(Object.keys(mechanics).length);
  });

  it('merges each issue once and never ships more crates than have merged', () => {
    const merged: number[] = [];
    let crates = 0;
    for (const e of events) {
      if (e.kind === 'run_progress' && e.stage === 'merged') {
        merged.push(e.issue);
        crates += 1;
      }
      if (e.kind === 'flight' && e.status === 'shipped') {
        expect(crates).toBeGreaterThanOrEqual(e.items.length);
        crates -= e.items.length;
      }
    }
    expect(new Set(merged).size).toBe(merged.length);
  });

  it('is in time order', () => {
    const times = readRecording(FIXTURE).map((r) => r.t);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });
});

describe('ReplayLive rounds', () => {
  const progress = (stage: 'picked' | 'worker_round' | 'merged' | 'needs_you', issue: number, round?: number): Event =>
    ({ kind: 'run_progress', factory: 'acme/app', issue, stage, ...(round !== undefined ? { round } : {}), timestamp: 1 }) as Event;
  const rounds = async (live: ReplayLive) => (await live.read()).activeIssues.map((a) => [a.issue, a.round]);

  it('reports the round after worker_round events', async () => {
    const live = new ReplayLive();
    live.apply(progress('picked', 5));
    live.apply(progress('worker_round', 5, 1));
    live.apply(progress('worker_round', 5, 2));
    expect(await rounds(live)).toEqual([[5, 2]]);
  });

  it('clears the round on merged, needs_you and a new picked', async () => {
    const live = new ReplayLive();
    live.apply(progress('worker_round', 5, 3));
    live.apply(progress('merged', 5));
    expect(await rounds(live)).toEqual([]);
    live.apply(progress('worker_round', 6, 3));
    live.apply(progress('needs_you', 6));
    expect(await rounds(live)).toEqual([]);
    live.apply(progress('worker_round', 7, 4));
    live.apply(progress('picked', 7));
    expect(await rounds(live)).toEqual([[7, undefined]]);
  });
});
