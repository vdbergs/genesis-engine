/**
 * Tests for the issue runner.
 *
 * End-to-end happy path (approve first round, merged), two rejections then
 * approve, full climb to needs_you, risk-flagged starting at rung 3 (Sonnet),
 * Bronze never reaching Opus, checks failing, guard stop mid-run. All fakes:
 * no real GitHub, models or network. The worker's test step runs a real
 * allow-listed command (`node` with no script) in a real temp directory.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { FakeGitHub, type FakeGitHubSeed } from '../github/fake.js';
import type { CheckState, GitHubIssue, PullRequestChecksStatus } from '../github/types.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import type { ModelRequest, ModelResponse } from '../providers/types.js';
import { branchForIssue, type CreatedWorktree } from '../git/worktrees.js';
import type { Event } from '../events/types.js';
import type { GenesisConfig } from '../config/types.js';
import { changedFiles, runIssue, runUiCheck, waitForChecks, type IssueWorkspace, type RunIssueParams } from './issueRunner.js';

/** Test config matching the role-assignment defaults. */
function createTestConfig(): GenesisConfig {
  return {
    limits: { claude_max_effort: 'medium' },
    compression: {
      proxy: 'http://127.0.0.1:8787',
      route: 'all',
      output_shaper: false,
      on_proxy_down: 'restart_then_pause',
    },
    local: { ollama: 'http://127.0.0.1:11434' },
    models: {
      opus: { provider: 'claude', id: 'claude-opus-5-5' },
      sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' },
      haiku: { provider: 'claude', id: 'claude-haiku-4-5-20251001' },
      muse: { provider: 'opencode', id: 'opencode/muse-spark-1-3' },
      gemma: { provider: 'ollama', id: 'gemma4:12b' },
      qwen: { provider: 'ollama', id: 'qwen3.5:9b' },
      laya: { provider: 'local-systemone', id: 'laya' },
    },
    roles: {
      visual_app: { model: 'opus', effort: 'medium' },
      ceo_plan: { model: 'opus', effort: 'medium' },
      ceo_chat: { model: 'opus', effort: 'low' },
      dispatcher: { model: 'laya' },
      manager: { model: 'muse', effort: 'medium' },
      worker: { model: 'muse', effort: 'medium' },
      chores: { model: 'qwen' },
      small_edits: { model: 'gemma' },
      reviewer: { model: 'sonnet', effort: 'medium' },
      critic: { model: 'sonnet', effort: 'medium' },
      qa_report: { model: 'haiku' },
      summariser: { model: 'qwen' },
      chief_engineer: { model: 'opus', effort: 'medium' },
    },
    escalation: [
      { model: 'muse', effort: 'medium', max_rounds: 3 },
      { model: 'sonnet', effort: 'medium', max_rounds: 2 },
      { model: 'opus', effort: 'medium', max_rounds: 2 },
      'needs_you',
    ],
    tiers: {
      bronze: {
        critic: { model: 'sonnet', effort: 'low' },
        max_rung: 'sonnet',
      },
      silver: {
        critic: { model: 'sonnet', effort: 'medium' },
      },
      gold: {
        critic: { model: 'opus', effort: 'medium' },
        start_rung: 'opus',
      },
    },
    usage: {
      weekly_limit_default: 0.5,
      weekly_alerts: [0.3, 0.4, 0.45],
      raise_options: [0.6, 0.7, 0.8, 0.9, 0.99],
      alert_before_limit: 0.05,
      on_limit: 'graceful_stop',
      five_hour_pause: 0.8,
      non_claude_workers_on_stop: 'continue',
    },
    context: {
      compact_at: 0.7,
      clear_on_issue_done: true,
    },
    tools: {
      command_timeout_ms: 30000,
      allowed_commands: ['test', 'lint', 'typecheck', 'build', 'node'],
      max_output_bytes: 100000,
    },
    dispatcher: {
      classifier: 'rules',
      rules: {
        risk_keywords: ['auth', 'payment', 'migration'],
        risk_labels: ['risk:auth', 'risk:payment'],
        small_keywords: ['typo', 'comment', 'docs'],
      },
    },
  };
}

const FAKE_DIFF = [
  'diff --git a/src/fix.ts b/src/fix.ts',
  '--- a/src/fix.ts',
  '+++ b/src/fix.ts',
  '@@ -1 +1 @@',
  '-export const fixed = false;',
  '+export const fixed = true;',
  '',
].join('\n');

