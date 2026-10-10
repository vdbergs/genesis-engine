/**
 * Tests for the issue runner.
 *
 * End-to-end happy path (approve first round, merged), two rejections then
 * approve, full climb to needs_you, risk-flagged starting on the first rung,
 * Bronze never reaching Opus, checks failing, guard stop mid-run. All fakes:
 * no real GitHub, models or network. The worker's test step runs a real
 * allow-listed command (`node` with no script) in a real temp directory.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { testConfig } from '../config/test-config.js';
import { ShadowStore } from '../dispatcher/shadow.js';
import { createTriage } from '../dispatcher/triage.js';
import { FakeGitHub,type FakeGitHubSeed } from '../github/fake.js';
import type { CheckState, GitHubIssue, PullRequestChecksStatus } from '../github/types.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import type { ModelRequest, ModelResponse } from '../providers/types.js';
import { branchForIssue, type BaseMergeResult, type BaseRebaseResult, type CreatedWorktree } from '../git/worktrees.js';
import { collectFactoryStats } from '../ceo/factory-stats.js';
import { critique, reviewDiff } from '../roles/review.js';
import type { RunWorkerParams, WorkerResult } from '../roles/worker.js';
import { ROUND_FAILURE_REASONS, type Event } from '../events/types.js';
import type { GenesisConfig } from '../config/types.js';
import { DatabaseSync } from 'node:sqlite';
import { StaffLog } from '../staff/index.js';
import { checkSlots } from '../tools/check-slots.js';
import type { QaResult } from '../roles/agentQa.js';
import { changedFiles, isUiChange, runIssue, runUiCheck, toRoundFailureReason, waitForChecks, type IssueWorkspace, type RunIssueParams } from './issueRunner.js';
import { layaChatReply } from '../providers/laya-chat-stub.js';
import { LocalBoard, boardColumn } from '../board/index.js';
import { ReviewStore } from '../review/index.js';
import { SplitStore } from './splits.js';

// The real reviewer and critic (through the fake provider), wrapped so tests can see
// what each was given and script a verdict the provider cannot (followups).
vi.mock('../roles/review.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../roles/review.js')>();
  return { ...actual, reviewDiff: vi.fn(actual.reviewDiff), critique: vi.fn(actual.critique) };
});

beforeEach(() => {
  vi.mocked(reviewDiff).mockClear();
  vi.mocked(critique).mockClear();
});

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
  /** Scripted results of merging the base in; clean once the script runs out. */
  readonly mergeResults: BaseMergeResult[] = [];
  mergeCalls = 0;
  /** Runs on each merge of the base (e.g. to make the verify fail afterwards). */
  onMerge?: (dir: string) => void;

  /** Options each create() got, and the branches ensureBranch() was asked for. */
  readonly createOptions: Array<{ resume?: boolean; startFrom?: string } | undefined> = [];
  readonly ensured: string[] = [];

  async ensureBranch(name: string): Promise<void> {
    this.ensured.push(name);
  }

  async create(issueNumber: number, options?: { resume?: boolean; startFrom?: string }): Promise<CreatedWorktree> {
    this.createOptions.push(options);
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

  async mergeBase(issueNumber: number): Promise<BaseMergeResult> {
    this.mergeCalls++;
    this.onMerge?.(path.join(this.root, `issue-${issueNumber}`));
    return this.mergeResults.shift() ?? { status: 'clean', conflicted: [], regenerated: [], detail: 'merged main cleanly' };
  }

  /** Scripted results of rebasing onto main before the check; unchanged once the script runs out. */
  readonly rebaseResults: BaseRebaseResult[] = [];

  async rebaseOnBase(): Promise<BaseRebaseResult> {
    return this.rebaseResults.shift() ?? {
      status: 'unchanged', conflicted: [], branchBefore: 'b1', branchAfter: 'b1', baseBefore: 'm2', mainCommit: 'm2', detail: 'already on main',
    };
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
  vi.unstubAllGlobals();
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

  it('in live triage mode, starts from Laya\'s size and risk and never calls the cloud', async () => {
    const dbPath = path.join(mkdtempSync(path.join(tmpdir(), 'laya-live-run-')), 'laya-shadow.db');
    const store = new ShadowStore(dbPath);
    for (let i = 1; i <= 5; i++) {
      store.save({
        ticketId: i, layaSize: 'small', layaRisky: false, layaLatencyMs: 1,
        cloudSize: 'small', cloudRisky: false, cloudLatencyMs: 1, cloudStatus: 'answered', agreed: true,
      });
    }
    store.close();
    const layaConfig = testConfig();
    layaConfig.local.laya = {
      ...layaConfig.local.laya!,
      triage_mode: 'live',
      live_min_samples: 5,
      thresholds: { small_below: 0.3, large_at_or_above: 0.7, risk_at_or_above: 0.5 },
    };
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        if (String(url).endsWith('/api/tags')) return new Response(JSON.stringify({ models: [] }), { status: 200 });
        urls.push(String(url));
        return layaChatReply(init, { score: 0.9, scoreProbability: 0.9, noulProbability: 0.8 });
      }),
    );
    const fixture = setupFixture({ title: 'Tidy a comment', body: 'Fix a typo in a comment' });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const events: Event[] = [];

    await fixture.run({
      triage: createTriage(layaConfig, { shadowDbPath: dbPath }),
      eventLog: { record: (event) => events.push(event) },
      factory: 'test/repo',
    });

    expect(events).toContainEqual(
      expect.objectContaining({ kind: 'dispatch_decision', issue: 1, size: 'large', risky: true, decidedBy: 'laya' }),
    );
    expect(workerRequests(fixture.provider)[0]?.model).not.toBe('gemma');
    expect(urls.every((url) => url.endsWith('/api/chat'))).toBe(true);
    const check = new ShadowStore(dbPath);
    expect(check.liveDecisions()).toEqual([
      expect.objectContaining({ ticketId: 1, decidedBy: 'laya', fallback: false, size: 'large', risky: true }),
    ]);
    check.close();
  });

  describe('Laya routing and pass/fail', () => {
    const laya = (rest: Partial<RunIssueParams>): Partial<RunIssueParams> => rest;
    const routed = (fallback: boolean) =>
      vi.fn(async (_issue: GitHubIssue, tier: string, log: (r: { role: 'routing'; fallback: boolean; detail: string }) => Promise<void> | void) => {
        await log({ role: 'routing', fallback, detail: 'x' });
        return fallback
          ? { tier: tier as 'silver', decidedBy: 'claude' as const, fallback }
          : { role: 'reviewer' as const, tier: 'gold' as const, decidedBy: 'laya' as const, fallback };
      });
    const checked = (v: 'pass' | 'fail', fallback = false) =>
      vi.fn(async (_input: unknown, log: (r: { role: 'pass_fail'; fallback: boolean; detail: string }) => Promise<void> | void) => {
        await log({ role: 'pass_fail', fallback, detail: v });
        return { verdict: v, reason: 'tests green: 0.10; in scope: 0.90', decidedBy: 'laya' as const, fallback };
      });

    it('switches off: no Laya labels, comments or events, and the tier is unchanged', async () => {
      const fixture = setupFixture();
      fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
      const events: Event[] = [];
      await fixture.run(laya({ eventLog: { record: (e) => events.push(e) } }));
      expect(events.filter((e) => e.kind === 'laya_decision')).toEqual([]);
      expect(fixture.github.getComments(1).join('\n')).not.toContain('Laya');

      const baseline = setupFixture();
      baseline.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
      await baseline.run({ tier: 'silver' });
      expect(workerRequests(fixture.provider)[0]?.model).toBe(workerRequests(baseline.provider)[0]?.model);
      expect(fixture.github.getIssue(1).labels).toEqual(['genesis:merged']);
    });

    it('a valid routing reply sets the role and tier labels and the starting tier', async () => {
      const fixture = setupFixture();
      fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
      const gold = setupFixture();
      gold.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
      await gold.run({ tier: 'gold' });

      const routing = routed(false);
      const events: Event[] = [];
      await fixture.run({ routing, eventLog: { record: (e) => events.push(e) } });

      expect(workerRequests(fixture.provider)[0]?.model).toBe(workerRequests(gold.provider)[0]?.model);
      expect(fixture.github.getIssue(1).labels).toEqual(expect.arrayContaining(['genesis:role-reviewer', 'genesis:tier-gold']));
      expect(fixture.github.getComments(1).join('\n')).toContain('Laya routing: x (fallback: no)');
      expect(events).toContainEqual(expect.objectContaining({ kind: 'laya_decision', role: 'routing', fallback: false }));
    });

    it('a routing fallback keeps today\'s tier, writes no role, and logs the flag', async () => {
      const fixture = setupFixture();
      fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
      const events: Event[] = [];
      await fixture.run({ routing: routed(true), eventLog: { record: (e) => events.push(e) } });
      expect(fixture.github.getIssue(1).labels.some((l) => l.startsWith('genesis:role-'))).toBe(false);
      expect(fixture.github.getComments(1).join('\n')).toContain('(fallback: yes)');
      expect(events).toContainEqual(expect.objectContaining({ kind: 'laya_decision', fallback: true }));
    });

    it('a pass is recorded on the ticket and the reviewer still runs', async () => {
      const fixture = setupFixture();
      fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
      const passFail = checked('pass');
      const result = await fixture.run({ passFail });
      expect(result.outcome).toBe('merged');
      expect(passFail).toHaveBeenCalledTimes(1);
      expect(fixture.github.getIssue(1).labels).toContain('genesis:laya-pass');
      expect(fixture.github.getComments(1).join('\n')).toContain('Laya pass_fail: pass');
    });

    it('a fail is recorded, skips the reviewer that round and sends the reason to the next', async () => {
      const fixture = setupFixture();
      fixture.provider.enqueueMany([workerDone(), workerDone(), verdict('approve'), verdict('approve')]);
      const passFail = checked('fail');
      passFail.mockImplementationOnce(async (_input, log) => {
        await log({ role: 'pass_fail', fallback: false, detail: 'fail' });
        return { verdict: 'fail' as const, reason: 'tests green: 0.10; in scope: 0.90', decidedBy: 'laya' as const, fallback: false };
      });
      passFail.mockImplementation(async () => ({ verdict: 'pass' as const, reason: 'ok', decidedBy: 'laya' as const, fallback: false }));

      const result = await fixture.run({ passFail });

      expect(result.outcome).toBe('merged');
      expect(workerRequests(fixture.provider)).toHaveLength(2);
      expect(fixture.provider.pending).toBe(0);
      expect(fixture.github.getComments(1).join('\n')).toContain('Laya pass_fail: fail');
    });
  });

  it('risk-flagged issue starts on the first rung like everyone else (muse here)', async () => {
    const fixture = setupFixture({
      title: 'Fix auth bug',
      body: 'There is an auth vulnerability that needs fixing',
    });
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run();

    expect(result.outcome).toBe('merged');
    expect(workerRequests(fixture.provider)[0]?.model).toBe('muse');
  });

  it('with plan review on, the approved plan becomes the worker brief and the review is logged', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      createFakeResponse({ text: '1. Files: `src/a.ts`\n5. Acceptance:\n- ok\nPLAN: change src/a.ts; test it in src/a.test.ts' }),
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

  describe('visual set', () => {
    // Fixture ticket (#1) is a part of parent #2; #3 is its other part.
    async function setupSet(visual: boolean, otherPartMerged: boolean) {
      const fixture = setupFixture();
      await fixture.github.createIssue({ title: 'Parent', body: '', labels: ['genesis:parked', 'needs-you'] });
      await fixture.github.createIssue({ title: 'Other part', body: '' });
      await fixture.github.closeIssue(3);
      const splits = new SplitStore(mkdtempSync(path.join(tmpdir(), 'genesis-runner-sets-')));
      splits.record(2, [1, 3]);
      if (visual) splits.markSet(2);
      if (visual && otherPartMerged) splits.markMerged(2, 3);
      fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
      return { fixture, splits };
    }

    it('merges the first part into the set branch, not main', async () => {
      const { fixture, splits } = await setupSet(true, false);

      const result = await fixture.run({ splits });

      expect(result.outcome).toBe('merged');
      expect(fixture.github.getPullRequest(result.prNumber!)).toMatchObject({ base: 'genesis/set-2', merged: true });
      expect(fixture.github.getIssue(2).state).toBe('open');
      expect(splits.waitingParts()).toEqual({ 1: 2 });
    });

    it('starts a part from the set branch', async () => {
      const { fixture, splits } = await setupSet(true, true);

      await fixture.run({ splits });

      expect(fixture.workspace.ensured).toEqual(['genesis/set-2']);
      expect(fixture.workspace.createOptions[0]).toEqual({ resume: true, startFrom: 'genesis/set-2' });
    });

    it('merges the whole set into main when the last part merges', async () => {
      const { fixture, splits } = await setupSet(true, true);

      const result = await fixture.run({ splits });

      expect(result.outcome).toBe('merged');
      const setPr = fixture.github.getPullRequest(result.prNumber! + 1);
      expect(setPr).toMatchObject({ head: 'genesis/set-2', base: 'main', merged: true });
      expect(fixture.github.getIssue(2).state).toBe('closed');
      expect(splits.isSet(2)).toBe(false);
    });

    it('leaves the parent open and asks the owner when the set cannot be merged', async () => {
      const { fixture, splits } = await setupSet(true, true);
      const merge = fixture.github.mergePullRequest.bind(fixture.github);
      let merges = 0;
      fixture.github.mergePullRequest = async (n, options) => {
        if (++merges > 1) throw new Error('conflict with main');
        return merge(n, options);
      };

      const result = await fixture.run({ splits });

      expect(result.outcome).toBe('merged');
      expect(fixture.github.getIssue(2).state).toBe('open');
      expect(fixture.github.getIssue(2).labels).toContain('needs-you');
      expect(splits.isSet(2)).toBe(true);
    });

    it('does not treat a part as last while another is unmerged', () => {
      const splits = new SplitStore(mkdtempSync(path.join(tmpdir(), 'genesis-runner-sets-')));
      splits.record(2, [1, 3]);
      splits.markSet(2);
      expect(splits.isLastPart(2, 1)).toBe(false);
      splits.markMerged(2, 3);
      expect(splits.isLastPart(2, 1)).toBe(true);
    });

    it('still merges each part of a non-visual split into main', async () => {
      const { fixture, splits } = await setupSet(false, false);

      const result = await fixture.run({ splits });

      expect(fixture.github.getPullRequest(result.prNumber!)).toMatchObject({ base: 'main', merged: true });
      expect(fixture.workspace.ensured).toEqual([]);
      expect(fixture.workspace.createOptions[0]).toEqual({ resume: true });
    });
  });

  describe('split parent', () => {
    // The fixture ticket (#1) is part of parent #2; #3 is its other part.
    async function setupSplit(otherPartClosed: boolean): Promise<{ fixture: Fixture; splits: SplitStore }> {
      const fixture = setupFixture();
      await fixture.github.createIssue({ title: 'Parent', body: '', labels: ['genesis:parked', 'needs-you'] });
      await fixture.github.createIssue({ title: 'Other part', body: '' });
      if (otherPartClosed) await fixture.github.closeIssue(3);
      const dir = mkdtempSync(path.join(tmpdir(), 'genesis-runner-splits-'));
      const splits = new SplitStore(dir);
      splits.record(2, [1, 3]);
      fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
      return { fixture, splits };
    }

    it('is closed with a comment when its last part merges', async () => {
      const { fixture, splits } = await setupSplit(true);

      const result = await fixture.run({ splits });

      expect(result.outcome).toBe('merged');
      expect(fixture.github.getIssue(2).state).toBe('closed');
      expect(fixture.github.getComments(2)).toContain('All parts merged: #1, #3');
    });

    it('stays open when only the first part merges', async () => {
      const { fixture, splits } = await setupSplit(false);

      const result = await fixture.run({ splits });

      expect(result.outcome).toBe('merged');
      expect(fixture.github.getIssue(2).state).toBe('open');
      expect(fixture.github.getComments(2)).toEqual([]);
    });
  });

  it('on a plan split, files the children, parks the parent and does not count it on the ladder', async () => {
    const fixture = setupFixture({
      title: 'Big ticket',
      body: '## Why\nBecause.\n\n## Ground rules\n- Local-first: no pushes.\n- Use fakes.',
    });
    const children = [
      { title: 'Part 1: server', acceptance: ['Server does X'] },
      { title: 'Part 2: client', acceptance: ['Client shows X'] },
    ];
    fixture.provider.enqueueMany([
      createFakeResponse({ text: '1. Files: `src/a.ts`\n5. Acceptance:\n- ok\nPLAN: everything' }),
      createFakeResponse({ text: JSON.stringify({ verdict: 'split', notes: ['too big'], followups: [], children }) }),
    ]);
    const recorded: unknown[] = [];

    const result = await fixture.run({ planReview: { maxRounds: 2 }, eventLog: { record: (e) => recorded.push(e) } });

    expect(result.outcome).toBe('split');
    expect(workerRequests(fixture.provider)).toHaveLength(0);
    const first = fixture.github.getIssue(2);
    const second = fixture.github.getIssue(3);
    expect(first.title).toBe('Part 1: server');
    expect(first.body).toContain('- Server does X');
    expect(first.body).toContain('Local-first: no pushes.');
    expect(first.body).not.toContain('Depends on');
    expect(second.body).toContain('- Client shows X');
    expect(second.body).toContain('Depends on #2');
    expect(second.body).toContain('Use fakes.');
    expect(fixture.github.getIssue(1).labels).toEqual(expect.arrayContaining(['genesis:parked', 'needs-you']));
    expect(fixture.github.getComments(1).join('\n')).toMatch(/#2 Part 1: server[\s\S]*#3 Part 2: client/);
    expect(recorded).toContainEqual(expect.objectContaining({ kind: 'review_verdict', role: 'plan_reviewer', verdict: 'split' }));
    expect(recorded).not.toContainEqual(expect.objectContaining({ kind: 'escalation' }));
  });

  describe('split parts carry the parent ticket', () => {
    const asked = '## What the owner asked for\nA town with streets and a bottom-left HQ.';
    const table = '| Block | Size |\n| --- | --- |\n| HQ | 2x2 |';
    const checks = '## Owner checks\n- The HQ is bottom-left.';
    const rules = '## Ground rules\n- Greybox only.';
    const body = `## Why\nThe owner wants a town.\n\n${asked}\n\n${table}\n\n${checks}\n\n## Build\n- Draw \`docs/visual/town.png\`\n- Parent build step\n\n## Acceptance criteria\n- Parent criterion\n\n${rules}`;
    const children = [
      { title: 'Part 1: server', acceptance: ['Server does X'] },
      { title: 'Part 2: client', acceptance: ['Client shows X'] },
    ];

    async function split(labels: string[]) {
      const fixture = setupFixture({ title: 'Big ticket', body, labels });
      fixture.provider.enqueueMany([
        createFakeResponse({ text: '1. Files: `src/a.ts`\n3. Tests:\n- `src/a.test.ts`: parent criterion\n5. Acceptance:\n- ok\nPLAN: everything' }),
        createFakeResponse({ text: JSON.stringify({ verdict: 'split', notes: ['too big'], followups: [], children }) }),
      ]);
      await fixture.run({ planReview: { maxRounds: 2 } });
      return fixture;
    }

    it('keeps the parent sections verbatim, the named files and the part own criteria', async () => {
      const fixture = await split([]);
      for (const [number, criterion] of [[2, 'Server does X'], [3, 'Client shows X']] as const) {
        const part = fixture.github.getIssue(number).body;
        expect(part).toContain('## From the parent ticket #1');
        for (const text of ['The owner wants a town.', 'A town with streets and a bottom-left HQ.', table, '- The HQ is bottom-left.', '- Greybox only.']) {
          expect(part).toContain(text);
        }
        expect(part).toContain('docs/visual/town.png');
        expect(part).toContain(`- ${criterion}`);
        expect(part).not.toContain('Parent build step');
        expect(part).not.toContain('Parent criterion');
      }
    });

    it('carries the process labels to every part and no others', async () => {
      const fixture = await split(['owner-signoff', 'greybox', 'unrelated']);
      for (const number of [2, 3]) {
        const labels = fixture.github.getIssue(number).labels;
        expect(labels).toEqual(expect.arrayContaining(['owner-signoff', 'greybox']));
        expect(labels).not.toContain('unrelated');
      }
    });
  });

  it('holds an approved plan that overlaps a claimed ticket before the worker starts', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([createFakeResponse({ text: '1. Files: `src/a.ts`\n5. Acceptance:\n- ok\nPLAN: change src/a.ts' }), verdict('approve')]);
    const saved: string[][] = [];
    const checkOverlap = vi.fn(() => 7);

    const result = await fixture.run({ planReview: { maxRounds: 2 }, savePlannedFiles: (_n, paths) => saved.push(paths), checkOverlap });

    expect(result.outcome).toBe('held');
    expect(result.message).toContain('overlaps #7');
    expect(saved).toEqual([['src/a.ts']]);
    expect(checkOverlap).toHaveBeenCalledWith(1);
    expect(workerRequests(fixture.provider)).toHaveLength(0);
    expect(fixture.github.getIssue(1).labels.filter((l) => l.startsWith('genesis:'))).toEqual([]);
  });

  it('moves the ticket through the board stages: planning, plan review, working, review, critic, merging, merged', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      createFakeResponse({ text: '1. Files: `src/a.ts`\n5. Acceptance:\n- ok\nPLAN: change src/a.ts' }),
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

  it('records exactly one round reason from the set for each failed round', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      workerDone(),
      verdict('approve'),
      verdict('reject', ['Add a test']),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);
    const events: Event[] = [];

    expect((await fixture.run({ eventLog: { record: (e) => void events.push(e) }, factory: 'f1' })).outcome).toBe('merged');

    const failures = events.filter((e) => e.kind === 'round_failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ issue: 1, round: 1, reason: 'review_changes', step: 'critic rejected' });
    expect(ROUND_FAILURE_REASONS).toContain((failures[0] as { reason: string }).reason);
  });

  it('round_started says whether the worker brief carried the previous failure', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      workerDone(),
      verdict('approve'),
      verdict('reject', ['Add a test']),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);
    const events: Event[] = [];

    expect((await fixture.run({ eventLog: { record: (e) => void events.push(e) }, factory: 'f1' })).outcome).toBe('merged');

    const started = events.filter((e) => e.kind === 'round_started');
    expect(started).toMatchObject([
      { round: 1, prior_reason_included: false },
      { round: 2, prior_reason_included: true },
    ]);
    const [first, second] = workerRequests(fixture.provider);
    const systemOf = (r: ModelRequest) => r.messages?.find((m) => m.role === 'system')?.content ?? '';
    expect(systemOf(first)).not.toContain('Previous round failed because');
    expect(systemOf(second)).toContain('Previous round failed because: review_changes');
    expect(systemOf(second)).toContain('Add a test');
  });

  it('maps each failure path to its reason, and an unknown failure to other', () => {
    expect(toRoundFailureReason('reviewer rejected')).toBe('review_changes');
    expect(toRoundFailureReason('critic rejected')).toBe('review_changes');
    expect(toRoundFailureReason('Laya mechanical check failed')).toBe('review_changes');
    expect(toRoundFailureReason('worker hit 40 turns without passing tests')).toBe('unit_tests');
    expect(toRoundFailureReason('browser tests failed')).toBe('browser_tests');
    expect(toRoundFailureReason('verify failed after merging main')).toBe('full_check');
    expect(toRoundFailureReason('CI checks failed')).toBe('full_check');
    expect(toRoundFailureReason('CI checks did not finish in time')).toBe('full_check');
    expect(toRoundFailureReason('PR #3 conflicts with main')).toBe('full_check');
    expect(toRoundFailureReason('no changes')).toBe('other');
    expect(toRoundFailureReason('something nobody expected')).toBe('other');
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

  it('tracks open notes per judge: each sees only its own, an approve clears them, the worker gets both', async () => {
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
    const second = systemPrompt(workerRequests(fixture.provider)[1]);
    expect(second).toContain('Reviewer: Add a test for empty input');
    const third = systemPrompt(workerRequests(fixture.provider)[2]);
    expect(third).toContain('Critic: Handle the timeout case');
    // The reviewer approved round two, so its note is closed and not carried.
    expect(third).not.toContain('Add a test for empty input');
    expect(third).not.toContain('Earlier round');

    // Each judge gets only its own open notes (argument 6 of reviewDiff, 7 of critique).
    const reviewerNotes = vi.mocked(reviewDiff).mock.calls.map((call) => call[5]);
    expect(reviewerNotes).toEqual([[], ['Add a test for empty input'], []]);
    const criticNotes = vi.mocked(critique).mock.calls.map((call) => call[6]);
    expect(criticNotes).toEqual([[], ['Handle the timeout case']]);
    // The second review saw its own first note, to check it off.
    const reviews = fixture.provider.requests.filter((r) => r.tools === undefined);
    const secondReview = reviews[1]?.messages?.find((m) => m.role === 'user')?.content ?? '';
    expect(secondReview).toContain('Add a test for empty input');
  });

  it('gives the reviewer the worker\'s test output', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const worker = vi.fn(async (): Promise<WorkerResult> => ({ outcome: 'done', turns: 2, usage: { input: 0, output: 0 }, testOutput: 'all 12 tests passed' }));

    expect((await fixture.run({ worker })).outcome).toBe('merged');

    expect(vi.mocked(reviewDiff).mock.calls[0]?.[6]).toBe('all 12 tests passed');
    expect(vi.mocked(critique).mock.calls[0]?.[2]).toBe('all 12 tests passed');
  });

  it('runs the browser tests only after a reviewer approval, before the critic, and gives the critic their output', async () => {
    const fixture = setupFixture();
    fixture.workspace.diffText = FAKE_DIFF.replaceAll('src/fix.ts', 'client/src/fix.ts');
    const config = createTestConfig();
    config.tools = { ...config.tools, ui_verify_command: 'test:e2e:verify', ui_paths: ['client/'] };
    const dir = path.join(fixture.workspace.root, 'issue-1');
    const script = "const fs=require('fs');if(fs.existsSync('ran'))process.exit(0);fs.writeFileSync('ran','1');console.log('e2e output');process.exit(1)";
    const worker = vi.fn(async (): Promise<WorkerResult> => {
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'wt', scripts: { 'test:e2e:verify': 'node -e "' + script + '"' } }));
      return { outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'unit ok' };
    });
    // Round 1: the reviewer rejects, so no browser tests. Round 2: approved, then the critic.
    fixture.provider.enqueueMany([verdict('reject', ['nope']), verdict('approve'), verdict('approve')]);
    const events: Event[] = [];

    expect((await fixture.run({ config, worker, eventLog: { record: (e) => void events.push(e) } })).outcome).toBe('merged');

    const order = events.flatMap((e) => (e.kind === 'run_progress' && e.stage === 'browser_tests' ? ['browser_tests'] : e.kind === 'review_verdict' ? [e.role + ':' + e.verdict] : []));
    expect(order).toEqual(['reviewer:reject', 'reviewer:approve', 'browser_tests', 'critic:approve']);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'run_progress', stage: 'browser_tests', detail: 'passed (retried)' }));
    expect(vi.mocked(critique).mock.calls.at(-1)?.[2]).toContain('Browser tests:');
    expect(vi.mocked(critique).mock.calls.at(-1)?.[2]).toContain('unit ok');
    expect(checkSlots().running).toBe(0);
  });

  describe('rebase onto main before the full check', () => {
    const rebased: BaseRebaseResult = {
      status: 'rebased', conflicted: [], branchBefore: 'b1', branchAfter: 'b2', baseBefore: 'aaa111', mainCommit: 'bbb222', detail: 'rebased onto main',
    };
    /** A worker that, like the real ones, calls the hook once as its check starts. */
    const checkingWorker = () => vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      await params.beforeCheck?.();
      return { outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    it('records a rebased_before_check event with both main commits and no red CI or drift', async () => {
      const fixture = setupFixture();
      fixture.workspace.rebaseResults.push(rebased);
      fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
      const events: Event[] = [];

      expect((await fixture.run({ worker: checkingWorker(), factory: 'f1', eventLog: { record: (e) => events.push(e) } })).outcome).toBe('merged');

      expect(events.filter((e) => e.kind === 'rebased_before_check')).toEqual([
        expect.objectContaining({ factory: 'f1', issue: 1, mainBefore: 'aaa111', mainAfter: 'bbb222' }),
      ]);
      expect(events.some((e) => e.kind === 'ci_red')).toBe(false);
      const stats = collectFactoryStats({ readSince: () => events }, Date.now());
      expect(stats.driftReverts).toBe(0);
      expect(stats.ciRedByCause).toEqual({});
    });

    it('reports drift once with the conflicting files, records no event and no red CI', async () => {
      const fixture = setupFixture();
      const drift: BaseRebaseResult = { ...rebased, status: 'drift', conflicted: ['a.ts', 'b.ts'], branchAfter: 'b1' };
      fixture.workspace.rebaseResults.push(drift, drift);
      fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
      const events: Event[] = [];
      const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
        await params.beforeCheck?.();
        await params.beforeCheck?.(); // a retried check
        return { outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'ok' };
      });

      expect((await fixture.run({ worker, eventLog: { record: (e) => events.push(e) } })).outcome).toBe('merged');

      const comments = fixture.github.getComments(1).filter((c) => c.startsWith('Drift:'));
      expect(comments).toHaveLength(1);
      expect(comments[0]).toContain('a.ts, b.ts');
      expect(events.some((e) => e.kind === 'rebased_before_check' || e.kind === 'ci_red')).toBe(false);
    });

    it('never blocks the check when the rebase throws', async () => {
      const fixture = setupFixture();
      fixture.workspace.rebaseOnBase = async () => { throw new Error('boom'); };
      fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
      const worker = checkingWorker();

      expect((await fixture.run({ worker })).outcome).toBe('merged');
      expect(worker).toHaveBeenCalledTimes(1);
    });
  });

  it('records full_check_result: pass for a done round, fail for a turn_limit round whose check ran', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const events: Event[] = [];
    let call = 0;
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      call++;
      if (call === 1) {
        await params.beforeCheck?.();
        return { outcome: 'turn_limit', turns: 40, usage: { input: 0, output: 0 } };
      }
      await params.beforeCheck?.();
      return { outcome: 'done', turns: 3, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    expect((await fixture.run({ worker, eventLog: { record: (e) => void events.push(e) }, factory: 'f1' })).outcome).toBe('merged');

    expect(events.filter((e) => e.kind === 'full_check_result')).toMatchObject([
      { issue: 1, pass: false },
      { issue: 1, pass: true },
    ]);
  });

  it('records no full_check_result for a turn_limit round that never ran the check', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const events: Event[] = [];
    let call = 0;
    const worker = vi.fn(async (): Promise<WorkerResult> => {
      call++;
      return call === 1
        ? { outcome: 'turn_limit', turns: 40, usage: { input: 0, output: 0 } }
        : { outcome: 'done', turns: 3, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    await fixture.run({ worker, eventLog: { record: (e) => void events.push(e) }, factory: 'f1' });

    expect(events.filter((e) => e.kind === 'full_check_result')).toMatchObject([{ pass: true }]);
  });

  it('records a turn_limit event with role, ticket, turns and last step', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const events: Event[] = [];
    let call = 0;
    const worker = vi.fn(async (): Promise<WorkerResult> => {
      call++;
      return call === 1
        ? { outcome: 'turn_limit', turns: 40, usage: { input: 0, output: 0 }, lastStep: 'Bash' }
        : { outcome: 'done', turns: 3, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    await fixture.run({ worker, eventLog: { record: (e) => void events.push(e) }, factory: 'f1' });

    expect(events.filter((e) => e.kind === 'turn_limit')).toMatchObject([
      { factory: 'f1', issue: 1, role: 'worker', turns: 40, lastStep: 'Bash' },
    ]);
  });

  it('records no turn_limit event for a round that hit the time limit', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const events: Event[] = [];
    let call = 0;
    const worker = vi.fn(async (): Promise<WorkerResult> => {
      call++;
      return call === 1
        ? { outcome: 'turn_limit', turns: 12, usage: { input: 0, output: 0 }, timeLimited: true, lastStep: 'Bash' }
        : { outcome: 'done', turns: 3, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    await fixture.run({ worker, eventLog: { record: (e) => void events.push(e) }, factory: 'f1' });

    expect(events.filter((e) => e.kind === 'turn_limit')).toEqual([]);
  });

  it('sends process reasons to the next worker round only, never to the judges', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const rounds: RunWorkerParams[] = [];
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      rounds.push(params);
      return rounds.length === 1
        ? { outcome: 'turn_limit', turns: 40, usage: { input: 0, output: 0 } }
        : { outcome: 'done', turns: 3, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    expect((await fixture.run({ worker })).outcome).toBe('merged');

    expect(rounds[1]?.rejectionNotes).toEqual([expect.stringContaining('used 40 turns')]);
    expect(vi.mocked(reviewDiff).mock.calls[0]?.[5]).toEqual([]);
    expect(vi.mocked(critique).mock.calls[0]?.[6]).toEqual([]);
  });

  it('posts followups once on the ticket when it merges, and gives them to the worker as optional, not must-fix', async () => {
    const fixture = setupFixture();
    const events: Event[] = [];
    // Round one: the reviewer approves with a followup, the critic rejects with one blocking note.
    vi.mocked(reviewDiff).mockResolvedValueOnce({ verdict: 'approve', notes: [], followups: ['Rename fixed to isFixed'] } as never);
    vi.mocked(critique).mockResolvedValueOnce({ verdict: 'reject', notes: ['Handle the empty case'], followups: ['Maybe log it'] } as never);
    // Round two: both approve; the critic adds another followup.
    vi.mocked(reviewDiff).mockResolvedValueOnce({ verdict: 'approve', notes: [], followups: ['Rename fixed to isFixed'] } as never);
    vi.mocked(critique).mockResolvedValueOnce({ verdict: 'approve', notes: [], followups: ['Document the flag'] } as never);
    const rounds: RunWorkerParams[] = [];
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      rounds.push(params);
      return { outcome: 'done', turns: 2, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    const result = await fixture.run({ worker, eventLog: { record: (e) => events.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(rounds[1]?.rejectionNotes).toEqual(['Critic: Handle the empty case']);
    expect(rounds[1]?.followups).toEqual(['Rename fixed to isFixed', 'Maybe log it']);
    const followupComments = fixture.github.getComments(1).filter((c) => c.includes('Follow-ups from review'));
    expect(followupComments).toHaveLength(1);
    expect(followupComments[0]).toContain('- Rename fixed to isFixed');
    expect(followupComments[0]).toContain('- Document the flag');
    // A reject's followups are advice for the worker, not approved follow-ups.
    expect(followupComments[0]).not.toContain('Maybe log it');
    const verdicts = events.filter((e) => e.kind === 'review_verdict');
    expect(verdicts.map((e) => e.kind === 'review_verdict' && e.followups)).toEqual([
      ['Rename fixed to isFixed'],
      ['Maybe log it'],
      ['Rename fixed to isFixed'],
      ['Document the flag'],
    ]);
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

  it('a conflict after both approvals: Genesis merges main itself, verifies and merges without a new review', async () => {
    const fixture = setupFixture();
    const events: Event[] = [];
    fixture.github.checkStates.push('pending');
    fixture.github.conflictedPolls = 1;
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run({ checkTimeoutMs: 60_000, localBase: true, eventLog: { record: (e) => events.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(fixture.workspace.mergeCalls).toBe(1);
    expect(fixture.github.checkCalls).toBe(2);
    expect(workerRequests(fixture.provider)).toHaveLength(1);
    expect(vi.mocked(reviewDiff)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(critique)).toHaveBeenCalledTimes(1);
    expect(fixture.provider.pending).toBe(0);
    expect(fixture.github.getComments(1).join('\n')).toContain('Merged main into the branch automatically');
    expect(events.some((e) => e.kind === 'run_progress' && e.stage === 'main_merged')).toBe(true);
  });

  it('a clean merge of main whose verify fails is an ordinary worker round with the failure', async () => {
    const fixture = setupFixture();
    fixture.github.checkStates.push('pending');
    fixture.github.conflictedPolls = 1;
    // After the merge, `npm run test` in the worktree fails.
    fixture.workspace.onMerge = (dir) =>
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "console.log(\'merged break\');process.exit(1)"' } }));
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve'), verdict('approve'), verdict('approve')]);
    const rounds: RunWorkerParams[] = [];
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      rounds.push(params);
      return { outcome: 'done', turns: 2, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    const result = await fixture.run({ worker, testCommand: 'test', checkTimeoutMs: 60_000, localBase: true });

    expect(result.outcome).toBe('merged');
    expect(rounds).toHaveLength(2);
    expect(rounds[1]?.rejectionNotes?.[0]).toContain('verify (test) now fails');
    expect(rounds[1]?.rejectionNotes?.[0]).toContain('merged break');
    // The judges review the fix round as usual, without the process note.
    expect(vi.mocked(reviewDiff).mock.calls[1]?.[5]).toEqual([]);
  }, 30_000);

  it('a real conflict goes to the worker with the local-main note, off the ladder, at most 3 times, then counts', async () => {
    const fixture = setupFixture();
    const config = createTestConfig();
    // One round on the first rung, so a counted round would move to Sonnet straight away.
    config.escalation = [{ model: 'muse', effort: 'medium', max_rounds: 1 }, { model: 'sonnet', effort: 'medium', max_rounds: 2 }, 'needs_you'];
    const conflict: BaseMergeResult = { status: 'conflict', conflicted: ['src/fix.ts'], regenerated: [], detail: 'merging main conflicts in src/fix.ts' };
    fixture.workspace.mergeResults.push(conflict, conflict, conflict, conflict);
    fixture.github.checkStates.push('pending', 'pending', 'pending', 'pending');
    fixture.github.conflictedPolls = 4;
    for (let i = 0; i < 5; i++) fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run({ config, checkTimeoutMs: 60_000, localBase: true });

    expect(result.outcome).toBe('merged');
    expect(fixture.workspace.mergeCalls).toBe(4);
    const workers = workerRequests(fixture.provider);
    // Three conflict rounds stay on Muse; the fourth conflict counts and climbs to Sonnet.
    expect(workers.map((request) => request.model)).toEqual(['muse', 'muse', 'muse', 'muse', 'sonnet']);
    for (const request of workers.slice(1)) {
      const prompt = systemPrompt(request);
      expect(prompt).toContain('git merge main');
      expect(prompt).not.toContain('git fetch origin');
      expect(prompt).toContain('npm run inventory:legacy');
    }
    // The judges re-review each conflict round, with no notes of their own open.
    expect(vi.mocked(reviewDiff).mock.calls.map((call) => call[5])).toEqual([[], [], [], [], []]);
    expect(fixture.github.getComments(1).join('\n')).toContain('conflict round 3 of 3');
  });

  it('without a base merge in the workspace, a conflict goes back to the worker to merge main, not after the CI timeout', async () => {
    const fixture = setupFixture();
    const workspace: IssueWorkspace = fixture.workspace;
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

    const result = await fixture.run({
      checkTimeoutMs: 60_000,
      worktreeManager: {
        create: (n, o) => workspace.create(n, o),
        commitAll: (n, m) => workspace.commitAll(n, m),
        push: (n) => workspace.push(n),
        diff: (n) => workspace.diff(n),
        remove: (n, o) => workspace.remove(n, o),
      },
    });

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

describe('runIssue on the staff board', () => {
  const lines = (staff: StaffLog, id: string): Array<[string, string]> => staff.detail(id)!.lines.map((l) => [l.kind, l.text]);

  it('records a session per worker round, reviewer and critic, ending with their verdicts', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      workerDone(),
      verdict('approve'),
      verdict('reject', ['Add a test', 'Name it clearly']),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });

    expect((await fixture.run({ staff })).outcome).toBe('merged');

    const view = staff.view();
    expect(view.working).toEqual([]);
    // Newest first: round 2's critic, reviewer and worker, then round 1's.
    expect(view.recent.map((m) => [m.role, m.round, m.status, m.outcome])).toEqual([
      ['critic', 1, 'done', 'approve'],
      ['reviewer', 1, 'done', 'approve'],
      ['worker', 2, 'done', 'tests passed'],
      ['critic', 1, 'done', 'reject'],
      ['reviewer', 1, 'done', 'approve'],
      ['worker', 1, 'done', 'tests passed'],
    ]);
    expect(view.recent.every((m) => m.issue === 1 && m.title === 'Fix issue')).toBe(true);
    expect(view.recent.filter((m) => m.role !== 'worker').every((m) => m.model === 'sonnet')).toBe(true);
    const [, , worker2, critic1, reviewer1, worker1] = view.recent;
    expect(worker1!.model).toBe('muse');
    expect(lines(staff, worker1!.id)).toEqual([['status', 'Started round 1 on muse']]);
    expect(lines(staff, worker2!.id)[0]).toEqual(['status', 'Started round 2 on muse']);
    expect(lines(staff, reviewer1!.id)).toEqual([
      ['status', 'Reviewing the diff for #1 (round 1)'],
      ['verdict', 'Approved'],
    ]);
    expect(lines(staff, critic1!.id)).toEqual([
      ['status', 'Checking the diff and test results for #1 (round 1)'],
      ['verdict', 'Rejected\n- Add a test\n- Name it clearly'],
    ]);
  });

  it('records the planner and the plan reviewer, and hands the planner session to the plan writer', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('reject', ['Name the files']), verdict('approve'), workerDone(), verdict('approve'), verdict('approve')]);
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });
    let plans = 0;

    const result = await fixture.run({
      staff,
      planReview: { maxRounds: 2 },
      planWriter: async ({ staff: session }) => {
        plans += 1;
        session?.line('tool', 'Read: src/a.ts');
        session?.end('done', 'plan written');
        return `PLAN ${plans}\n1. Files: \`src/a.ts\`\n5. Acceptance:\n- ok`;
      },
    });

    expect(result.outcome).toBe('merged');
    const sessions = staff.view().recent.reverse();
    expect(sessions.slice(0, 4).map((m) => [m.role, m.model, m.outcome])).toEqual([
      ['planner', 'muse', 'plan written'],
      ['plan_reviewer', 'sonnet', 'reject'],
      ['planner', 'muse', 'plan written'],
      ['plan_reviewer', 'sonnet', 'approve'],
    ]);
    expect(lines(staff, sessions[0]!.id)).toEqual([
      ['status', 'Writing the plan for #1'],
      ['tool', 'Read: src/a.ts'],
    ]);
    expect(lines(staff, sessions[1]!.id)).toEqual([
      ['status', 'Checking the plan'],
      ['verdict', 'Rejected\n- Name the files'],
    ]);
  });

  it('records plan_shape_rejected and starts no plan_reviewer session for a plan without acceptance', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });

    await fixture.run({
      staff,
      planReview: { maxRounds: 2 },
      planWriter: async () => 'PLAN\n1. Files: `src/a.ts`',
    });

    const sessions = staff.view().recent.reverse();
    expect(sessions.filter((m) => m.role === 'plan_reviewer')).toEqual([]);
    const planners = sessions.filter((m) => m.role === 'planner');
    expect(planners.map((m) => m.outcome)).toEqual(['plan_shape_rejected', 'plan_shape_rejected']);
    expect(lines(staff, planners[0]!.id).at(-1)![1]).toContain('plan_shape_rejected: missing_acceptance');
  });

  it('stores one plan_verdict event per plan_reviewer session, a reject with its reason code', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      createFakeResponse({ text: JSON.stringify({ verdict: 'reject', notes: ['Name the files'], reason: 'unclear_scope' }) }),
      verdict('approve'),
      workerDone(),
      verdict('approve'),
      verdict('approve'),
    ]);
    const recorded: Event[] = [];

    const result = await fixture.run({
      planReview: { maxRounds: 2 },
      eventLog: { record: (e) => recorded.push(e) },
      planWriter: async () => 'PLAN\n1. Files: `src/a.ts`\n5. Acceptance:\n- ok',
    });

    expect(result.outcome).toBe('merged');
    const events = recorded.filter((e) => e.kind === 'plan_verdict');
    expect(events).toEqual([
      expect.objectContaining({ issue: 1, revision: 1, verdict: 'reject', reason: 'unclear_scope' }),
      expect.objectContaining({ issue: 1, revision: 2, verdict: 'approve' }),
    ]);
    expect(new Set(events.map((e) => e.kind === 'plan_verdict' && e.session)).size).toBe(2);
  });

  it('ends a reviewer session as failed when the review call throws', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone()]);
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });

    await expect(fixture.run({ staff })).rejects.toThrow();

    const reviewer = staff.view().recent.find((m) => m.role === 'reviewer')!;
    expect(reviewer).toMatchObject({ status: 'failed', outcome: 'error' });
    expect(lines(staff, reviewer.id).at(-1)![1]).toMatch(/^Error: /);
  });
});

