/**
 * Wiring scenarios: snapshot source, real actions and schedule, run against
 * FakeGitHub, the real approvals policy and a fake notifier.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { createChiefEngineerActions } from './actions.js';
import { createChiefEngineerSchedule } from './schedule.js';
import { buildSnapshot, classifyCiFailure, QA_LABELS, QA_REQUESTED_LABEL } from './snapshot.js';

let dir: string;
let github: FakeGitHub;
let notifier: FakeNotifier;
let approvals: Approvals;
let logs: string[];

function setup(policy: ApprovalsConfig = DEFAULT_APPROVALS) {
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
    }),
    ledger: new TokenLedger(),
  });
  return createChiefEngineerSchedule({
    engineer,
    snapshot: () => buildSnapshot({ github, inFlight: () => [] }),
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

async function openPr(labels: string[] = []): Promise<number> {
  const pr = await github.openPullRequest({ title: 'Work', head: 'swarm/issue-9-a', base: 'main' });
  await github.addLabels(pr.number, labels);
  return pr.number;
}

const redCi = { state: 'failure' as const, total: 1, succeeded: 0, failed: 1, pending: 0 };

describe('classifyCiFailure', () => {
  it.each([
    ['npm ci can only install when package.json and package-lock.json are in sync', 'stale_lockfile'],
    ['ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile', 'stale_lockfile'],
    ['error: your branch is behind main (out of date)', 'drift'],
    ['CONFLICT: merge conflict in src/a.ts', 'drift'],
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

  it('re-reviews a needs-human QA item: verdict labels cleared, review requested', async () => {
    const pr = await openPr([QA_LABELS.needs_human]);
    const schedule = setup();

    await schedule.wake();

    expect(github.getPullRequest(pr).labels).toEqual([QA_REQUESTED_LABEL]);
  });

  it('sends a real CI failure back to the author with a comment', async () => {
    const pr = await openPr();
    github.setPullRequestChecks(pr, redCi);
    github.setFailedCheckLog(pr, 'AssertionError: expected 1 to be 2');
    const schedule = setup();

    await schedule.wake();

    expect(github.getComments(pr)[0]).toContain('sending this back to the author');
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

    expect(github.getPullRequest(pr).labels).toEqual([QA_REQUESTED_LABEL]);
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
    });

    await actions.needsYou('look at this', pr);

    expect(github.getPullRequest(pr).labels).toContain('needs-you');
    expect(notifier.messages).toEqual([
      { type: 'needs_you', factory: 'o/r', issue: pr, summary: 'look at this' },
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
    });

    await actions.resetAgent('issue-1');

    expect(issueGithub.getIssue(1).labels).toEqual(['keep']);
  });

  it('stop() ends the schedule', async () => {
    const schedule = setup();
    schedule.start();
    await schedule.stop();
    expect(logs).toEqual([]);
  });
});