/**
 * In-memory workspace: real temp directories (so the worker's test command
 * runs somewhere real), scripted commits and a fixed branch diff.
 */
class FakeWorkspace implements IssueWorkspace {
  readonly root = mkdtempSync(path.join(tmpdir(), 'genesis-runner-'));
  readonly commits: string[] = [];
  pushes = 0;
  removed = false;
  diffText = FAKE_DIFF;

  async create(issueNumber: number): Promise<CreatedWorktree> {
    const dir = path.join(this.root, `issue-${issueNumber}`);
    mkdirSync(dir);
    return { issueNumber, branch: branchForIssue(issueNumber), path: dir };
  }

  async commitAll(_issueNumber: number, message: string): Promise<{ committed: boolean; commit: string | null }> {
    this.commits.push(message);
    return { committed: true, commit: `sha${this.commits.length}` };
  }

  async push(): Promise<void> {
    this.pushes++;
  }

  async diff(): Promise<string> {
    return this.diffText;
  }

  async remove(issueNumber: number): Promise<void> {
    rmSync(path.join(this.root, `issue-${issueNumber}`), { recursive: true, force: true });
    this.removed = true;
  }
}

/** FakeGitHub whose checks follow a script of states, then `fallback`. */
class ScriptedChecksGitHub extends FakeGitHub {
  readonly checkStates: CheckState[] = [];
  fallback: CheckState = 'success';
  checkCalls = 0;
  /** Polls that report the PR as conflicting with main. */
  conflictedPolls = 0;

  constructor(seed: FakeGitHubSeed) {
    super(seed);
  }

  override async getPullRequestChecks(prNumber: number): Promise<PullRequestChecksStatus> {
    await super.getPullRequestChecks(prNumber);
    this.checkCalls++;
    const state = this.checkStates.shift() ?? this.fallback;
    return {
      state,
      total: 1,
      succeeded: state === 'success' ? 1 : 0,
      failed: state === 'failure' ? 1 : 0,
      pending: state === 'pending' ? 1 : 0,
      ...(this.conflictedPolls > 0 && this.conflictedPolls-- > 0 ? { conflicted: true } : {}),
    };
  }
}

const workerDone = (text = 'Changes made. DONE'): ModelResponse =>
  createFakeResponse({ text, toolCalls: [], stopReason: 'stop' });

const verdict = (v: 'approve' | 'reject', notes: string[] = []): ModelResponse =>
  createFakeResponse({ text: JSON.stringify({ verdict: v, notes }) });

/** Worker requests are the ones sent with tool definitions. */
const workerRequests = (provider: FakeProvider): ModelRequest[] =>
  provider.requests.filter((request) => request.tools !== undefined);

const systemPrompt = (request: ModelRequest | undefined): string =>
  request?.messages?.find((message) => message.role === 'system')?.content ?? '';

interface Fixture {
  github: ScriptedChecksGitHub;
  provider: FakeProvider;
  workspace: FakeWorkspace;
  issue: GitHubIssue;
  run: (overrides?: Partial<RunIssueParams>) => ReturnType<typeof runIssue>;
}

const fixtures: Fixture[] = [];

function setupFixture(issue: { title: string; body: string; labels?: string[] } = {
  title: 'Fix issue',
  body: 'Please fix this bug',
}): Fixture {
  const github = new ScriptedChecksGitHub({ issues: [issue] });
  const provider = new FakeProvider();
  const workspace = new FakeWorkspace();
  const config = createTestConfig();
  const fixture: Fixture = {
    github,
    provider,
    workspace,
    issue: github.getIssue(1),
    run: (overrides) =>
      runIssue({
        issue: fixture.issue,
        config,
        github,
        provider,
        worktreeManager: workspace,
        testCommand: 'node',
        checkPollMs: 1,
        checkTimeoutMs: 1000,
        ...overrides,
      }),
  };
  fixtures.push(fixture);
  return fixture;
}

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture.workspace.root, { recursive: true, force: true });
  }
});

/** Script `rounds` worker rounds that the reviewer rejects. */
function enqueueReviewerRejections(provider: FakeProvider, rounds: number, note: string): void {
  for (let i = 0; i < rounds; i++) {
    provider.enqueueMany([workerDone(), verdict('reject', [note])]);
  }
}

