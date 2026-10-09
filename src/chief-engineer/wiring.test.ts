/**
 * Wiring scenarios: snapshot source, real actions and schedule, run against
 * FakeGitHub, the real approvals policy and a fake notifier.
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
import { FakeGitHub } from '../github/fake.js';
import { FakeNotifier } from '../notify/fake.js';
import { FakeProvider } from '../providers/fake.js';
import { ChiefEngineer } from './index.js';
import { createChiefEngineerActions, filesChangedByFix } from './actions.js';
import { createChiefEngineerSchedule } from './schedule.js';
import { buildSnapshot, classifyCiFailure, QA_LABELS } from './snapshot.js';

let dir: string;
let github: FakeGitHub;
let notifier: FakeNotifier;
let approvals: Approvals;
let logs: string[];

function setup(policy: ApprovalsConfig = DEFAULT_APPROVALS, local = false) {
  approvals = new Approvals({
    policy: new ApprovalPolicy(policy, ['test']),
    store: new ApprovalStore({ stateDir: dir }),
    events: new FakeEventLog(),
    pollMs: 5,
  });
  const engineer = new ChiefEngineer({
    factory: 'o/r',
    repoRoot: resolve('/work/factory'),
    gate: approvals,
    actions: createChiefEngineerActions({
      github,
      notifier,
      factoryId: 'o/r',
      workspace: {
        create: async () => {
          throw new Error('not used');
        },
        commitAll: async () => ({ committed: false, commit: null }),
        push: async () => undefined,
        diff: async () => '',
        remove: async () => undefined,
      },
      worker: async () => ({ outcome: 'done', turns: 1, usage: { input: 0, output: 0 } }),
      provider: new FakeProvider(),
      role: { model: 'opus', effort: 'medium' },
      isActive: () => false,
      reserved: new Set(),
      local,
    }),
    ledger: new TokenLedger(),
  });
  return createChiefEngineerSchedule({
    engineer,
    snapshot: () => buildSnapshot({ github, inFlight: () => [], local }),
    log: (line) => logs.push(line),
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chief-wiring-'));
  github = new FakeGitHub();
  notifier = new FakeNotifier();
  logs = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The issue the PR from {@link openPr} works on. */
let prIssue: number;

/** Open an issue and its Genesis PR (`genesis/issue-N`); labels go on the PR. */
async function openPr(labels: string[] = [], issueLabels: string[] = []): Promise<number> {
  prIssue = (await github.createIssue({ title: 'Issue', body: '', labels: issueLabels })).number;
  const pr = await github.openPullRequest({ title: 'Work', head: `genesis/issue-${prIssue}`, base: 'main' });
  await github.addLabels(pr.number, labels);
  return pr.number;
}

async function issueLabels(): Promise<string[]> {
  return (await github.listOpenIssues()).find((issue) => issue.number === prIssue)?.labels ?? [];
}

const redCi = { state: 'failure' as const, total: 1, succeeded: 0, failed: 1, pending: 0 };

describe('classifyCiFailure', () => {
  it.each([
    ['npm ci can only install when package.json and package-lock.json are in sync', 'stale_lockfile'],
    ['ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile', 'stale_lockfile'],
    ['error: your branch is behind main (out of date)', 'drift'],
    ['CONFLICT: merge conflict in src/a.ts', 'other'],
    ['✓ detects drift in the config (12ms)', 'other'],
    ['AssertionError: expected 1 to be 2', 'other'],
    ['', 'other'],
  ])('%s -> %s', (log, cause) => {
    expect(classifyCiFailure(log)).toBe(cause);
  });
});

