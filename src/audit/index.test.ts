import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProposalStore } from '../ceo/index.js';
import { testConfig } from '../config/test-config.js';
import { EventLog } from '../events/index.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { StaffLog } from '../staff/index.js';
import { auditConfig, runAudit, type RunAuditOptions } from './index.js';

const NOW = Date.UTC(2026, 9, 9, 10, 0, 0);

const suggestion = (title: string) => ({
  title,
  why: 'Seen in the audit.',
  build: ['Change it'],
  acceptance: ['A test shows it'],
  ownerChecks: [],
  dependsOn: [],
  labels: [],
});

describe('runAudit', () => {
  let dir: string;
  let db: DatabaseSync;
  let store: ProposalStore;
  let eventLog: EventLog;
  let staff: StaffLog;
  let logs: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'audit-run-'));
    db = new DatabaseSync(':memory:');
    store = new ProposalStore({ stateDir: dir });
    eventLog = new EventLog({ stateDir: dir });
    staff = new StaffLog({ db, now: () => NOW });
    logs = [];
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (provider: FakeProvider, overrides: Partial<RunAuditOptions> = {}) =>
    runAudit({
      config: testConfig(),
      provider,
      store,
      stateDir: dir,
      factoryId: 'f',
      eventLog,
      staff,
      openIssueTitles: () => ['Open ticket title'],
      doneTitles: () => ['Finished work title'],
      since: NOW - 7_200_000,
      now: () => NOW,
      log: (l) => logs.push(l),
      ...overrides,
    });

  const auditEvents = () => eventLog.readSince(NOW - 1000, NOW + 1000).filter((e) => e.kind === 'audit');

  it('defaults to a 120 minute interval', () => {
    const config = testConfig();
    delete config.audit;
    expect(auditConfig(config).interval_minutes).toBe(120);
  });

  it('keeps the report, hands at most 3 non-duplicate suggestions to the CEO, and records the events in order', async () => {
    store.add([suggestion('Already waiting for the owner')]);
    const rejected = store.add([suggestion('Rejected earlier by the owner')])[0];
    store.setStatus(rejected.id, 'rejected');
    const reply = JSON.stringify({
      findings: ['Workers need many rounds'],
      proposals: [
        suggestion('Open ticket title'),
        suggestion('Finished work title'),
        suggestion('Already waiting for the owner'),
        suggestion('Rejected earlier by the owner'),
        suggestion('Cache the test run'),
        suggestion('Cache the test run'),
        suggestion('Shorten worker prompts'),
        suggestion('Retry flaky browser tests'),
        suggestion('Report timings per role'),
      ],
    });
    const provider = new FakeProvider([createFakeResponse({ text: 'Report: 4 rounds.' }), createFakeResponse({ text: reply })]);

    const result = await run(provider);

    expect(result.proposals).toBe(3);
    const added = store.list().filter((p) => p.status === 'proposed').map((p) => p.proposal.title);
    expect(added).toEqual(['Already waiting for the owner', 'Cache the test run', 'Shorten worker prompts', 'Retry flaky browser tests']);

    const files = readdirSync(join(dir, 'audits'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.md$/);
    const report = readFileSync(join(dir, 'audits', files[0]), 'utf8');
    expect(report).toContain('Report: 4 rounds.');
    expect(report).toContain('Workers need many rounds');
    expect(report).toContain('## Turn-limit hits\n\nTurn-limit hits: none');
    expect(report).toContain('## Failed sessions\n\nFailed sessions: none');
    expect(report).toContain('## Idle polls and time to merge\n\nForeman idle polls: 0 of 0');
    expect(report).toContain('Time to merge: none merged');

    expect(provider.requests.map((r) => r.caller)).toEqual(['auditor', 'performance_reviewer']);
    expect(provider.requests[0].model).toBe(testConfig().roles.auditor?.model);
    expect(auditEvents().map((e) => (e.kind === 'audit' ? e.phase : ''))).toEqual(['started', 'report_written', 'handed_to_ceo']);
    expect(staff.view().recent.map((m) => m.role).sort()).toEqual(['auditor', 'performance_reviewer']);
  });

  it('writes the turn-limit hits into the report, grouped by ticket and role', async () => {
    const turnLimit = (issue: number, timestamp: number, lastStep: string) =>
      eventLog.record({ kind: 'turn_limit', factory: 'f', issue, role: 'worker', turns: 40, lastStep, timestamp });
    turnLimit(7, NOW - 3000, 'Read');
    turnLimit(7, NOW - 2000, 'Bash');
    turnLimit(8, NOW - 1000, 'Edit');
    const provider = new FakeProvider([createFakeResponse({ text: 'Report.' }), createFakeResponse({ text: '{"findings":[],"proposals":[]}' })]);

    const result = await run(provider);

    const report = readFileSync(result.report!, 'utf8');
    expect(report).toContain('## Turn-limit hits');
    expect(report).toContain('Turn-limit hits: 3');
    expect(report).toContain('- #7 worker: 2 hits (repeated), turns 40/40, last step Bash');
    expect(report).toContain('- #8 worker: 1 hit, turns 40, last step Edit');
  });

  it('stops cleanly at the token cap: the report is kept, nothing goes to the CEO, no reviewer call', async () => {
    const config = testConfig({ audit: { token_cap: 10 } });
    const provider = new FakeProvider([
      createFakeResponse({ text: 'Report: quiet period.', usage: { input: 8, output: 5 } }),
      createFakeResponse({ text: JSON.stringify([suggestion('Never reaches the CEO')]) }),
    ]);

    const result = await run(provider, { config });

    expect(result.stoppedBy).toBe('token_cap');
    expect(provider.requests).toHaveLength(1);
    expect(store.list()).toEqual([]);
    const files = readdirSync(join(dir, 'audits'));
    expect(files.every((f) => f.endsWith('.md'))).toBe(true);
    expect(files).toHaveLength(1);
    expect(logs.some((l) => /token cap reached \(13 of 10\)/.test(l))).toBe(true);
    expect(auditEvents().map((e) => (e.kind === 'audit' ? e.phase : ''))).toEqual(['started', 'report_written']);
    expect(staff.view().recent.find((m) => m.role === 'performance_reviewer')?.outcome).toBe('token cap');
  });

  it('with no budget at all, calls no model and writes no report', async () => {
    const config = testConfig();
    config.audit = { token_cap: 1 };
    // A cap below the first call cannot be known beforehand; a zero cap is refused up front.
    (config.audit as { token_cap: number }).token_cap = 0;
    const provider = new FakeProvider([]);

    const result = await run(provider, { config });

    expect(provider.requests).toHaveLength(0);
    expect(existsSync(join(dir, 'audits'))).toBe(false);
    expect(result.report).toBeUndefined();
    expect(logs.some((l) => /token cap is not positive/.test(l))).toBe(true);
  });

  it('does not throw when the model fails, and ends the session as failed', async () => {
    const provider = new FakeProvider([new Error('proxy down')]);
    const result = await run(provider);
    expect(result.proposals).toBe(0);
    expect(logs.some((l) => /failed: proxy down/.test(l))).toBe(true);
    expect(staff.view().recent[0]?.status).toBe('failed');
  });
});