describe('QA before the merge', () => {
  const done = async (): Promise<WorkerResult> => ({ outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'ok' });
  const withQa = (): GenesisConfig => {
    const config = createTestConfig();
    config.roles.qa = { model: 'sonnet', effort: 'medium' };
    config.tools = { ...config.tools, ui_paths: ['client/'] };
    return config;
  };
  const passing = (): QaResult => ({ verdict: 'pass', notes: ['Checked the flow'], files: ['.state/qa/1/home.png'] });

  it('runs after the critic approves and before the merge; a pass merges', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const order: string[] = [];
    const qa = vi.fn(async () => {
      order.push(`qa (merged: ${fixture.github.getPullRequest(2).merged})`);
      return passing();
    });
    const events: Event[] = [];

    const result = await fixture.run({ config: withQa(), qa, eventLog: { record: (e) => void events.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(order).toEqual(['qa (merged: false)']);
    expect(fixture.github.getPullRequest(2).merged).toBe(true);
    expect(events.flatMap((e) => (e.kind === 'review_verdict' ? [`${e.role}:${e.verdict}`] : []))).toEqual([
      'reviewer:approve',
      'critic:approve',
      'qa:approve',
    ]);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'review_verdict', role: 'qa', pass: true, model: 'sonnet' }));
  });

  it('a fail sends the round back with the notes and screenshot paths, counts, and does not merge', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve'), verdict('approve'), verdict('approve')]);
    const qa = vi
      .fn()
      .mockResolvedValueOnce({ verdict: 'fail', notes: ['The button does nothing'], files: ['.state/qa/1/button.png'] })
      .mockResolvedValueOnce(passing());
    const worker = vi.fn(done);
    const events: Event[] = [];

    const result = await fixture.run({ config: withQa(), qa, worker, eventLog: { record: (e) => void events.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(worker).toHaveBeenCalledTimes(2);
    const notes = (worker.mock.calls[1] as unknown as [RunWorkerParams])[0].rejectionNotes ?? [];
    expect(notes).toContain('QA: The button does nothing');
    expect(notes.join('\n')).toContain('.state/qa/1/button.png');
    expect(events).toContainEqual(expect.objectContaining({ kind: 'round_failed', round: 1, reason: 'review_changes', step: 'QA failed' }));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'review_verdict', role: 'qa', pass: false, verdict: 'reject' }));
    // Round 1 was not merged: the PR merged only after round 2's pass.
    expect(qa).toHaveBeenCalledTimes(2);
  });

  it('a stop after the worker round commits the work on the ticket branch before returning stopped', async () => {
    const fixture = setupFixture();
    const stop = new AbortController();
    const worker = vi.fn(async (): Promise<WorkerResult> => {
      stop.abort();
      return done();
    });
    const commits: string[] = [];
    const commitAll = fixture.workspace.commitAll.bind(fixture.workspace);
    fixture.workspace.commitAll = async (n, message) => {
      commits.push(message);
      return commitAll(n, message);
    };

    const result = await fixture.run({ worker, stop: stop.signal });

    expect(result.outcome).toBe('stopped');
    expect(commits).toHaveLength(1);
    expect(commits[0]).toContain('stopped');
  });

  it('a fail never merges, even with rounds left', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const qa = vi.fn(async (): Promise<QaResult> => ({ verdict: 'fail', notes: ['broken'], files: [] }));
    const stop = new AbortController();
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      if (params.rejectionNotes?.length) stop.abort();
      return done();
    });

    const result = await fixture.run({ config: withQa(), qa, worker, stop: stop.signal });

    expect(result.outcome).toBe('stopped');
    expect(fixture.github.getPullRequest(2).merged).toBe(false);
  });

  it('gives a change outside the UI paths the non-UI path, and one under them the UI path', async () => {
    const seen: boolean[] = [];
    const qa = vi.fn(async (args: { ui: boolean }) => {
      seen.push(args.ui);
      return passing();
    });
    const plain = setupFixture();
    plain.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    await plain.run({ config: withQa(), qa });
    const visual = setupFixture();
    visual.workspace.diffText = FAKE_DIFF.replaceAll('src/fix.ts', 'client/src/fix.ts');
    visual.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    await visual.run({ config: withQa(), qa });

    expect(seen).toEqual([false, true]);
    expect(isUiChange(FAKE_DIFF, withQa().tools)).toBe(false);
  });

  it('hands a non-UI ticket the evidence, passes when QA only could not run something, and fails on a named defect', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const seen: unknown[] = [];
    const qa = async (args: { evidence?: unknown }): Promise<QaResult> => {
      seen.push(args.evidence);
      return { verdict: 'fail', notes: ['Could not run the script'], files: [] };
    };

    const result = await fixture.run({ config: withQa(), qa });

    expect(result.outcome).toBe('merged');
    expect(seen[0]).toMatchObject({ reviewer: expect.any(Array), critic: expect.any(Array) });
    expect(fixture.github.getComments(1).find((c) => c.startsWith('QA passed'))).toContain('not verified: Could not run the script');

    const defective = setupFixture();
    defective.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const stop = new AbortController();
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      if (params.rejectionNotes?.length) stop.abort();
      return done();
    });
    const failed = await defective.run({
      config: withQa(),
      qa: async () => ({ verdict: 'fail', notes: ['defect: the board test fails'], files: [] }),
      worker,
      stop: stop.signal,
    });
    expect(failed.outcome).toBe('stopped');
    expect(defective.github.getPullRequest(2).merged).toBe(false);
  });

  it('shows a qa card on the staff board and lists the QA files in a ticket comment', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });

    await fixture.run({ config: withQa(), qa: async () => passing(), staff });

    const card = staff.view().recent.find((m) => m.role === 'qa')!;
    expect(card).toMatchObject({ status: 'done', outcome: 'pass', model: 'sonnet', issue: 1 });
    expect(staff.detail(card.id)!.lines.map((l) => l.kind)).toEqual(['status', 'verdict']);
    const comment = fixture.github.getComments(1).find((c) => c.startsWith('QA passed'));
    expect(comment).toContain('.state/qa/1/home.png');
  });

  it('merges without QA when the QA session throws', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await fixture.run({ config: withQa(), qa: async () => Promise.reject(new Error('no browser')), staff });

    warn.mockRestore();
    expect(result.outcome).toBe('merged');
    expect(staff.view().recent.find((m) => m.role === 'qa')).toMatchObject({ status: 'failed', outcome: 'error' });
  });

  it('skips QA without a qa role', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const qa = vi.fn(async () => passing());

    expect((await fixture.run({ qa })).outcome).toBe('merged');
    expect(qa).not.toHaveBeenCalled();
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

  it('runs only when the change touches a UI path', async () => {
    expect(await runUiCheck(tools, diff('src/runner/x.ts'), '.')).toBeNull();
    expect(await runUiCheck({ ...tools, ui_verify_command: undefined }, diff('client/src/a.ts'), '.')).toBeNull();
  });

  it('reports a failing browser run as not ok, with its output', async () => {
    // A folder with no package.json: the npm script fails.
    const empty = mkdtempSync(path.join(tmpdir(), 'ui-check-'));
    try {
      const said: string[] = [];
      const result = await runUiCheck(tools, diff('client/src/a.ts'), empty, { onStart: () => said.push('running') });
      expect(result?.ok).toBe(false);
      expect(result?.output.length).toBeGreaterThan(0);
      // The staff board hears when the browser run actually starts.
      expect(said).toEqual(['running', 'running']);
      // The failure was retried once, each attempt in its own check slot.
      expect(result?.retried).toBe(true);
      expect(checkSlots().running).toBe(0);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('worker design requests', () => {
  const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  let stateDir: string;
  let board: LocalBoard;
  let reviews: ReviewStore;

  beforeEach(() => {
    stateDir = mkdtempSync(path.join(tmpdir(), 'genesis-runner-design-'));
    board = new LocalBoard({ dbPath: path.join(stateDir, 'board.db'), repoRoot: stateDir });
    board.addTicket({ title: 'Fix issue' });
    reviews = new ReviewStore({ board, dir: path.join(stateDir, 'reviews') });
  });

  afterEach(() => {
    board.close();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const withArtist = (): GenesisConfig => {
    const config = createTestConfig();
    config.roles.artist = { model: 'sonnet', effort: 'medium' };
    return config;
  };

  /** A worker whose first round leaves a design request behind; later rounds just pass. */
  const designingWorker = (askOwner: boolean, rounds: RunWorkerParams[] = []) =>
    vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      rounds.push(params);
      if (rounds.length === 1) {
        const dir = path.join(params.worktree, '.genesis-design');
        mkdirSync(dir);
        writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ title: 'Login screen', need: 'A login mock-up', why: 'To confirm', askOwner }));
      }
      return { outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

  const artist = () =>
    vi.fn<NonNullable<RunIssueParams['artist']>>(async () => ({
      summary: 'A grey login form',
      files: [
        { name: 'login.svg', data: SVG },
        { name: 'evil.exe', data: SVG },
        { name: '../escape.svg', data: SVG },
      ],
    }));

  it("runs the artist, delivers its files to the worktree's design folder and tells the next round", async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('reject', ['Tidy up']), verdict('approve'), verdict('approve')]);
    const rounds: RunWorkerParams[] = [];
    const delivered: string[][] = [];
    const base = designingWorker(false, rounds);
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      const out = path.join(params.worktree, '.genesis-design', 'out');
      if (rounds.length === 1) delivered.push(readdirSync(out).sort());
      return base(params);
    });
    const run = artist();
    const events: Event[] = [];
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });

    const result = await fixture.run({ config: withArtist(), worker, artist: run, reviews, staff, factory: 'f1', eventLog: { record: (e) => void events.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]?.request).toMatchObject({ title: 'Login screen', need: 'A login mock-up', why: 'To confirm' });
    expect(delivered).toEqual([['escape.svg', 'login.svg']]);
    expect(rounds[0]!.designNote).toBeUndefined();
    expect(rounds[1]!.designNote).toContain('.genesis-design/out/');
    expect(rounds[1]!.designNote).toContain('login.svg');
    expect(rounds[1]!.designNote).toContain('A grey login form');
    expect(reviews.listOpen()).toHaveLength(0);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'run_progress', stage: 'design_requested', issue: 1, detail: 'Login screen' }));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'run_progress', stage: 'design_done', issue: 1, detail: 'Login screen' }));
    expect(events.find((e) => e.kind === 'run_progress' && e.stage === 'design_done')).not.toHaveProperty('askOwner');
    expect(staff.view().recent.find((m) => m.role === 'artist')).toMatchObject({ status: 'done', model: 'sonnet', issue: 1 });
  });

  it('files the design for the owner only when the request asks', async () => {
    const asking = setupFixture();
    asking.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const askingEvents: Event[] = [];
    await asking.run({ config: withArtist(), worker: designingWorker(true), artist: artist(), reviews, eventLog: { record: (e) => void askingEvents.push(e) } });
    expect(askingEvents).toContainEqual(expect.objectContaining({ kind: 'run_progress', stage: 'design_done', askOwner: true }));
    expect(reviews.listOpen()).toHaveLength(1);
    expect(reviews.listOpen()[0]).toMatchObject({ ticket: 1, fromRole: 'artist', title: 'Login screen', files: ['login.svg', 'escape.svg'], blocking: false });

    const quiet = setupFixture();
    quiet.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    await quiet.run({ config: withArtist(), worker: designingWorker(false), artist: artist(), reviews });
    expect(reviews.listOpen()).toHaveLength(1);
  });

  it('goes on without a design when the artist fails', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });

    const result = await fixture.run({ config: withArtist(), worker: designingWorker(false), artist: async () => Promise.reject(new Error('no model')), staff });

    expect(result.outcome).toBe('merged');
    expect(staff.view().recent.find((m) => m.role === 'artist')).toMatchObject({ status: 'failed' });
  });
});

