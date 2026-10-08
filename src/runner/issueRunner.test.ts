/**
 * Tests for the issue runner.
 *
 * End-to-end happy path (approve first round, merged), two rejections then
 * approve, full climb to needs_you, risk-flagged starting on the first rung,
 * Bronze never reaching Opus, checks failing, guard stop mid-run. All fakes:
 * no real GitHub, models or network. The worker's test step runs a real
 * allow-listed command (`node` with no script) in a real temp directory.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { testConfig } from '../config/test-config.js';
import { ShadowStore } from '../dispatcher/shadow.js';
import { createTriage } from '../dispatcher/triage.js';
import { FakeGitHub,type FakeGitHubSeed } from '../github/fake.js';
import type { CheckState, GitHubIssue, PullRequestChecksStatus } from '../github/types.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import type { ModelRequest, ModelResponse } from '../providers/types.js';
import { branchForIssue, type CreatedWorktree } from '../git/worktrees.js';
import type { Event } from '../events/types.js';
import type { GenesisConfig } from '../config/types.js';
import { DatabaseSync } from 'node:sqlite';
import { StaffLog } from '../staff/index.js';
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
        const kind = (JSON.parse(String(init?.body)) as { kind: string }).kind;
        return new Response(
          JSON.stringify(kind === 'score' ? { kind: 'score', score: 0.9, probability: 0.9 } : { kind: 'noul', probability: 0.8 }),
          { status: 200 },
        );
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
    expect(urls.every((url) => url.includes('/v1/systemone'))).toBe(true);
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

  it('on the local board, a conflict tells the worker to merge the local main, not GitHub\'s', async () => {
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

    const result = await fixture.run({ checkTimeoutMs: 60_000, localBase: true });

    expect(result.outcome).toBe('merged');
    const prompt = systemPrompt(workerRequests(fixture.provider)[1]);
    expect(prompt).toContain('git merge main');
    expect(prompt).not.toContain('git fetch origin');
    expect(prompt).toContain('npm run inventory:legacy');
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
        return `PLAN ${plans}`;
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
