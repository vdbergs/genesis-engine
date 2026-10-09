/**
 * Scenario tests: each situation from the 2026-10-04 list, with the expected
 * action, run against the real approvals policy and a recording fake world.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ApprovalPolicy } from '../approvals/policy.js';
import { DEFAULT_APPROVALS } from '../approvals/defaults.js';
import { Approvals } from '../approvals/service.js';
import { ApprovalStore } from '../approvals/store.js';
import type { ApprovalsConfig } from '../approvals/types.js';
import { TokenLedger } from '../caps/token-ledger.js';
import { FakeEventLog } from '../events/fake.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { loadConfig } from '../config/load.js';
import type { ChiefEngineerConfig } from '../config/types.js';
import {
  ChiefEngineer,
  CHIEF_ENGINEER_USAGE_CLASS,
  DEFAULT_CHIEF_ENGINEER_CONFIG,
  chiefEngineerConfig,
  type ChiefEngineerActions,
  type PrState,
  type KnownFix,
  type Snapshot,
} from './index.js';
import { knownFixes } from './actions.js';

const NOW = Date.UTC(2026, 9, 5, 12, 0, 0);
const MIN = 60_000;
const root = resolve('/work/factory');

let dir: string;
let calls: string[];
let approvals: Approvals;
let clock: number;

const actions: ChiefEngineerActions = {
  requeueQa: async (pr) => void calls.push(`requeueQa:${pr}`),
  updateBranch: async (pr, branch) => void calls.push(`updateBranch:${pr}:${branch}`),
  requeueFresh: async (pr) => void calls.push(`requeueFresh:${pr.number}`),
  fix: async (pr) => void calls.push(`fix:${pr.number}`),
  sendBack: async (pr, text) => void calls.push(`sendBack:${pr}:${text}`),
  resetAgent: async (id) => void calls.push(`reset:${id}`),
  reassign: async (id, issue) => void calls.push(`reassign:${id}:${issue}`),
  prioritise: async (issues) => void calls.push(`prioritise:${issues.join(',')}`),
  needsYou: async (message) => void calls.push(`needsYou:${message}`),
};

function build(
  opts: {
    approvals?: ApprovalsConfig;
    provider?: FakeProvider;
    cap?: number;
    config?: ChiefEngineerConfig;
    onDriftRequeue?: (pr: PrState) => void;
    knownFixes?: (issue: number) => KnownFix[];
  } = {},
) {
  approvals = new Approvals({
    policy: new ApprovalPolicy(opts.approvals ?? DEFAULT_APPROVALS, ['test', 'lint', 'typecheck', 'build']),
    store: new ApprovalStore({ stateDir: dir }),
    events: new FakeEventLog(),
    pollMs: 5,
  });
  return new ChiefEngineer({
    factory: 'o/r',
    repoRoot: root,
    gate: approvals,
    actions,
    provider: opts.provider,
    role: { model: 'opus', effort: 'medium' },
    ledger: new TokenLedger({
      dailyBudgets: opts.cap === undefined ? {} : { [CHIEF_ENGINEER_USAGE_CLASS]: opts.cap },
      clock: () => clock,
    }),
    config: opts.config,
    onDriftRequeue: opts.onDriftRequeue,
    knownFixes: opts.knownFixes,
    now: () => clock,
  });
}

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  prs: [],
  agents: [],
  lastMergeAt: NOW,
  criticalPath: [],
  ...over,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chief-'));
  calls = [];
  clock = NOW;
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('scenarios', () => {
  it('re-queues QA for a PR parked after an interrupted run', async () => {
    const ce = build();
    const [record] = await ce.tick(snap({ prs: [{ number: 5, branch: 'swarm/issue-5-a', qa: 'needs_human' }] }));
    expect(calls).toEqual(['requeueQa:5']);
    expect(record).toMatchObject({ action: 'requeue_qa', outcome: 'done' });
    expect(record.reason).toBeTruthy();
  });

  it('updates the branch when CI broke from drift', async () => {
    const ce = build();
    await ce.tick(snap({ prs: [{ number: 6, branch: 'swarm/issue-6-a', ci: 'failure', ciCause: 'drift' }] }));
    expect(calls).toEqual(['updateBranch:6:swarm/issue-6-a']);
  });

  describe('drift revert', () => {
    const drift = (driftRequeues?: number): Snapshot =>
      snap({ prs: [{ number: 6, branch: 'genesis/issue-6', issue: 6, ci: 'failure', ciCause: 'drift', driftRequeues }] });

    it('requeues a first drift revert on a fresh branch, with no needs-you', async () => {
      const requeued: number[] = [];
      const ce = build({ onDriftRequeue: (pr) => requeued.push(pr.number) });
      const [record] = await ce.tick(drift(0));
      expect(record).toMatchObject({ action: 'requeue_fresh', outcome: 'done' });
      expect(calls).toEqual(['requeueFresh:6']);
      expect(requeued).toEqual([6]);
    });

    it('raises needs-you on a second drift revert, without requeueing', async () => {
      const requeued: number[] = [];
      const ce = build({ onDriftRequeue: (pr) => requeued.push(pr.number) });
      const [record] = await ce.tick(drift(1));
      expect(record).toMatchObject({ action: 'escalate', outcome: 'done' });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatch(/^needsYou:/);
      expect(requeued).toEqual([]);
    });

    it('emits the event once for one requeue, not again on a later tick', async () => {
      const requeued: number[] = [];
      const ce = build({ onDriftRequeue: (pr) => requeued.push(pr.number) });
      await ce.tick(drift(0));
      clock += MIN;
      await ce.tick(drift(0));
      expect(requeued).toEqual([6]);
    });

    it('emits no event when the requeue fails', async () => {
      const requeued: number[] = [];
      const ce = build({ onDriftRequeue: (pr) => requeued.push(pr.number) });
      vi.spyOn(actions, 'requeueFresh').mockRejectedValueOnce(new Error('boom'));
      const [record] = await ce.tick(drift(0));
      expect(record).toMatchObject({ action: 'requeue_fresh', outcome: 'failed' });
      expect(requeued).toEqual([]);
    });

    it('raises needs-you straight away for a non-drift revert, without requeueing', async () => {
      const requeued: number[] = [];
      const ce = build({ onDriftRequeue: (pr) => requeued.push(pr.number) });
      const [record] = await ce.tick(
        snap({ prs: [{ number: 8, branch: 'genesis/issue-8', issue: 8, ci: 'failure', ciCause: 'other', driftRequeues: 0 }] }),
      );
      expect(record).toMatchObject({ action: 'escalate', outcome: 'done' });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatch(/^needsYou:/);
      expect(requeued).toEqual([]);
    });

    it('does not let the model requeue a second drift revert', async () => {
      const provider = new FakeProvider([
        createFakeResponse({ text: '[{"index":0,"action":"requeue_fresh","reason":"try again"}]' }),
      ]);
      const ce = build({ provider });
      const [record] = await ce.tick(drift(1));
      expect(record).toMatchObject({ action: 'requeue_fresh', outcome: 'failed' });
      expect(calls).toEqual([]);
    });
  });

  it('asks before touching a stale lockfile, and fixes it once approved', async () => {
    const ce = build();
    const pending = ce.tick(
      snap({ prs: [{ number: 7, branch: 'swarm/issue-7-a', ci: 'failure', ciCause: 'stale_lockfile' }] }),
    );
    await waitFor(() => approvals.list({ status: 'pending' }).length === 1);
    expect(calls).toEqual([]);
    const [ask] = approvals.list({ status: 'pending' });
    expect(ask.requestedBy).toBe('chief-engineer');
    approvals.decide(ask.id, 'approve', 'cli');
    const [record] = await pending;
    expect(record).toMatchObject({ action: 'fix', outcome: 'done' });
    expect(calls).toEqual(['fix:7']);
  });

  it('resets and reassigns an agent whose branch is checked out elsewhere', async () => {
    const ce = build();
    await ce.tick(
      snap({ agents: [{ id: 'worker-2', issue: 9, state: 'error', cause: 'branch_checked_out', lastActivityAt: NOW }] }),
    );
    expect(calls).toEqual(['reset:worker-2', 'reassign:worker-2:9']);
  });

  it('reassigns an agent that went silent on a rate limit', async () => {
    const ce = build();
    await ce.tick(
      snap({
        agents: [
          { id: 'worker-3', issue: 10, state: 'working', cause: 'rate_limited', lastActivityAt: NOW - 20 * MIN },
        ],
      }),
    );
    expect(calls).toEqual(['reassign:worker-3:10']);
  });

  it('leaves an agent alone before it has been silent for N minutes', async () => {
    const ce = build();
    const out = await ce.tick(
      snap({ agents: [{ id: 'worker-3', issue: 10, state: 'working', lastActivityAt: NOW - 5 * MIN }] }),
    );
    expect(out).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('sends real QA findings back to the author with instructions', async () => {
    const ce = build();
    await ce.tick(
      snap({
        prs: [
          { number: 11, branch: 'swarm/issue-11-a', qa: 'failed', findings: ['shell injection in run()', 'symlink escape'] },
        ],
      }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^sendBack:11:.*shell injection in run\(\).*symlink escape/s);
  });

  it('fixes small QA findings itself on a swarm branch', async () => {
    const ce = build();
    await ce.tick(
      snap({
        prs: [
          { number: 12, branch: 'swarm/issue-12-a', qa: 'failed', small: true, fixFiles: ['src/a.ts'], findings: ['missing effort'] },
        ],
      }),
    );
    expect(calls).toEqual(['fix:12']);
  });

  it('restarts an agent silent past N minutes even with no known cause', async () => {
    const ce = build();
    const agents = [{ id: 'w5', issue: 3, state: 'working' as const, lastActivityAt: NOW - 14 * MIN }];
    expect(await ce.tick(snap({ agents }))).toEqual([]);
    clock += 2 * MIN;
    const [record] = await ce.tick(snap({ agents }));
    expect(record).toMatchObject({ action: 'reset_reassign', outcome: 'done' });
    expect(calls).toEqual(['reset:w5', 'reassign:w5:3']);
  });

  it('puts the critical path first when nothing has merged for M minutes', async () => {
    const ce = build();
    const [record] = await ce.tick(
      snap({
        prs: [{ number: 1, branch: 'swarm/x' }],
        lastMergeAt: NOW - DEFAULT_CHIEF_ENGINEER_CONFIG.no_merge_minutes * MIN,
        criticalPath: [20, 21],
      }),
    );
    expect(calls).toEqual(['prioritise:20,21']);
    expect(record.reason).toBeTruthy();
  });

  it('escalates an unknown agent error to the owner', async () => {
    const ce = build();
    await ce.tick(snap({ agents: [{ id: 'worker-4', state: 'error', lastActivityAt: NOW }] }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^needsYou:/);
  });
});

describe('approval policy', () => {
  const askForAll: ApprovalsConfig = { allow: [], ask: [{ kind: 'pr', match: '*' }], deny: [] };
  const denyAll: ApprovalsConfig = { allow: [], ask: [], deny: [{ kind: 'pr', match: '*' }] };
  const qa = snap({ prs: [{ number: 5, branch: 'swarm/a', qa: 'interrupted' }] });

  it('never takes an ask-level action without an approval, and never retries a refused one', async () => {
    const ce = build({ approvals: askForAll });
    const first = ce.tick(qa);
    await waitFor(() => approvals.list({ status: 'pending' }).length === 1);
    expect(calls).toEqual([]);
    approvals.decide(approvals.list({ status: 'pending' })[0].id, 'deny', 'cli', 'not now');
    const [record] = await first;
    expect(record.outcome).toBe('denied');
    expect(calls).toEqual([]);

    // The item clears and returns: the refused action is skipped, nobody is asked again.
    await ce.tick(snap());
    const [again] = await ce.tick(qa);
    expect(again.outcome).toBe('skipped');
    expect(approvals.list()).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it('never attempts a denied action and never asks about it', async () => {
    const ce = build({ approvals: denyAll });
    const [record] = await ce.tick(qa);
    expect(record.outcome).toBe('denied');
    expect(calls).toEqual([]);
    expect(approvals.list()).toEqual([]);
    await ce.tick(snap());
    const [again] = await ce.tick(qa);
    expect(again.outcome).toBe('skipped');
  });

  it('does not repeat an action on an item that is still blocked', async () => {
    const ce = build();
    await ce.tick(qa);
    clock += MIN;
    expect(await ce.tick(qa)).toEqual([]);
    expect(calls).toEqual(['requeueQa:5']);
  });
});

describe('approval gate on fixes and branches', () => {
  const fixPr = (over: object) =>
    snap({
      prs: [
        { number: 12, branch: 'swarm/issue-12-a', qa: 'failed', small: true, findings: ['x'], fixFiles: ['src/a.ts'], ...over },
      ],
    });

  it('consults the gate for every step of a fix, with files judged against the repo root', async () => {
    const ce = build();
    const seen: string[] = [];
    const real = approvals.request.bind(approvals);
    vi.spyOn(approvals, 'request').mockImplementation(async (action, ctx) => {
      seen.push(JSON.stringify(action));
      expect(ctx.requestedBy).toBe('chief-engineer');
      return real(action, ctx);
    });
    await ce.tick(fixPr({}));
    expect(calls).toEqual(['fix:12']);
    expect(seen).toEqual([
      JSON.stringify({ kind: 'file.edit', path: 'src/a.ts', worktree: root }),
      JSON.stringify({ kind: 'git', op: 'commit', ref: 'swarm/issue-12-a' }),
      JSON.stringify({ kind: 'git', op: 'push', ref: 'swarm/issue-12-a' }),
    ]);
  });

  it.each([
    ['a non-swarm branch', { branch: 'main-copy' }],
    ['a file outside the worktree', { fixFiles: ['../elsewhere/x.ts'] }],
    ['an absolute path', { fixFiles: ['/etc/passwd'] }],
    ['a Windows drive path', { fixFiles: ['C:\\Windows\\x.ts'] }],
    ['too many files', { fixFiles: ['a.ts', 'b.ts', 'c.ts', 'd.ts'] }],
    ['no listed files', { fixFiles: [] }],
  ])('sends small findings back instead of fixing on %s, without asking', async (_name, over) => {
    const ce = build();
    const [record] = await ce.tick(fixPr(over));
    expect(record.action).toBe('send_back');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^sendBack:12:/);
    expect(approvals.list()).toEqual([]);
  });

  it('raises needs-you for a stale lockfile on a non-swarm branch instead of fixing it', async () => {
    const ce = build();
    const [record] = await ce.tick(
      snap({ prs: [{ number: 7, branch: 'feature/x', ci: 'failure', ciCause: 'stale_lockfile' }] }),
    );
    expect(record.action).toBe('escalate');
    expect(calls[0]).toMatch(/^needsYou:/);
  });

  it('refuses a model-chosen fix out of scope and keeps the rule default', async () => {
    const provider = new FakeProvider([
      createFakeResponse({ text: '[{"index":0,"action":"fix","reason":"easy"}]' }),
    ]);
    const ce = build({ provider });
    await ce.tick(fixPr({ branch: 'main', small: false }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^sendBack:12:/);
    expect(approvals.list()).toEqual([]);
  });

  it('asks before updating a branch that is not a swarm/ branch', async () => {
    const ce = build();
    const pending = ce.tick(
      snap({ prs: [{ number: 6, branch: 'feature/hand-made', ci: 'failure', ciCause: 'drift' }] }),
    );
    await waitFor(() => approvals.list({ status: 'pending' }).length === 1);
    expect(calls).toEqual([]);
    approvals.decide(approvals.list({ status: 'pending' })[0].id, 'deny', 'cli');
    expect((await pending)[0].outcome).toBe('denied');
    expect(calls).toEqual([]);
  });
});

describe('ask and deny for every gated action', () => {
  const cases: Array<[string, Snapshot, ApprovalsConfig['allow'][number]['kind']]> = [
    ['requeue_qa', snap({ prs: [{ number: 5, branch: 'swarm/a', qa: 'interrupted' }] }), 'pr'],
    ['update_branch', snap({ prs: [{ number: 6, branch: 'swarm/b', ci: 'failure', ciCause: 'drift' }] }), 'git'],
    [
      'fix',
      snap({ prs: [{ number: 12, branch: 'swarm/c', qa: 'failed', small: true, findings: ['x'], fixFiles: ['src/a.ts'] }] }),
      'file.edit',
    ],
    [
      'reset_reassign',
      snap({ agents: [{ id: 'w1', issue: 9, state: 'error', cause: 'branch_checked_out', lastActivityAt: NOW }] }),
      'agent',
    ],
    [
      'reassign',
      snap({ agents: [{ id: 'w2', issue: 10, state: 'error', cause: 'rate_limited', lastActivityAt: NOW }] }),
      'agent',
    ],
  ];

  it.each(cases)('%s: asks first, does nothing on a refusal and never asks again', async (action, world, kind) => {
    const ce = build({ approvals: { allow: [], ask: [{ kind, match: '**' }], deny: [] } });
    const pending = ce.tick(world);
    await waitFor(() => approvals.list({ status: 'pending' }).length === 1);
    expect(calls).toEqual([]);
    approvals.decide(approvals.list({ status: 'pending' })[0].id, 'deny', 'cli', 'no');
    const [record] = await pending;
    expect(record).toMatchObject({ action, outcome: 'denied' });
    expect(calls).toEqual([]);

    await ce.tick(snap());
    const [again] = await ce.tick(world);
    expect(again.outcome).toBe('skipped');
    expect(approvals.list()).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it.each(cases)('%s: runs once the owner approves', async (action, world, kind) => {
    const ce = build({ approvals: { allow: [{ kind: 'git', match: '**' }], ask: [{ kind, match: '**' }], deny: [] } });
    const pending = ce.tick(world);
    for (;;) {
      await waitFor(() => approvals.list({ status: 'pending' }).length > 0 || calls.length > 0);
      const [ask] = approvals.list({ status: 'pending' });
      if (!ask) break;
      expect(calls).toEqual([]);
      approvals.decide(ask.id, 'approve', 'cli');
      await new Promise((r) => setTimeout(r, 10));
    }
    expect((await pending)[0]).toMatchObject({ action, outcome: 'done' });
    expect(calls.length).toBeGreaterThan(0);
  });

  it.each(cases)('%s: a deny rule is never attempted and never asked about', async (action, world, kind) => {
    const ce = build({ approvals: { allow: [{ kind: 'git', match: '**' }], ask: [], deny: [{ kind, match: '**' }] } });
    const [record] = await ce.tick(world);
    expect(record).toMatchObject({ action, outcome: 'denied' });
    expect(calls).toEqual([]);
    expect(approvals.list()).toEqual([]);
  });
});

describe('model judgement and usage cap', () => {
  const qa = snap({ prs: [{ number: 5, branch: 'swarm/a', qa: 'interrupted' }] });

  it('lets the model pick another valid action, and records tokens against the cap', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '[{"index":0,"action":"send_back","reason":"QA keeps dying here","instructions":"Split the test"}]',
        usage: { input: 300, output: 100 },
      }),
    ]);
    const ce = build({ provider });
    await ce.tick(qa);
    expect(provider.requests[0]).toMatchObject({ model: 'opus', effort: 'medium' });
    expect(calls).toEqual(['sendBack:5:Split the test']);
  });

  it('ignores an action that is not valid for the item and falls back to the rule', async () => {
    const provider = new FakeProvider([createFakeResponse({ text: '[{"index":0,"action":"prioritise"}]' })]);
    const ce = build({ provider });
    await ce.tick(qa);
    expect(calls).toEqual(['requeueQa:5']);
  });

  it('does not wake the model once the daily cap is spent, and tells the owner once', async () => {
    const provider = new FakeProvider([
      createFakeResponse({ text: '[]', usage: { input: 900, output: 200 } }),
    ]);
    const ce = build({ provider, cap: 1000 });
    await ce.tick(qa);
    expect(provider.requests).toHaveLength(1);

    clock += 31 * MIN;
    const other = snap({ prs: [{ number: 8, branch: 'swarm/b', qa: 'interrupted' }] });
    expect(await ce.tick(other)).toEqual([]);
    clock += 31 * MIN;
    expect(await ce.tick(other)).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('needsYou:'))).toHaveLength(1);
  });

  it('enforces chief_engineer.daily_token_cap from genesis.config.yaml, with no ledger budget set', async () => {
    const config = chiefEngineerConfig(loadConfig(join(process.cwd(), 'genesis.config.yaml')));
    expect(config.daily_token_cap).toBe(400_000);
    const provider = new FakeProvider([
      createFakeResponse({ text: '[]', usage: { input: 300_000, output: 100_000 } }),
    ]);
    const ce = build({ provider, config });
    await ce.tick(qa);
    expect(provider.requests).toHaveLength(1);

    clock += 31 * MIN;
    expect(await ce.tick(snap({ prs: [{ number: 8, branch: 'swarm/b', qa: 'interrupted' }] }))).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    expect(calls.at(-1)).toMatch(/^needsYou:.*daily usage cap/);
  });
});

describe('reporting', () => {
  it('summarises merged, blocked and decisions', async () => {
    const ce = build();
    ce.recordMerged(4);
    await ce.tick(snap({ prs: [{ number: 5, branch: 'swarm/a', qa: 'interrupted' }] }));
    const summary = ce.dailySummary();
    expect(summary).toContain('Merged: #4');
    expect(summary).toContain('requeue_qa [done]');
  });
});

describe('operational problems', () => {
  const failing = (name: string): KnownFix => ({
    name,
    run: async () => {
      throw new Error(`${name} did not work`);
    },
  });

  it('gives the owner exactly one Needs-you item listing what was tried when no fix works', async () => {
    const ce = build();
    const fixes = [failing('stop the holder'), failing('requeue it')];
    expect(await ce.fixOrAsk('locked:465', 'the folder of #465 is locked', 465, fixes)).toBe(false);
    expect(await ce.fixOrAsk('locked:465', 'the folder of #465 is locked', 465, fixes)).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^needsYou:/);
    expect(calls[0]).toContain('stop the holder (failed: stop the holder did not work)');
    expect(calls[0]).toContain('requeue it (failed: requeue it did not work)');
  });

  it('says nothing to the owner when a known fix works, and stops at the first that does', async () => {
    const ce = build();
    const ran: string[] = [];
    const ok = (name: string): KnownFix => ({ name, run: async () => ran.push(name) > 0 });
    expect(await ce.fixOrAsk('k', 'stuck', 7, [failing('a'), ok('b'), ok('c')])).toBe(true);
    expect(ran).toEqual(['b']);
    expect(calls).toEqual([]);
  });

  // An agent error the playbook cannot name takes the escalate path, here with the real known fixes.
  const stuck = snap({ agents: [{ id: 'worker-465', issue: 465, state: 'error', lastActivityAt: NOW }] });

  it('requeues a stuck ticket when no process holds its folder, without asking the owner', async () => {
    const steps: string[] = [];
    const ce = build({
      knownFixes: (issue) =>
        knownFixes(issue, {
          stopHolders: async (n) => (steps.push(`stop:${n}`), 0),
          requeue: async (n) => void steps.push(`requeue:${n}`),
        }),
    });
    await ce.tick(stuck);
    expect(steps).toEqual(['stop:465', 'requeue:465']);
    expect(calls).toEqual([]);
  });

  it('requeues once after stopping a holder', async () => {
    const steps: string[] = [];
    const ce = build({
      knownFixes: (issue) =>
        knownFixes(issue, {
          stopHolders: async (n) => (steps.push(`stop:${n}`), 1),
          requeue: async (n) => void steps.push(`requeue:${n}`),
        }),
    });
    await ce.tick(stuck);
    expect(steps).toEqual(['stop:465', 'requeue:465']);
    expect(calls).toEqual([]);
  });

  it('gives the owner one Needs-you item when nothing was stopped and the requeue is refused', async () => {
    const ce = build({
      knownFixes: (issue) =>
        knownFixes(issue, {
          stopHolders: async () => 0,
          requeue: async (n) => {
            throw new Error(`issue #${n} is being worked by the run loop`);
          },
        }),
    });
    await ce.tick(stuck);
    clock += 60 * MIN;
    await ce.tick(stuck);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^needsYou:/);
    expect(calls[0]).toContain('stop the process holding the folder of #465 and requeue it (changed nothing)');
    expect(calls[0]).toContain('clear the stage labels of #465 and requeue it (failed: issue #465 is being worked by the run loop)');
  });
});

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('condition not met');
}