describe('worker review requests', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  let stateDir: string;
  let board: LocalBoard;
  let moved: number[];
  let reviews: ReviewStore;

  beforeEach(() => {
    stateDir = mkdtempSync(path.join(tmpdir(), 'genesis-runner-reviews-'));
    board = new LocalBoard({ dbPath: path.join(stateDir, 'board.db'), repoRoot: stateDir });
    board.addTicket({ title: 'Fix issue' });
    moved = [];
    reviews = new ReviewStore({ board, dir: path.join(stateDir, 'reviews'), onBlockingAnswered: (n) => void moved.push(n) });
  });

  afterEach(() => {
    board.close();
    rmSync(stateDir, { recursive: true, force: true });
  });

  /** A worker whose first round leaves `.genesis-review/` behind; later rounds just pass. */
  const reviewingWorker = (blocking: boolean, rounds: RunWorkerParams[] = []) =>
    vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      rounds.push(params);
      if (rounds.length === 1) {
        const dir = path.join(params.worktree, '.genesis-review');
        mkdirSync(dir);
        writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ title: 'Header', question: 'Readable?', blocking }));
        writeFileSync(path.join(dir, 'shot.png'), PNG);
      }
      return { outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

  it('files one request with its png, keeps the folder out of the commit, and shows it on the feed and Staff board', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const dir = path.join(fixture.workspace.root, 'issue-1', '.genesis-review');
    const folderAtCommit: boolean[] = [];
    const commitAll = fixture.workspace.commitAll.bind(fixture.workspace);
    fixture.workspace.commitAll = async (n, message) => {
      folderAtCommit.push(existsSync(dir));
      return commitAll(n, message);
    };
    const events: Event[] = [];
    const staff = new StaffLog({ db: new DatabaseSync(':memory:') });

    const result = await fixture.run({ worker: reviewingWorker(false), reviews, staff, factory: 'f1', eventLog: { record: (e) => void events.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(folderAtCommit).not.toContain(true);
    const filed = reviews.listOpen();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({ ticket: 1, fromRole: 'worker', title: 'Header', question: 'Readable?', files: ['shot.png'], blocking: false });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'run_progress', stage: 'review_filed', issue: 1, detail: 'Header' }));
    const worker = staff.view().recent.find((m) => m.role === 'worker')!;
    expect(staff.detail(worker.id)!.lines.map((l) => l.text)).toContain('sent a visual for review: Header');
  });

  it("a blocking request moves the ticket to Needs you, waiting for the owner's review; the answer returns it to the backlog", async () => {
    const fixture = setupFixture();
    const events: Event[] = [];
    const notify = vi.fn(async () => {});

    const result = await fixture.run({ worker: reviewingWorker(true), reviews, notify, eventLog: { record: (e) => void events.push(e) } });

    expect(result.outcome).toBe('needs_you');
    expect(fixture.github.getIssue(1).labels).toEqual(['needs-you']);
    expect(fixture.github.getIssue(1).state).toBe('open');
    expect(events).toContainEqual(expect.objectContaining({ kind: 'run_progress', stage: 'needs_you', reason: 'owner-review' }));
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("waiting for the owner's review"), 'owner-review');
    expect(fixture.github.getComments(1).join('\n')).toContain("Waiting for the owner's review");

    reviews.answer(reviews.listOpen()[0]!.id, { decision: 'approve' });
    expect(moved).toEqual([1]);
  });

  it("the next round's worker gets the owner's answer: approved, or changes requested as a must-fix", async () => {
    const first = setupFixture();
    await first.run({ worker: reviewingWorker(true), reviews });
    reviews.answer(reviews.listOpen()[0]!.id, { decision: 'changes', note: 'Bigger text' });

    const second = setupFixture();
    second.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const rounds: RunWorkerParams[] = [];
    rounds.push({} as RunWorkerParams); // past the round that files a request
    expect((await second.run({ worker: reviewingWorker(false, rounds), reviews })).outcome).toBe('merged');
    expect(rounds[1]?.rejectionNotes).toContain("Owner review of 'Header': changes requested: Bigger text");

    // An approval, and the answer is handed over only once.
    const r = reviews.create({ ticket: 1, fromRole: 'worker', fromModel: 'muse', title: 'Footer', question: 'Ok?' });
    reviews.answer(r.id, { decision: 'approve' });
    const third = setupFixture();
    third.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const notes: Array<string[] | undefined> = [];
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      notes.push(params.rejectionNotes);
      return { outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });
    expect((await third.run({ worker, reviews })).outcome).toBe('merged');
    expect(notes[0]).toContain("Owner review of 'Footer': approved");
    expect(notes[0]?.join('\n')).not.toContain('Bigger text');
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

describe('owner sign-off', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const BODY = 'Lay out the town. Reference picture: docs/visual/town-v2-plan.png';
  let stateDir: string;
  let board: LocalBoard;
  let reviews: ReviewStore;

  beforeEach(() => {
    stateDir = mkdtempSync(path.join(tmpdir(), 'genesis-runner-signoff-'));
    board = new LocalBoard({ dbPath: path.join(stateDir, 'board.db'), repoRoot: stateDir });
    board.addTicket({ title: 'Fix issue' });
    reviews = new ReviewStore({ board, dir: path.join(stateDir, 'reviews') });
  });

  afterEach(() => {
    board.close();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const withQa = (): GenesisConfig => {
    const config = createTestConfig();
    config.roles.qa = { model: 'sonnet', effort: 'medium' };
    return config;
  };
  /** A QA that saves its screenshots and the reference picture in the worktree, then passes. */
  const passingQa = (shots = ['home.png']) =>
    vi.fn(async (args: { worktree: string }): Promise<QaResult> => {
      mkdirSync(path.join(args.worktree, 'docs', 'visual'), { recursive: true });
      writeFileSync(path.join(args.worktree, 'docs', 'visual', 'town-v2-plan.png'), PNG);
      for (const shot of shots) writeFileSync(path.join(args.worktree, shot), PNG);
      return { verdict: 'pass', notes: ['Looks fine'], files: shots };
    });
  const signoffFixture = (labels = ['owner-signoff']) => setupFixture({ title: 'Fix issue', body: BODY, labels });
  /** The owner answered: moveTicket to the backlog drops needs-you only; the runner clears the rest. */
  const repick = async (fixture: Fixture): Promise<void> => {
    await fixture.github.removeLabel(1, 'needs-you');
    fixture.issue = fixture.github.getIssue(1);
  };

  it('files a blocking request with the screenshots and the reference picture, and does not merge', async () => {
    const fixture = signoffFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const notify = vi.fn(async () => {});

    const result = await fixture.run({ config: withQa(), qa: passingQa(), reviews, notify });

    expect(result.outcome).toBe('needs_you');
    expect(fixture.github.getPullRequest(2).merged).toBe(false);
    const filed = reviews.listOpen();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({ ticket: 1, fromRole: 'qa', blocking: true });
    expect(filed[0]!.files).toEqual(['home.png', 'reference-town-v2-plan.png']);
    const labels = fixture.github.getIssue(1).labels;
    expect(labels).toEqual(expect.arrayContaining(['needs-you', 'genesis:qa', 'genesis:signoff-wait']));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(boardColumn({ state: 'open', labels, shippedFlight: null })).toBe('qa');
  });

  it('refuses to file a sign-off request without screenshots', async () => {
    const fixture = signoffFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run({ config: withQa(), qa: passingQa([]), reviews });

    expect(result.outcome).toBe('error');
    expect(reviews.listOpen()).toHaveLength(0);
    expect(fixture.github.getPullRequest(2).merged).toBe(false);
  });

  it('merges on the next run once the owner approved', async () => {
    const fixture = signoffFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    await fixture.run({ config: withQa(), qa: passingQa(), reviews });
    reviews.answer(reviews.listOpen()[0]!.id, { decision: 'approve' });
    await repick(fixture);
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run({ config: withQa(), qa: passingQa(), reviews });

    expect(result.outcome).toBe('merged');
    expect(reviews.listOpen()).toHaveLength(0);
  });

  it('sends changes back as a must-fix, then asks again with one more notification', async () => {
    const fixture = signoffFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const notify = vi.fn(async () => {});
    await fixture.run({ config: withQa(), qa: passingQa(), reviews, notify });
    reviews.answer(reviews.listOpen()[0]!.id, { decision: 'changes', note: 'Streets are too wide' });
    await repick(fixture);
    fixture.provider.enqueueMany([verdict('approve'), verdict('approve')]);
    const notes: Array<string[] | undefined> = [];
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      notes.push(params.rejectionNotes);
      expect(fixture.github.getIssue(1).labels).not.toContain('genesis:signoff-wait');
      return { outcome: 'done', turns: 1, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    const result = await fixture.run({ config: withQa(), qa: passingQa(), reviews, notify, worker });

    expect(result.outcome).toBe('needs_you');
    expect(notes[0]?.join('\n')).toContain('Streets are too wide');
    expect(reviews.listOpen()).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(fixture.github.getPullRequest(2).merged).toBe(false);
  });

  it('merges a ticket without the label after QA, with no request', async () => {
    const fixture = signoffFixture([]);
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);

    const result = await fixture.run({ config: withQa(), qa: passingQa(), reviews });

    expect(result.outcome).toBe('merged');
    expect(reviews.listOpen()).toHaveLength(0);
  });

  it('keeps the screenshots and the reference picture within the file limit', async () => {
    const fixture = signoffFixture();
    fixture.provider.enqueueMany([workerDone(), verdict('approve'), verdict('approve')]);
    const shots = Array.from({ length: 14 }, (_, i) => `shot-${i}.png`);

    await fixture.run({ config: withQa(), qa: passingQa(shots), reviews });

    const files = reviews.listOpen()[0]!.files;
    expect(files).toHaveLength(10);
    expect(files).toContain('reference-town-v2-plan.png');
  });
});

describe('worker self-check before review', () => {
  const PLAN = '1. Files: `src/a.ts`\n5. Acceptance:\n- ok\n3. Tests:\n- criterion: src/a.test.ts. Run: `node check.cjs`';
  // A worker whose check passes from call number `fixOnCall` on (never when 0).
  const selfCheckWorker = (calls: RunWorkerParams[], fixOnCall: number) =>
    vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      calls.push(params);
      const script = fixOnCall > 0 && calls.length >= fixOnCall ? 'process.exit(0)' : 'console.log("criterion broken");process.exit(1)';
      writeFileSync(path.join(params.worktree, 'check.cjs'), script);
      return { outcome: 'done', turns: 2, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });
  const enqueue = (fixture: Fixture): void =>
    fixture.provider.enqueueMany([createFakeResponse({ text: PLAN }), verdict('approve'), verdict('approve'), verdict('approve')]);

  it('a passing self-check goes straight to review and is recorded as first_time', async () => {
    const fixture = setupFixture();
    enqueue(fixture);
    const calls: RunWorkerParams[] = [];
    const recorded: unknown[] = [];

    const result = await fixture.run({ planReview: { maxRounds: 2 }, worker: selfCheckWorker(calls, 1), eventLog: { record: (e) => recorded.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(calls).toHaveLength(1);
    expect(vi.mocked(reviewDiff)).toHaveBeenCalledTimes(1);
    expect(recorded).toContainEqual(expect.objectContaining({ kind: 'self_check_result', round: 1, outcome: 'first_time' }));
  });

  it('a failing self-check sends its output to the worker for one self-fix, recorded as after_fix', async () => {
    const fixture = setupFixture();
    enqueue(fixture);
    const calls: RunWorkerParams[] = [];
    const recorded: unknown[] = [];

    const result = await fixture.run({ planReview: { maxRounds: 2 }, worker: selfCheckWorker(calls, 2), eventLog: { record: (e) => recorded.push(e) } });

    expect(result.outcome).toBe('merged');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.rejectionNotes?.[0]).toContain('criterion broken');
    expect(recorded).toContainEqual(expect.objectContaining({ kind: 'self_check_result', round: 1, outcome: 'after_fix' }));
  });

  it('allows exactly one self-fix: a check that still fails is recorded as failed and the round goes to review', async () => {
    const fixture = setupFixture();
    enqueue(fixture);
    const calls: RunWorkerParams[] = [];
    const recorded: unknown[] = [];

    await fixture.run({ planReview: { maxRounds: 2 }, worker: selfCheckWorker(calls, 0), eventLog: { record: (e) => recorded.push(e) } });

    expect(calls).toHaveLength(2);
    expect(vi.mocked(reviewDiff)).toHaveBeenCalled();
    expect(recorded).toContainEqual(expect.objectContaining({ kind: 'self_check_result', round: 1, outcome: 'failed' }));
  });

  it('runs a check on a client path inside client/ with the path made relative', async () => {
    const fixture = setupFixture();
    fixture.provider.enqueueMany([
      createFakeResponse({ text: PLAN.replace('node check.cjs', 'node client/check.cjs') }),
      verdict('approve'),
      verdict('approve'),
      verdict('approve'),
    ]);
    const calls: RunWorkerParams[] = [];
    const recorded: unknown[] = [];
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      calls.push(params);
      mkdirSync(path.join(params.worktree, 'client'), { recursive: true });
      // Passes only when run from a folder named client, and found by its relative name.
      writeFileSync(path.join(params.worktree, 'client', 'check.cjs'), 'process.exit(require("node:path").basename(process.cwd()) === "client" ? 0 : 1)');
      return { outcome: 'done', turns: 2, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    await fixture.run({ planReview: { maxRounds: 2 }, worker, eventLog: { record: (e) => recorded.push(e) } });

    expect(calls).toHaveLength(1);
    expect(recorded).toContainEqual(expect.objectContaining({ kind: 'self_check_result', round: 1, outcome: 'first_time' }));
  });

  it('a check that finds no test files is a plan problem: no self-fix and the round goes to review', async () => {
    const fixture = setupFixture();
    enqueue(fixture);
    const calls: RunWorkerParams[] = [];
    const recorded: unknown[] = [];
    const worker = vi.fn(async (params: RunWorkerParams): Promise<WorkerResult> => {
      calls.push(params);
      writeFileSync(path.join(params.worktree, 'check.cjs'), 'console.log("No test files found");process.exit(1)');
      return { outcome: 'done', turns: 2, usage: { input: 0, output: 0 }, testOutput: 'ok' };
    });

    await fixture.run({ planReview: { maxRounds: 2 }, worker, eventLog: { record: (e) => recorded.push(e) } });

    expect(calls).toHaveLength(1);
    expect(vi.mocked(reviewDiff)).toHaveBeenCalled();
    expect(recorded).toContainEqual(expect.objectContaining({ kind: 'self_check_result', round: 1, outcome: 'plan_problem' }));
  });
});