describe('Chief Engineer wiring', () => {
  it('updates the branch of a PR with red CI from drift, and logs the decision with its reason', async () => {
    const pr = await openPr();
    github.setPullRequestChecks(pr, redCi);
    github.setFailedCheckLog(pr, 'your branch is behind main');
    const schedule = setup();

    const records = await schedule.wake();

    expect(github.getUpdatedBranches()).toEqual([pr]);
    expect(records).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('ci_red -> update_branch [done]');
    expect(logs[0]).toContain(records[0].reason);
  });

  it('re-reviews a needs-human QA item: verdict labels cleared, issue handed back to the run loop', async () => {
    const pr = await openPr([QA_LABELS.needs_human]);
    const schedule = setup();

    await schedule.wake();

    expect(github.getPullRequest(pr).labels).toEqual([]);
    expect(await issueLabels()).toEqual([]);
  });

  it('re-reviews a PR whose review was interrupted (issue still in genesis:review, no run working it)', async () => {
    const pr = await openPr([], ['genesis:approved']);
    const schedule = setup();

    const [record] = await schedule.wake();

    expect(record).toMatchObject({ action: 'requeue_qa', outcome: 'done' });
    expect(github.getPullRequest(pr).labels).toEqual([]);
    expect(await issueLabels()).toEqual([]);
  });

  it('treats a PR whose issue is in the QA stage as in review, not stuck', async () => {
    const pr = await openPr([], ['genesis:qa']);
    const schedule = setup();

    const [record] = await schedule.wake();

    expect(record).toMatchObject({ action: 'requeue_qa', outcome: 'done' });
    expect(github.getPullRequest(pr).labels).toEqual([]);
    expect(await issueLabels()).toEqual([]);
  });

  it('leaves PRs alone while the run loop is working their issue', async () => {
    const pr = await openPr();
    github.setPullRequestChecks(pr, redCi);
    github.setFailedCheckLog(pr, 'your branch is behind main');

    const snapshot = await buildSnapshot({ github, inFlight: () => [{ issue: prIssue, startedAt: 0 }] });

    expect(snapshot.prs).toEqual([]);
    expect(snapshot.agents).toEqual([{ id: `issue-${prIssue}`, issue: prIssue, state: 'working', lastActivityAt: 0 }]);
  });

  it('reads agent activity and the critical path into the snapshot', async () => {
    const blocker = (await github.createIssue({ title: 'Base', body: '' })).number;
    await github.createIssue({ title: 'Next', body: `Depends on #${blocker}` });

    const snapshot = await buildSnapshot({
      github,
      inFlight: () => [{ issue: blocker, startedAt: 1_000 }],
      activity: new Map([[blocker, 5_000]]),
    });

    expect(snapshot.agents[0].lastActivityAt).toBe(5_000);
    expect(snapshot.criticalPath).toEqual([blocker]);
  });

  it('treats a conflicting PR as red CI to send back, not drift to update', async () => {
    const pr = await openPr([], []);
    github.setPullRequestChecks(pr, { state: 'pending', total: 0, succeeded: 0, failed: 0, pending: 0, conflicted: true });

    const snapshot = await buildSnapshot({ github, inFlight: () => [] });

    expect(snapshot.prs).toMatchObject([{ number: pr, ci: 'failure', ciCause: 'other' }]);
  });

  it('treats a conflicting local PR as branch drift, not red CI', async () => {
    const pr = await openPr([], []);
    github.setPullRequestChecks(pr, { state: 'pending', total: 0, succeeded: 0, failed: 0, pending: 0, conflicted: true });

    const snapshot = await buildSnapshot({ github, inFlight: () => [], local: true });

    expect(snapshot.prs).toMatchObject([{ number: pr, ci: 'failure', ciCause: 'drift' }]);
  });

  it('tells the worker of a conflicting local PR to merge the local main, never updating the branch', async () => {
    const pr = await openPr();
    github.setPullRequestChecks(pr, { state: 'pending', total: 0, succeeded: 0, failed: 0, pending: 0, conflicted: true });
    const schedule = setup(DEFAULT_APPROVALS, true);

    await schedule.wake();

    expect(logs[0]).toContain('update_branch [done]');
    expect(await issueLabels()).toEqual([]);
    const comments = github.getComments(pr);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain(`PR #${pr} has merge conflicts with main`);
    expect(comments[0]).toContain('git merge main');
    expect(comments[0]).not.toContain('git fetch origin');
    expect(github.getUpdatedBranches()).toEqual([]);
  });

  it('leaves a PR alone when its issue is with the owner', async () => {
    await openPr([QA_LABELS.failed], ['needs-you']);
    const schedule = setup();

    expect(await schedule.wake()).toEqual([]);
  });

  it('does not raise needs-you again for the same PR when its red CI comes back after a retry', async () => {
    const pr = await openPr();
    github.setPullRequestChecks(pr, redCi);
    github.setFailedCheckLog(pr, 'AssertionError: expected 1 to be 2');
    const schedule = setup();

    await schedule.wake();
    // The run loop retries the issue: the PR leaves the snapshot, then fails again.
    github.setPullRequestChecks(pr, { state: 'pending', total: 1, succeeded: 0, failed: 0, pending: 1 });
    await schedule.wake();
    github.setPullRequestChecks(pr, redCi);
    await schedule.wake();

    expect(github.getComments(pr).filter((c) => c.includes('owner should look'))).toHaveLength(1);
  });

  it('raises needs-you for a real CI failure with a comment', async () => {
    const pr = await openPr();
    github.setPullRequestChecks(pr, redCi);
    github.setFailedCheckLog(pr, 'AssertionError: expected 1 to be 2');
    const schedule = setup();

    await schedule.wake();

    expect(github.getComments(pr)[0]).toContain('owner should look');
    expect(github.getUpdatedBranches()).toEqual([]);
  });

  it('leaves a PR already labelled needs-you alone', async () => {
    await openPr([QA_LABELS.failed, 'needs-you']);
    const schedule = setup();

    expect(await schedule.wake()).toEqual([]);
  });

  it('waits for approval on an ask-level action, then performs it', async () => {
    const pr = await openPr([QA_LABELS.interrupted]);
    const schedule = setup({ allow: [], ask: [{ kind: 'pr', match: 'requeue-qa' }], deny: [] });

    const waking = schedule.wake();
    await new Promise((r) => setTimeout(r, 30));
    expect(github.getPullRequest(pr).labels).toEqual([QA_LABELS.interrupted]);

    const [ask] = approvals.list({ status: 'pending' });
    expect(ask.requestedBy).toBe('chief-engineer');
    approvals.decide(ask.id, 'approve', 'cli');
    await waking;

    expect(github.getPullRequest(pr).labels).toEqual([]);
    expect(await issueLabels()).toEqual([]);
  });

  it('stop() does not hang on a pending approval', async () => {
    const pr = await openPr([QA_LABELS.interrupted]);
    const schedule = setup({ allow: [], ask: [{ kind: 'pr', match: 'requeue-qa' }], deny: [] });

    const waking = schedule.wake();
    await new Promise((r) => setTimeout(r, 30));
    expect(approvals.list({ status: 'pending' })).toHaveLength(1);

    await schedule.stop();
    expect(await waking).toMatchObject([{ outcome: 'skipped' }]);
    expect(github.getPullRequest(pr).labels).toEqual([QA_LABELS.interrupted]);
    expect(approvals.list({ status: 'pending' })).toHaveLength(1);
  });

  it('never retries a denied action', async () => {
    const pr = await openPr([QA_LABELS.interrupted]);
    const schedule = setup({ allow: [], ask: [], deny: [{ kind: 'pr', match: 'requeue-qa' }] });

    const [first] = await schedule.wake();
    expect(first).toMatchObject({ action: 'requeue_qa', outcome: 'denied' });

    // The item clears and comes back: the refused action is skipped, not attempted.
    await github.removeLabel(pr, QA_LABELS.interrupted);
    await schedule.wake();
    await github.addLabels(pr, [QA_LABELS.interrupted]);
    const [again] = await schedule.wake();

    expect(again).toMatchObject({ outcome: 'skipped' });
    expect(github.getPullRequest(pr).labels).toEqual([QA_LABELS.interrupted]);
  });

  it('escalates with the needs-you label and a notification', async () => {
    const pr = await openPr();
    await github.addLabels(pr, [QA_LABELS.interrupted]);
    const actions = createChiefEngineerActions({
      github,
      notifier,
      factoryId: 'o/r',
      workspace: {} as never,
      worker: {} as never,
      provider: new FakeProvider(),
      role: { model: 'opus' },
      isActive: () => false,
      reserved: new Set(),
    });

    await actions.needsYou('look at this', pr, 'chief-engineer');

    expect(github.getPullRequest(pr).labels).toContain('needs-you');
    expect(notifier.messages).toEqual([
      { type: 'needs_you', factory: 'o/r', summary: `#${pr}: look at this`, reason: 'chief-engineer' },
    ]);
  });

  it('requeues an issue by clearing its genesis labels', async () => {
    const issueGithub = new FakeGitHub({ issues: [{ title: 'i', labels: ['genesis:working', 'keep'] }] });
    const actions = createChiefEngineerActions({
      github: issueGithub,
      notifier,
      factoryId: 'o/r',
      workspace: {} as never,
      worker: {} as never,
      provider: new FakeProvider(),
      role: { model: 'opus' },
      isActive: () => false,
      reserved: new Set(),
    });

    await actions.resetAgent('issue-1');

    expect(issueGithub.getIssue(1).labels).toEqual(['keep']);
  });

  it('requeues an issue in the QA stage by clearing genesis:qa', async () => {
    const issueGithub = new FakeGitHub({ issues: [{ title: 'i', labels: ['genesis:qa', 'keep'] }] });

    await requeueActions(issueGithub).resetAgent('issue-1');

    expect(issueGithub.getIssue(1).labels).toEqual(['keep']);
  });

  function requeueActions(issueGithub: FakeGitHub, guards: { active?: boolean; reserved?: number[] } = {}) {
    return createChiefEngineerActions({
      github: issueGithub,
      notifier,
      factoryId: 'o/r',
      workspace: {} as never,
      worker: {} as never,
      provider: new FakeProvider(),
      role: { model: 'opus' },
      isActive: () => guards.active ?? false,
      reserved: new Set(guards.reserved),
    });
  }

  it('does not requeue an issue the run loop or a fix is working', async () => {
    const issueGithub = new FakeGitHub({ issues: [{ title: 'i', labels: ['genesis:working'] }] });
    await expect(requeueActions(issueGithub, { active: true }).resetAgent('issue-1')).rejects.toThrow(/run loop/);
    await expect(requeueActions(issueGithub, { reserved: [1] }).reassign('issue-1', 1, 'x')).rejects.toThrow(/being fixed/);
    expect(issueGithub.getIssue(1).labels).toEqual(['genesis:working']);
    expect(issueGithub.getComments(1)).toEqual([]);
  });

  it('does not requeue an issue with an open PR', async () => {
    const issueGithub = new FakeGitHub({
      issues: [{ title: 'i', labels: ['genesis:review'] }],
      pulls: [{ title: 'p', head: 'genesis/issue-1', base: 'main' }],
    });
    await expect(requeueActions(issueGithub).reassign('issue-1', 1, 'x')).rejects.toThrow(/open PR #2/);
    expect(issueGithub.getIssue(1).labels).toEqual(['genesis:review']);
  });

  it('reassign comments before it clears the labels', async () => {
    const issueGithub = new FakeGitHub({ issues: [{ title: 'i', labels: ['genesis:working'] }] });
    const comment = vi.spyOn(issueGithub, 'comment').mockRejectedValueOnce(new Error('comment failed'));
    await expect(requeueActions(issueGithub).reassign('issue-1', undefined, 'x')).rejects.toThrow(/comment failed/);
    expect(issueGithub.getIssue(1).labels).toEqual(['genesis:working']);
    comment.mockRestore();
    await requeueActions(issueGithub).reassign('issue-1', undefined, 'rate limited');
    expect(issueGithub.getIssue(1).labels).toEqual([]);
    expect(issueGithub.getComments(1)).toEqual(['**Chief Engineer:** requeued for another run: rate limited']);
  });

  it('stop() ends the schedule', async () => {
    const schedule = setup();
    schedule.start();
    await schedule.stop();
    expect(logs).toEqual([]);
  });
});

describe('fix guard and schedule', () => {
  const chunk = (file: string, body: string) => `diff --git a/${file} b/${file}\n${body}\n`;

  it('counts only the files the fix changed, not the whole PR', () => {
    const before = chunk('a.ts', '+1') + chunk('b.ts', '+2') + chunk('c.ts', '+3');
    const after = chunk('a.ts', '+1') + chunk('b.ts', '+2 fixed') + chunk('c.ts', '+3') + chunk('d.ts', '+4');
    expect(filesChangedByFix(before, after)).toBe(2);
  });

  it('counts a file the fix reverted to the base', () => {
    const before = chunk('a.ts', '+1') + chunk('b.ts', '+2');
    expect(filesChangedByFix(before, chunk('a.ts', '+1'))).toBe(1);
  });

  function fixActions(changes: { committed: boolean }, reserved = new Set<number>()) {
    const steps: string[] = [];
    const actions = createChiefEngineerActions({
      github,
      notifier,
      factoryId: 'f',
      workspace: {
        create: async (issue) => {
          steps.push(`create:${reserved.has(issue)}`);
          return { issueNumber: issue, branch: `genesis/issue-${issue}`, path: '/wt' };
        },
        commitAll: async () => ({ ...changes, commit: changes.committed ? 'abc' : null }),
        push: async () => void steps.push('push'),
        diff: async () => '',
        remove: async () => void steps.push('remove'),
      },
      worker: async () => ({ outcome: 'done', turns: 1, usage: { input: 0, output: 0 } }),
      provider: new FakeProvider(),
      role: { model: 'opus' },
      isActive: () => false,
      reserved,
    });
    const pr = { number: 5, branch: 'genesis/issue-9', issue: 9 } as never;
    return { actions, pr, steps };
  }

  it('reports a fix that changed nothing instead of pushing', async () => {
    const { actions, pr, steps } = fixActions({ committed: false });
    await expect(actions.fix(pr, 'x')).rejects.toThrow(/changed nothing/);
    expect(steps).not.toContain('push');
    expect(steps).toContain('remove');
  });

  it('reserves the issue against the run loop while fixing, then releases it', async () => {
    const reserved = new Set<number>();
    const { actions, pr, steps } = fixActions({ committed: true }, reserved);
    await actions.fix(pr, 'x');
    expect(steps).toEqual(['create:true', 'push', 'remove']);
    expect(reserved.size).toBe(0);
  });

  it('logs a worktree it could not remove instead of swallowing it', async () => {
    const lines: string[] = [];
    const actions = createChiefEngineerActions({
      github,
      notifier,
      factoryId: 'f',
      workspace: {
        create: async (issue) => ({ issueNumber: issue, branch: `genesis/issue-${issue}`, path: '/wt' }),
        commitAll: async () => ({ committed: true, commit: 'abc' }),
        push: async () => undefined,
        diff: async () => '',
        remove: async () => {
          throw new Error('locked');
        },
      },
      worker: async () => ({ outcome: 'done', turns: 1, usage: { input: 0, output: 0 } }),
      provider: new FakeProvider(),
      role: { model: 'opus' },
      isActive: () => false,
      reserved: new Set(),
      log: (line) => void lines.push(line),
    });
    await actions.fix({ number: 5, branch: 'genesis/issue-9', issue: 9 } as never, 'x');
    expect(lines).toEqual([expect.stringMatching(/could not remove the worktree for issue #9.*locked/)]);
  });

  it('refuses a fix for an issue already being worked by the run loop', async () => {
    const actions = createChiefEngineerActions({
      github,
      notifier,
      factoryId: 'f',
      workspace: {} as never,
      worker: {} as never,
      provider: new FakeProvider(),
      role: { model: 'opus' },
      isActive: (issue) => issue === 9,
      reserved: new Set(),
    });
    await expect(actions.fix({ number: 5, branch: 'genesis/issue-9', issue: 9 } as never, 'x')).rejects.toThrow(/run loop/);
  });

  it('refuses a fix for an issue already reserved', async () => {
    const { actions, pr, steps } = fixActions({ committed: true }, new Set([9]));
    await expect(actions.fix(pr, 'x')).rejects.toThrow(/already being fixed/);
    expect(steps).toEqual([]);
  });

  it('refuses to fix a PR whose branch is not the issue branch', async () => {
    const actions = createChiefEngineerActions({
      github,
      notifier,
      factoryId: 'f',
      workspace: {} as never,
      worker: (async () => ({ outcome: 'done' })) as never,
      provider: new FakeProvider(),
      role: { model: 'opus' },
      isActive: () => false,
      reserved: new Set(),
    });
    const pr = { number: 5, branch: 'other-branch', issue: 9, ci: 'red', qa: undefined } as never;
    await expect(actions.fix(pr, 'x')).rejects.toThrow(/other-branch/);
  });

  it('skips a poll while a wake-up is still running', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const release: Array<() => void> = [];
      const schedule = createChiefEngineerSchedule({
        engineer: { tick: async () => [] } as never,
        snapshot: () =>
          new Promise((resolveSnapshot) => {
            calls++;
            release.push(() => resolveSnapshot({} as never));
          }),
        pollMs: 10,
        log: () => undefined,
      });
      schedule.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(calls).toBe(1);
      release[0]!();
      const stopped = schedule.stop();
      await vi.advanceTimersByTimeAsync(0);
      await stopped;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('drift revert requeue', () => {
  const driftLog = 'your branch is behind main';

  function realActions(overrides: { resetBranchToBase?: (issue: number) => Promise<void> } = {}) {
    const counts = new Map<number, number>();
    const reset: number[] = [];
    const actions = createChiefEngineerActions({
      github,
      notifier,
      factoryId: 'o/r',
      workspace: {
        create: async () => {
          throw new Error('not used');
        },
        commitAll: async () => ({ committed: false, commit: null }),
        push: async () => undefined,
        diff: async () => '',
        remove: async () => undefined,
        resetBranchToBase: overrides.resetBranchToBase ?? (async (issue) => void reset.push(issue)),
      },
      worker: async () => ({ outcome: 'done', turns: 1, usage: { input: 0, output: 0 } }),
      provider: new FakeProvider(),
      role: { model: 'opus', effort: 'medium' },
      isActive: () => false,
      reserved: new Set(),
      local: true,
      driftRequeues: { recordDriftRequeue: (issue) => void counts.set(issue, (counts.get(issue) ?? 0) + 1) },
    });
    return { actions, counts, reset };
  }

  it('closes the open PR, resets the branch to main, clears the labels and counts the requeue', async () => {
    const pr = await openPr();
    await github.addLabels(prIssue, ['genesis:working']);
    const { actions, counts, reset } = realActions();

    await actions.requeueFresh({ number: pr, branch: `genesis/issue-${prIssue}`, issue: prIssue, ci: 'failure', ciCause: 'drift' });

    expect(await github.listOpenPullRequests()).toEqual([]);
    expect(reset).toEqual([prIssue]);
    expect(await issueLabels()).toEqual([]);
    expect(counts.get(prIssue)).toBe(1);
    expect(notifier.messages).toEqual([]);
  });

  it('does not count the requeue when the branch reset fails', async () => {
    const pr = await openPr();
    const { actions, counts } = realActions({
      resetBranchToBase: async () => {
        throw new Error('git failed');
      },
    });

    await expect(
      actions.requeueFresh({ number: pr, branch: `genesis/issue-${prIssue}`, issue: prIssue, ci: 'failure', ciCause: 'drift' }),
    ).rejects.toThrow('git failed');
    expect(counts.size).toBe(0);
  });

  it('carries the saved count into the snapshot', async () => {
    const pr = await openPr();
    github.setPullRequestChecks(pr, redCi);
    github.setFailedCheckLog(pr, driftLog);

    const snapshot = await buildSnapshot({
      github,
      inFlight: () => [],
      driftRequeues: { driftRequeueCount: (issue) => (issue === prIssue ? 1 : 0) },
    });

    expect(snapshot.prs).toMatchObject([{ number: pr, ciCause: 'drift', driftRequeues: 1 }]);
  });
});
