/**
 * Live snapshot tests: factories, usage and events built from a fake store, usage file and event log.
 */

import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSnapshot, mapEventToWorldEvent } from './snapshot.js';
import { EventLog } from '../events/index.js';
import { StatusLineFileSource } from '../usage/readings.js';
import { FakeGitHub } from '../github/fake.js';
import { LiveSources } from '../serve/live.js';
import type { UsageLimitsState } from '../usage/limits.js';

const FACTORY = 'vdbergs/genesis-engine';
// The event log reads today's file, so the fixtures happen now.
const NOW = Date.now();

const usageLimits = {
  weeklyLimit: 0.5,
  weeklyAlertsSentThisWeek: [],
  pendingAlertBeforeRaisedLimit: false,
  factoryOpen: true,
  closedReason: null,
  lastWeeklyResetsAtMs: NOW,
} as UsageLimitsState;

describe('live snapshot', () => {
  it('builds the factory, usage and events from the store, usage file and event log', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'genesis-live-'));
    const weeklyReset = Math.floor(NOW / 1000) + 3 * 24 * 3600;
    const fiveHourReset = Math.floor(NOW / 1000) + 2 * 3600;
    const file = join(dir, 'usage.json');
    writeFileSync(
      file,
      JSON.stringify({
        weekly_used_percentage: 23,
        weekly_resets_at: weeklyReset,
        five_hour_used_percentage: 7,
        five_hour_resets_at: fiveHourReset,
        written_at: NOW - 1000,
      }),
    );
    const usageReading = await new StatusLineFileSource({ filePath: file, clock: () => NOW }).read();

    const eventLog = new EventLog({ stateDir: dir });
    eventLog.record({ kind: 'run_progress', factory: FACTORY, issue: 117, stage: 'picked', timestamp: NOW - 3000 });
    eventLog.record({ kind: 'run_progress', factory: FACTORY, issue: 117, stage: 'worker_round', round: 1, model: 'muse', timestamp: NOW - 2000 });
    eventLog.record({ kind: 'review_verdict', factory: FACTORY, issue: 117, role: 'reviewer', rung: 0, model: 'sonnet', pass: true, timestamp: NOW - 1000 });

    const github = new FakeGitHub({
      issues: [{ title: 'Make it live', labels: ['genesis:working'] }, { title: 'Other' }],
      pulls: [{ title: 'Some PR', head: 'b', base: 'main' }],
    });
    const live = await new LiveSources({ factoryId: FACTORY, github, now: () => NOW }).read();

    const snapshot = buildSnapshot({
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      factoryStore: { factories: {} },
      usageLimits,
      usageReading,
      factoryIds: [FACTORY],
      escalation: [],
      queuedIssues: [],
      activeIssues: live.activeIssues,
      openPulls: live.openPulls,
      eventLog: eventLog.getAll(),
      factoryTiers: {},
      headroomTokensSavedToday: 4200,
      proxyHealthy: true,
      nowMs: NOW,
    });

    expect(snapshot.factories.map((f) => f.id)).toEqual([FACTORY]);
    const [factory] = snapshot.factories;
    expect(factory.isOpen).toBe(true);
    expect(factory.zones[0].agents[0]).toMatchObject({ activity: 'working', currentIssue: 1 });
    expect(factory.dockQueue).toHaveLength(1);
    expect(factory.dockQueue[0].title).toBe('Some PR');

    expect(snapshot.hq.usage.weeklyFraction).toBeCloseTo(0.23);
    expect(snapshot.hq.usage.fiveHourFraction).toBeCloseTo(0.07);
    expect(snapshot.hq.usage.weeklyResetsAtMs).toBe(weeklyReset * 1000);
    expect(snapshot.hq.usage.fiveHourResetsAtMs).toBe(fiveHourReset * 1000);
    expect(snapshot.hq.usage.headroomTokensSavedToday).toBe(4200);

    // Newest first; the verdict, worker round and pick all show.
    expect(snapshot.events.map((e) => e.kind)).toEqual(['verdict', 'summary', 'issue_started']);
  });

  it('reports issue titles and keeps them after an issue closes', async () => {
    const github = new FakeGitHub({ issues: [{ title: 'Greybox: HQ' }, { title: 'Greybox: factory' }] });
    let now = NOW;
    const source = new LiveSources({ factoryId: FACTORY, github, now: () => now });
    expect((await source.read()).issueTitles).toEqual({ '1': 'Greybox: HQ', '2': 'Greybox: factory' });

    await github.closeIssue(1);
    now += 60_000; // past the cache window
    expect((await source.read()).issueTitles).toEqual({ '1': 'Greybox: HQ', '2': 'Greybox: factory' });
  });

  it('marks the factory needs-you from labelled issues, skips parked ones, and maps legacy default events', async () => {
    const github = new FakeGitHub({
      issues: [
        { title: 'Stuck', labels: ['needs-you'] },
        { title: 'Parked', labels: ['needs-you', 'genesis:parked'] },
        { title: 'Fine' },
      ],
    });
    const live = await new LiveSources({ factoryId: FACTORY, github, now: () => NOW }).read();
    expect(live.needsYouIssues).toEqual({ [FACTORY]: [1] });

    const snapshot = buildSnapshot({
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      factoryStore: { factories: {} },
      usageLimits,
      factoryIds: [FACTORY],
      escalation: [],
      queuedIssues: [],
      activeIssues: [],
      needsYouIssues: live.needsYouIssues,
      eventLog: [{ kind: 'run_progress', factory: 'default', issue: 1, stage: 'needs_you', reason: 'other', timestamp: NOW }],
      factoryTiers: {},
      headroomTokensSavedToday: 0,
      proxyHealthy: true,
      nowMs: NOW,
    });

    expect(snapshot.factories[0]).toMatchObject({ nameplate: 'needs-you', needsYou: [1] });
    expect(snapshot.events[0]).toMatchObject({ kind: 'needs_you', factory: FACTORY, issue: 1 });
  });

  it('shows an unknown usage reading as empty meters, not made-up numbers', () => {
    const snapshot = buildSnapshot({
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      factoryStore: { factories: {} },
      usageLimits,
      factoryIds: [FACTORY],
      escalation: [],
      queuedIssues: [],
      activeIssues: [],
      eventLog: [],
      factoryTiers: {},
      headroomTokensSavedToday: 0,
      proxyHealthy: true,
      nowMs: NOW,
    });
    expect(snapshot.hq.usage.weeklyFraction).toBe(0);
    expect(snapshot.hq.usage.fiveHourFraction).toBe(0);
    expect(snapshot.events).toEqual([]);
  });

  it('maps run progress to world events', () => {
    const base = { kind: 'run_progress' as const, factory: FACTORY, issue: 5, timestamp: 1 };
    expect(mapEventToWorldEvent({ ...base, stage: 'picked' })?.kind).toBe('issue_started');
    expect(mapEventToWorldEvent({ ...base, stage: 'merged', pr: 9 })?.kind).toBe('issue_finished');
    expect(mapEventToWorldEvent({ ...base, stage: 'needs_you', reason: 'other' })?.kind).toBe('needs_you');
    expect(mapEventToWorldEvent({ ...base, stage: 'pr_opened', pr: 9 })).toMatchObject({ kind: 'summary', text: 'Opened PR #9 for issue #5' });
  });

  it('carries the round on a worker round summary, keeping its text', () => {
    const base = { kind: 'run_progress' as const, factory: FACTORY, issue: 5, timestamp: 1 };
    expect(mapEventToWorldEvent({ ...base, stage: 'worker_round', round: 2, model: 'qwen' })).toMatchObject({
      kind: 'summary',
      round: 2,
      text: 'Worker round 2 on issue #5 (qwen)',
    });
    expect(mapEventToWorldEvent({ ...base, stage: 'worker_round' })).toMatchObject({ round: 1 });
  });

  it('sets the busy worker round from the log, as after a page reload', () => {
    const snapshot = buildSnapshot({
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      factoryStore: { factories: {} },
      usageLimits,
      factoryIds: [FACTORY],
      escalation: [{ model: 'gemma', max_rounds: 1 }, 'needs_you'] as never,
      queuedIssues: [],
      activeIssues: [{ factory: FACTORY, issue: 7, stage: 'working' }],
      eventLog: [
        { kind: 'run_progress', factory: FACTORY, issue: 7, stage: 'worker_round', round: 1, model: 'qwen', timestamp: 1 },
        { kind: 'run_progress', factory: FACTORY, issue: 7, stage: 'worker_round', round: 2, model: 'qwen', timestamp: 2 },
      ] as never,
      factoryTiers: {},
      headroomTokensSavedToday: 0,
      proxyHealthy: true,
      nowMs: NOW,
    });
    expect(snapshot.factories[0].zones[0].agents[0].round).toBe(2);
  });

  it('takes the worker and reviewer models from what genesis run logged for the in-flight issue', () => {
    const snapshot = buildSnapshot({
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      factoryStore: { factories: {} },
      usageLimits,
      factoryIds: [FACTORY],
      escalation: [{ model: 'gemma', max_rounds: 1 }, 'needs_you'] as never,
      queuedIssues: [],
      activeIssues: [{ factory: FACTORY, issue: 7, stage: 'working' }],
      eventLog: [
        { kind: 'run_progress', factory: FACTORY, issue: 7, stage: 'worker_round', round: 2, model: 'qwen', timestamp: 1 },
        { kind: 'review_verdict', factory: FACTORY, issue: 7, role: 'reviewer', rung: 1, model: 'sonnet-4', pass: false, timestamp: 2 },
      ] as never,
      factoryTiers: {},
      headroomTokensSavedToday: 0,
      proxyHealthy: true,
      nowMs: NOW,
    });
    const [worker, reviewer] = snapshot.factories[0].zones[0].agents;
    expect(worker.model).toBe('qwen');
    expect(reviewer.model).toBe('sonnet-4');

    const idle = buildSnapshot({
      raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      factoryStore: { factories: {} },
      usageLimits,
      factoryIds: [FACTORY],
      escalation: [{ model: 'gemma', max_rounds: 1 }, 'needs_you'] as never,
      queuedIssues: [],
      activeIssues: [],
      eventLog: [],
      factoryTiers: {},
      headroomTokensSavedToday: 0,
      proxyHealthy: true,
      nowMs: NOW,
    });
    // No issue in flight: the ladder's first rung, not a made-up model.
    expect(idle.factories[0].zones[0].agents[0].model).toBe('gemma');
  });

  it("counts Headroom's tokens saved from the day's baseline, across proxy and server restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'genesis-headroom-'));
    const savingsFile = join(dir, 'headroom-savings.json');
    let total = 0;
    const stats = (async () => new Response(JSON.stringify({ compression: { total_tokens_removed: total } }))) as typeof fetch;
    let now = new Date(2026, 9, 4, 23, 0).getTime();
    const sources = (): LiveSources =>
      new LiveSources({ factoryId: FACTORY, headroomUrl: 'http://x', fetchImpl: stats, savingsFile, now: () => now });
    const read = async (source: LiveSources, at: number, counter: number): Promise<number> => {
      now = at;
      total = counter;
      return (await source.read()).headroomTokensSavedToday;
    };
    const day = (hour: number): number => new Date(2026, 9, 5, hour, 0).getTime();

    let source = sources();
    // First reading ever: earlier savings can't be told apart from today's.
    expect(await read(source, new Date(2026, 9, 4, 23, 0).getTime(), 5000)).toBe(0);
    expect(await read(source, new Date(2026, 9, 4, 23, 30).getTime(), 6000)).toBe(1000);
    // A new day starts from the last reading of the day before.
    expect(await read(source, day(9), 6500)).toBe(500);
    // A server restart keeps the day's baseline.
    source = sources();
    expect(await read(source, day(10), 7000)).toBe(1000);
    // The proxy restarted: today's earlier savings carry, its new count adds.
    expect(await read(source, day(11), 300)).toBe(1300);
    expect(await read(source, day(12), 800)).toBe(1800);
  });

  it('reads tokens saved from Headroom /stats and tolerates it being down', async () => {
    let total = 1000;
    let now = NOW;
    const ok = (async () => new Response(JSON.stringify({ compression: { total_tokens_removed: total } }))) as typeof fetch;
    const source = new LiveSources({ factoryId: FACTORY, headroomUrl: 'http://x', fetchImpl: ok, now: () => now });
    await source.read();
    total = 2234;
    now += 10_000;
    const up = await source.read();
    expect(up.headroomTokensSavedToday).toBe(1234);
    expect(up.proxyHealthy).toBe(true);

    const bad = (async () => {
      throw new Error('down');
    }) as typeof fetch;
    const down = await new LiveSources({ factoryId: FACTORY, headroomUrl: 'http://x', fetchImpl: bad, now: () => NOW }).read();
    expect(down.headroomTokensSavedToday).toBe(0);
    expect(down.proxyHealthy).toBe(false);
  });
});
