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
const NOW = Date.UTC(2026, 9, 5, 12, 0, 0);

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
    eventLog.record({ kind: 'review_verdict', factory: FACTORY, issue: 117, role: 'reviewer', rung: 0, pass: true, timestamp: NOW - 1000 });

    const github = new FakeGitHub({
      issues: [{ title: 'Make it live', labels: ['genesis:working'] }, { title: 'Other' }],
      pulls: [{ title: 'Some PR', head: 'b', base: 'main' }],
    });
    const live = await new LiveSources({ factoryId: FACTORY, github, now: () => NOW }).read();

    const snapshot = buildSnapshot({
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

  it('shows an unknown usage reading as empty meters, not made-up numbers', () => {
    const snapshot = buildSnapshot({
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
    expect(mapEventToWorldEvent({ ...base, stage: 'needs_you' })?.kind).toBe('needs_you');
    expect(mapEventToWorldEvent({ ...base, stage: 'pr_opened', pr: 9 })).toMatchObject({ kind: 'summary', text: 'Opened PR #9 for issue #5' });
  });

  it('reads tokens saved from Headroom /stats and tolerates it being down', async () => {
    const ok = (async () => new Response(JSON.stringify({ compression: { total_tokens_removed: 1234 } }))) as typeof fetch;
    const up = await new LiveSources({ factoryId: FACTORY, headroomUrl: 'http://x', fetchImpl: ok, now: () => NOW }).read();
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