describe('runIssue', () => {
  it('happy path: approve first round, merged, issue closed', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    expect(result.prNumber).toBe(2); // PR numbers share the issue sequence
    const pr = fixture.github.getPullRequest(2);
    expect(pr.merged).toBe(true);
    expect(pr.head).toBe('genesis/issue-1');
    const issue = fixture.github.getIssue(1);
    expect(issue.state).toBe('closed');
    expect(issue.labels).toEqual(['genesis:merged']);
    expect(fixture.provider.pending).toBe(0);
    expect(fixture.workspace.commits).toHaveLength(1);
    expect(fixture.workspace.pushes).toBe(1);
    expect(fixture.workspace.removed).toBe(true);
  });

  it('still reports merged when GitHub already closed the issue (Fixes #n), and labels it merged', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    fixture.github.closeIssue = async () => {
      throw new Error('PATCH /issues/1 failed with status 422: Validation Failed');
    };

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    expect(fixture.github.getIssue(1).labels).toEqual(['genesis:merged']);
  });

  it('reviewer and critic see the real branch diff', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    await fixture.run();

    const [, reviewer, critic] = fixture.provider.requests;
    expect(reviewer?.messages?.at(-1)?.content).toContain('+export const fixed = true;');
    expect(critic?.messages?.at(-1)?.content).toContain('+export const fixed = true;');
  });

  it('two rejections then approve, feeding notes to the worker', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      workerDone(),
      verdict('reject', ['incomplete: handle the empty case']),
      workerDone(),
      verdict('approve'),
      verdict('reject', ['tests still fail']),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    expect(fixture.provider.pending).toBe(0);
    const workers = workerRequests(fixture.provider);
    expect(workers).toHaveLength(3);
    expect(systemPrompt(workers[0])).not.toContain('rejection notes');
    expect(systemPrompt(workers[1])).toContain('Reviewer: incomplete: handle the empty case');
    expect(systemPrompt(workers[2])).toContain('Critic: tests still fail');
    // Two rejections stay within Muse's three rounds.
    expect(workers.map((request) => request.model)).toEqual(['muse', 'muse', 'muse']);
    // The same PR carries every round.
    expect(result.prNumber).toBe(2);
    expect(fixture.workspace.pushes).toBe(3);
  });

  it('full climb to needs_you: label, comment, notify, no merge', async () => {
    const fixture = setupFixture();
    enqueueReviewerRejections(fixture.provider, 7, 'still wrong');
    const notify = vi.fn(async () => {});

    const result = await fixture.run({ notify });

    expect(result.outcome).toBe('needs_you');
    expect(fixture.provider.pending).toBe(0);
    expect(workerRequests(fixture.provider).map((request) => request.model)).toEqual([
      'muse', 'muse', 'muse', 'sonnet', 'sonnet', 'opus', 'opus',
    ]);
    const issue = fixture.github.getIssue(1);
    expect(issue.labels).toEqual(['needs-you']);
    expect(issue.state).toBe('open');
    expect(fixture.github.getComments(1).join('\n')).toContain('Escalation Summary');
    expect(notify).toHaveBeenCalledOnce();
    expect(fixture.github.getPullRequest(2).merged).toBe(false);
    expect(fixture.workspace.removed).toBe(true);
  });

  it('full climb: summary has every round\'s notes, verdicts hit the event log, rejections comment on the PR', async () => {
    const fixture = setupFixture();
    for (let i = 1; i <= 7; i++) {
      fixture.provider.enqueueMany([workerDone(), verdict('reject', [`reason for round ${i}`])]);
    }
    const events: Event[] = [];
    const eventLog = { record: (event: Event) => void events.push(event) };

    const result = await fixture.run({ notify: vi.fn(async () => {}), eventLog, factory: 'f1' });

    expect(result.outcome).toBe('needs_you');
    const summary = fixture.github.getComments(1).join('\n');
    for (let i = 1; i <= 7; i++) {
      expect(summary).toContain(`Reviewer: reason for round ${i}`);
    }

    const verdicts = events.filter((event) => event.kind === 'review_verdict');
    expect(verdicts).toHaveLength(7);
    expect(verdicts[0]).toMatchObject({
      factory: 'f1',
      issue: 1,
      role: 'reviewer',
      model: 'sonnet',
      verdict: 'reject',
      notes: ['reason for round 1'],
    });

    const prComments = fixture.github.getComments(2);
    expect(prComments).toHaveLength(7);
    expect(prComments[2]).toContain('reason for round 3');
  });

  it('records approvals from reviewer and critic without commenting on the PR', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const events: Event[] = [];

    await fixture.run({ eventLog: { record: (event) => void events.push(event) } });

    const verdicts = events.flatMap((event) => (event.kind === 'review_verdict' ? [[event.role, event.verdict]] : []));
    expect(verdicts).toEqual([
      ['reviewer', 'approve'],
      ['critic', 'approve'],
    ]);
    expect(events.flatMap((e) => (e.kind === 'run_progress' ? [e.stage] : []))).toEqual([
      'worker_round',
      'pr_opened',
      'merged',
    ]);
    expect(fixture.github.getComments(2)).toEqual([]);
  });

  it('starts from the triage result instead of the rules, and logs the decision', async () => {
    const fixture = setupFixture({
      title: 'Fix auth bug',
      body: 'There is an auth vulnerability that needs fixing',
    });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const events: Event[] = [];
    const triage = vi.fn(async () => ({
      size: 'small' as const,
      risky: false,
      decidedBy: 'laya' as const,
      rules: { size: 'normal' as const, risky: true },
      laya: { status: 'answered' as const, difficulty: { score: 0.1, probability: 0.9 }, risk: { probability: 0.1 } },
    }));

    await fixture.run({ triage, eventLog: { record: (event) => events.push(event) }, factory: 'test/repo' });

    expect(triage).toHaveBeenCalledWith(fixture.issue);
    expect(workerRequests(fixture.provider)[0]?.model).toBe('gemma');
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'dispatch_decision',
        factory: 'test/repo',
        issue: 1,
        size: 'small',
        risky: false,
        decidedBy: 'laya',
        rules: { size: 'normal', risky: true },
        laya: expect.objectContaining({ status: 'answered' }),
      }),
    );
  });

  it('risk-flagged issue starts at rung 3 (Sonnet)', async () => {
    const fixture = setupFixture({
      title: 'Fix auth bug',
      body: 'There is an auth vulnerability that needs fixing',
    });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    expect(workerRequests(fixture.provider)[0]?.model).toBe('sonnet');
  });

  it('with plan review on, the approved plan becomes the worker brief and the review is logged', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      createFakeResponse({ text: 'PLAN: change src/a.ts; test it in src/a.test.ts' }),
      verdict('approve'),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);
    const recorded: unknown[] = [];

    const result = await fixture.run({ planReview: { maxRounds: 2 }, eventLog: { record: (e) => recorded.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(systemPrompt(workerRequests(fixture.provider)[0])).toContain('Approved plan');
    expect(systemPrompt(workerRequests(fixture.provider)[0])).toContain('PLAN: change src/a.ts');
    expect(recorded).toContainEqual(expect.objectContaining({ kind: 'review_verdict', role: 'plan_reviewer', pass: true }));
  });

  it('moves the ticket through the board stages: planning, plan review, working, review, critic, merging, merged', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      createFakeResponse({ text: 'PLAN: change src/a.ts' }),
      verdict('approve'),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);
    const added = vi.spyOn(fixture.github, 'addLabels');

    expect((await fixture.run({ planReview: { maxRounds: 2 } })).outcome).toBe('merged');

    expect(added.mock.calls.map(([, labels]) => labels[0])).toEqual([
      'genesis:planning',
      'genesis:plan-review',
      'genesis:working',
      'genesis:review',
      'genesis:critic',
      'genesis:approved',
      'genesis:merged',
    ]);
  });

  it('a critic rejection sends the ticket back to working for the next round', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      workerDone(),
      verdict('approve'),
      verdict('reject', ['Add a test']),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);
    const added = vi.spyOn(fixture.github, 'addLabels');

    expect((await fixture.run()).outcome).toBe('merged');

    const stages = added.mock.calls.map(([, labels]) => labels[0]);
    expect(stages.slice(0, 4)).toEqual(['genesis:working', 'genesis:review', 'genesis:critic', 'genesis:working']);
  });

  it('starts at the rung the owner chose for a retry, and clears that label', async () => {
    const fixture = setupFixture({ title: 'Fix issue', body: 'Please fix this bug', labels: ['genesis:rung-2'] });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    expect(workerRequests(fixture.provider)[0]?.model).toBe('opus'); // rung 2 in genesis.config.yaml
    expect(fixture.github.getIssue(1).labels).not.toContain('genesis:rung-2');
  });

  it('Bronze tier never reaches Opus', async () => {
    const fixture = setupFixture();
    enqueueReviewerRejections(fixture.provider, 5, 'reviewer failed');

    const result = await fixture.run({ tier: 'bronze' });

    expect(result.outcome).toBe('needs_you');
    expect(fixture.provider.pending).toBe(0);
    expect(workerRequests(fixture.provider).map((request) => request.model)).toEqual([
      'muse', 'muse', 'muse', 'sonnet', 'sonnet',
    ]);
    expect(fixture.provider.requests.some((request) => request.model === 'opus')).toBe(false);
    expect(fixture.github.getIssue(1).labels).toContain('needs-you');
  });

  it('carries earlier notes into later rounds and shows reviewers the notes they gave', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      workerDone(),
      verdict('reject', ['Add a test for empty input']),
      workerDone(),
      verdict('approve'),
      verdict('reject', ['Handle the timeout case']),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    const third = systemPrompt(workerRequests(fixture.provider)[2]);
    expect(third).toContain('Critic: Handle the timeout case');
    expect(third).toContain('Earlier round: Reviewer: Add a test for empty input');
    // The second review saw the first review's notes, to check them off.
    const reviews = fixture.provider.requests.filter((r) => r.tools === undefined);
    const secondReview = reviews[1]?.messages?.find((m) => m.role === 'user')?.content ?? '';
    expect(secondReview).toContain('Notes from the previous rejected round');
    expect(secondReview).toContain('Add a test for empty input');
  });

  it('checks failing causes a retry with the failure fed back', async () => {
    const fixture = setupFixture();
    fixture.github.checkStates.push('pending', 'pending', 'failure');
    fixture.provider.enqueueMany([
      workerDone(),
      verdict('approve'),
      verdict('approve'),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    expect(result.prNumber).toBe(2);
    // Pending was polled through: 3 polls in round one, 1 in round two.
    expect(fixture.github.checkCalls).toBe(4);
    const workers = workerRequests(fixture.provider);
    expect(workers).toHaveLength(2);
    expect(systemPrompt(workers[1])).toContain('CI checks failed');
  });

  it('checks that never resolve are not merged', async () => {
    const fixture = setupFixture();
    fixture.github.fallback = 'pending';
    // Bronze: 5 rounds (Muse x3, Sonnet x2), each approved but stuck on checks.
    for (let i = 0; i < 5; i++) {
      fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    }

    const result = await fixture.run({ tier: 'bronze', checkTimeoutMs: 5 });

    expect(result.outcome).toBe('needs_you');
    expect(fixture.github.getPullRequest(2).merged).toBe(false);
    expect(systemPrompt(workerRequests(fixture.provider)[1])).toContain('did not finish in time');
  });

  it('a conflicting PR goes straight back to the worker to merge main, not after the CI timeout', async () => {
    const fixture = setupFixture();
    fixture.github.checkStates.push('pending');
    fixture.github.conflictedPolls = 1;
    fixture.provider.enqueueMany([
      workerDone(),
      verdict('approve'),
      verdict('approve'),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);

    const result = await fixture.run({ checkTimeoutMs: 60_000 });

    expect(result.outcome).toBe('merged');
    expect(fixture.github.checkCalls).toBe(2);
    expect(systemPrompt(workerRequests(fixture.provider)[1])).toContain('git merge origin/main');
  });

  it('a retried issue reuses its open PR instead of opening a second one', async () => {
    const fixture = setupFixture();
    const existing = await fixture.github.openPullRequest({ title: 'Earlier run', head: 'genesis/issue-1', base: 'main' });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    expect(result.prNumber).toBe(existing.number);
    expect(fixture.github.getPullRequest(existing.number).merged).toBe(true);
  });

  it('guard stop mid-run', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueue(workerDone());
    // Calls: before start, before round 1, after the worker -> stop there.
    let calls = 0;
    const guard = vi.fn(async () => ++calls >= 3);

    const result = await fixture.run({ guard });

    expect(result.outcome).toBe('stopped');
    expect(guard).toHaveBeenCalledTimes(3);
    expect(workerRequests(fixture.provider)).toHaveLength(1);
    expect(fixture.workspace.pushes).toBe(0);
    expect(fixture.workspace.removed).toBe(true);
  });

  it('already blocked with needs-you label', async () => {
    const fixture = setupFixture({ title: 'Fix issue', body: 'Please fix', labels: ['needs-you'] });

    const result = await fixture.run();

    expect(result.outcome).toBe('needs_you');
    expect(fixture.provider.requests).toHaveLength(0);
  });

  it('sets PR title to include issue title and round number', async () => {
    const fixture = setupFixture({ title: 'X', body: 'Please fix this' });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    const pr = fixture.github.getPullRequest(result.prNumber!);
    expect(pr.title).toBe('X (#1, round 1)');
  });

  it('truncates long issue titles to fit PR title within max length', async () => {
    const longTitle = 'a'.repeat(300);
    const fixture = setupFixture({ title: longTitle, body: 'Please fix this' });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    const pr = fixture.github.getPullRequest(result.prNumber!);
    expect(pr.title.length).toBeLessThanOrEqual(256);
    expect(pr.title).toMatch(/\(#1, round 1\)$/);
  });

  it('uses fallback format when issue title is empty', async () => {
    const fixture = setupFixture({ title: '', body: 'Please fix this' });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    const pr = fixture.github.getPullRequest(result.prNumber!);
    expect(pr.title).toBe('Genesis: work on #1 (round 1)');
  });
});

describe('browser tests for UI changes', () => {
  const diff = (file: string) => `diff --git a/${file} b/${file}
--- a/${file}
+++ b/${file}
@@ -1 +1 @@
-a
+b
`;
  const tools = { command_timeout_ms: 1000, allowed_commands: ['test'], max_output_bytes: 1000, ui_verify_command: 'test:e2e:verify', ui_paths: ['client/'] };

  it('lists the files a diff touches', () => {
    expect(changedFiles(diff('client/src/a.ts') + diff('src/b.ts'))).toEqual(['client/src/a.ts', 'src/b.ts']);
  });

  it('runs only when the change touches a UI path', () => {
    expect(runUiCheck(tools, diff('src/runner/x.ts'), '.')).toBeNull();
    expect(runUiCheck({ ...tools, ui_verify_command: undefined }, diff('client/src/a.ts'), '.')).toBeNull();
  });

  it('reports a failing browser run as not ok, with its output', () => {
    // A folder with no package.json: the npm script fails.
    const empty = mkdtempSync(path.join(tmpdir(), 'ui-check-'));
    try {
      const result = runUiCheck(tools, diff('client/src/a.ts'), empty);
      expect(result?.ok).toBe(false);
      expect(result?.output.length).toBeGreaterThan(0);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('waitForChecks', () => {
  it('keeps polling while pending and returns success', async () => {
    const github = new ScriptedChecksGitHub({ pulls: [{ title: 'PR', head: 'h', base: 'main' }] });
    github.checkStates.push('pending', 'pending', 'pending');

    await expect(waitForChecks(github, 1, { pollMs: 1, timeoutMs: 1000 })).resolves.toBe('success');
    expect(github.checkCalls).toBe(4);
  });

  it('returns timeout, not success, when checks never resolve', async () => {
    const github = new ScriptedChecksGitHub({ pulls: [{ title: 'PR', head: 'h', base: 'main' }] });
    github.fallback = 'pending';

    await expect(waitForChecks(github, 1, { pollMs: 1, timeoutMs: 10 })).resolves.toBe('timeout');
  });

  it('returns conflict straight away when the PR conflicts with its base', async () => {
    const github = new ScriptedChecksGitHub({ pulls: [{ title: 'PR', head: 'h', base: 'main' }] });
    github.fallback = 'pending';
    github.conflictedPolls = 1;

    await expect(waitForChecks(github, 1, { pollMs: 1, timeoutMs: 60_000 })).resolves.toBe('conflict');
    expect(github.checkCalls).toBe(1);
  });

  it('stops polling when a stop is requested', async () => {
    const github = new ScriptedChecksGitHub({ pulls: [{ title: 'PR', head: 'h', base: 'main' }] });
    github.fallback = 'pending';

    await expect(
      waitForChecks(github, 1, { pollMs: 1, timeoutMs: 1000, shouldStop: async () => true }),
    ).resolves.toBe('stopped');
  });
});
