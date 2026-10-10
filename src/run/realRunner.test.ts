import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/load.js';
import { testConfig } from '../config/test-config.js';
import type { ModelName } from '../config/types.js';
import { ShadowStore } from '../dispatcher/shadow.js';
import type { Triage } from '../dispatcher/triage.js';
import type { GitHubClient, GitHubIssue } from '../github/types.js';
import type { Notifier } from '../notify/index.js';
import { FakeProvider } from '../providers/fake.js';
import type { IssueWorkspace, RunIssueParams } from '../runner/issueRunner.js';
import { createRealIssueRunner, choosePlanReviewer, choosePlanWriter, chooseWorker, RoutingProvider } from './realRunner.js';
import { layaChatReply } from '../providers/laya-chat-stub.js';

// The runner starts the Laya warm-up; keep these tests off the real Ollama.
vi.mock('../dispatcher/warmup.js', () => ({ startLayaWarmup: () => ({ done: Promise.resolve(), isWarm: () => true }) }));

vi.mock('../roles/agentWorker.js', () => ({
  runAgentWorker: vi.fn(async () => ({ outcome: 'done', turns: 1, usage: { input: 0, output: 0 } })),
  runAgentPlanner: vi.fn(async () => 'the plan'),
}));
vi.mock('../roles/agentPlanReviewer.js', () => ({
  runAgentPlanReviewer: vi.fn(async () => '{"verdict":"approve","notes":[]}'),
}));
vi.mock('../roles/worker.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../roles/worker.js')>()),
  runWorker: vi.fn(async () => ({ outcome: 'done', turns: 2, usage: { input: 0, output: 0 } })),
}));

const { runAgentPlanner, runAgentWorker } = await import('../roles/agentWorker.js');
const { runWorker } = await import('../roles/worker.js');
const { runAgentPlanReviewer } = await import('../roles/agentPlanReviewer.js');

const SHIPPED_CONFIG = fileURLToPath(new URL('../../genesis.config.yaml', import.meta.url));

const issue = { number: 12, title: 'Tiny change', body: '', labels: [] } as unknown as GitHubIssue;
const workerParams = (model: ModelName) => ({ issue, worktree: '/wt', provider: new FakeProvider([]), roleConfig: { model } });

describe('choosePlanWriter', () => {
  const planParams = { system: 'S', prompt: 'P', worktree: '/wt', writer: { model: 'sonnet' as ModelName } };

  it('gives the planner session the configured planner.max_turns', async () => {
    vi.mocked(runAgentPlanner).mockClear();
    await choosePlanWriter(testConfig({ planner: { max_turns: 12 } }))!(planParams);
    expect(runAgentPlanner).toHaveBeenCalledWith(expect.objectContaining({ maxTurns: 12 }));
  });

  it('defaults to 30 turns when planner.max_turns is unset', async () => {
    vi.mocked(runAgentPlanner).mockClear();
    await choosePlanWriter(testConfig())!(planParams);
    expect(runAgentPlanner).toHaveBeenCalledWith(expect.objectContaining({ maxTurns: 30 }));
  });
});

describe('choosePlanReviewer', () => {
  it('reviews in a read-only session on the plan_reviewer model with the subscription', async () => {
    vi.mocked(runAgentPlanReviewer).mockClear();
    const config = testConfig();
    const staff = { line: vi.fn(), progress: vi.fn(), end: vi.fn() };
    const reply = await choosePlanReviewer(config)!({ system: 'S', prompt: 'P', worktree: '/wt', staff });
    expect(reply).toContain('approve');
    expect(runAgentPlanReviewer).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree: '/wt',
        system: 'S',
        prompt: 'P',
        staff,
        roleConfig: config.roles.plan_reviewer ?? config.roles.reviewer,
        config: expect.objectContaining({ proxyUrl: config.compression.proxy, auth: 'subscription' }),
      }),
    );
  });

  it('keeps the single-call reviewer for api_key auth and non-Claude reviewers', () => {
    expect(choosePlanReviewer(testConfig({ claude_auth: 'api_key' }))).toBeUndefined();
    const config = testConfig();
    const local = (Object.keys(config.models) as ModelName[]).find((key) => config.models[key]?.provider !== 'claude')!;
    config.roles.plan_reviewer = { model: local };
    expect(choosePlanReviewer(config)).toBeUndefined();
  });
});

describe('chooseWorker', () => {
  it('runs Claude rounds on the Agent SDK worker when auth is subscription', async () => {
    const config = testConfig();
    await chooseWorker(config)(workerParams('haiku'));
    expect(runAgentWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree: '/wt',
        config: expect.objectContaining({ proxyUrl: config.compression.proxy, auth: 'subscription' }),
      }),
    );
  });

  it('runs non-Claude rounds on the tool-loop worker', async () => {
    vi.mocked(runAgentWorker).mockClear();
    await chooseWorker(testConfig())(workerParams('muse'));
    expect(runWorker).toHaveBeenCalled();
    expect(runAgentWorker).not.toHaveBeenCalled();
  });

  it('uses the tool-loop worker for Claude when auth is api_key', async () => {
    vi.mocked(runAgentWorker).mockClear();
    vi.mocked(runWorker).mockClear();
    await chooseWorker(testConfig({ claude_auth: 'api_key' }))(workerParams('sonnet'));
    expect(runWorker).toHaveBeenCalled();
    expect(runAgentWorker).not.toHaveBeenCalled();
  });
});

describe('RoutingProvider', () => {
  it('fails clearly for an unknown model key', () => {
    const provider = new RoutingProvider(testConfig(), {});
    expect(() => provider.complete({ model: 'nope', prompt: 'x' })).toThrow(/Unknown model "nope"/);
  });

  it('builds each model key once and routes to its backend', async () => {
    const fake = new FakeProvider([{ text: 'a' }, { text: 'b' }] as never);
    const provider = new RoutingProvider(testConfig(), { claude: fake });
    await provider.complete({ model: 'sonnet', prompt: 'x' });
    await provider.complete({ model: 'sonnet', prompt: 'y' });
    expect(fake.requests).toHaveLength(2);
  });
});

describe('createRealIssueRunner', () => {
  const github = { removeLabel: vi.fn(async () => {}) } as unknown as GitHubClient;
  const notifier: Notifier = { send: vi.fn(async () => {}) };
  const workspace = {} as IssueWorkspace;

  it('passes the worker, test command, stop signal and pause guard to runIssue', async () => {
    const run = vi.fn<(p: RunIssueParams) => Promise<{ outcome: 'merged'; prNumber: number; message: string }>>(async () => ({ outcome: 'merged', prNumber: 5, message: 'ok' }));
    const worker = vi.fn();
    let paused = false;
    const runner = createRealIssueRunner({
      config: testConfig(),
      github,
      notifier,
      factoryId: 'default',
      repoRoot: '.',
      shouldPause: () => paused,
      workspace,
      provider: new FakeProvider([]),
      worker,
      run,
    });
    const signal = new AbortController().signal;

    expect(await runner.run(issue, signal)).toBe('success');
    const params = run.mock.calls[0]![0];
    expect(params).toMatchObject({ issue, testCommand: 'verify', stop: signal, worker, worktreeManager: workspace });
    expect(await params.guard!()).toBe(false);
    paused = true;
    expect(await params.guard!()).toBe(true);
  });

  it('records activity from worker messages and pause checks, and forgets it when the run ends', async () => {
    const activity = new Map<number, number>();
    const seen: Array<number | undefined> = [];
    const worker = vi.fn(async (p: { onActivity?: () => void }) => {
      activity.clear();
      p.onActivity?.();
      seen.push(activity.get(issue.number));
      return { outcome: 'done' as const, turns: 1, usage: { input: 0, output: 0 } };
    });
    const run = vi.fn(async (params: RunIssueParams) => {
      seen.push(activity.get(issue.number)); // set when the run starts
      activity.clear();
      await params.guard!();
      seen.push(activity.get(issue.number));
      await params.worker!({} as never);
      return { outcome: 'merged' as const, prNumber: 5, message: 'ok' };
    });
    const runner = createRealIssueRunner({
      config: testConfig(), github, notifier, factoryId: 'default', repoRoot: '.', shouldPause: () => false,
      workspace, provider: new FakeProvider([]), worker: worker as never, run, activity,
    });

    await runner.run(issue, new AbortController().signal);

    expect(seen).toHaveLength(3);
    expect(seen.every((at) => typeof at === 'number')).toBe(true);
    expect(activity.has(issue.number)).toBe(false);
  });

  it('warns when the main checkout has left main after an issue', async () => {
    const send = vi.fn(async () => {});
    const run = vi.fn(async () => ({ outcome: 'merged' as const, prNumber: 5, message: 'ok' }));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const runner = createRealIssueRunner({
      config: testConfig(), github, notifier: { send }, factoryId: 'default', repoRoot: '.', shouldPause: () => false,
      workspace, provider: new FakeProvider([]), worker: vi.fn(), run, mainBranch: async () => 'genesis/issue-161',
    });

    await runner.run(issue, new AbortController().signal);

    expect(errors).toHaveBeenCalledWith(expect.stringContaining('genesis/issue-161'));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'needs_you', reason: 'main-checkout-moved' }));
    errors.mockRestore();
  });

  it('reports anything but a merge as a failure', async () => {
    for (const outcome of ['needs_you', 'stopped', 'error'] as const) {
      const run = vi.fn(async () => ({ outcome, message: outcome }));
      const runner = createRealIssueRunner({
        config: testConfig(), github, notifier, factoryId: 'default', repoRoot: '.', shouldPause: () => false,
        workspace, provider: new FakeProvider([]), worker: vi.fn(), run,
      });
      expect(await runner.run(issue, new AbortController().signal)).toBe('failure');
    }
  });

  it('clears in-progress labels when a run errors or stops', async () => {
    const removeLabel = vi.fn(async () => {});
    const gh = { removeLabel } as unknown as GitHubClient;
    for (const outcome of ['error', 'stopped'] as const) {
      removeLabel.mockClear();
      const runner = createRealIssueRunner({
        config: testConfig(), github: gh, notifier, factoryId: 'default', repoRoot: '.', shouldPause: () => false,
        workspace, provider: new FakeProvider([]), worker: vi.fn(), run: vi.fn(async () => ({ outcome, message: outcome })),
      });
      await runner.run(issue, new AbortController().signal);
      expect(removeLabel.mock.calls.map((c) => (c as unknown as [number, string])[1]).sort()).toEqual(
        ['genesis:approved', 'genesis:critic', 'genesis:plan-review', 'genesis:planning', 'genesis:qa', 'genesis:review', 'genesis:working'],
      );
    }
  });

  it('sends needs-you messages for the issue being run', async () => {
    const run = vi.fn(async (p: RunIssueParams) => {
      await p.notify!('stuck after Opus', 'ladder-exhausted');
      return { outcome: 'needs_you' as const, message: 'x' };
    });
    const runner = createRealIssueRunner({
      config: testConfig(), github, notifier, factoryId: 'default', repoRoot: '.', shouldPause: () => false,
      workspace, provider: new FakeProvider([]), worker: vi.fn(), run,
    });
    await runner.run(issue, new AbortController().signal);
    expect(notifier.send).toHaveBeenCalledWith({ type: 'needs_you', factory: 'default', issue: 12, summary: 'stuck after Opus', reason: 'ladder-exhausted' });
  });

  it('sends one board needs-you event when live Laya triage drifts back to shadow', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-drift-'));
    const shadowDbPath = join(dir, 'laya-shadow.db');
    const store = new ShadowStore(shadowDbPath);
    for (let i = 0; i < 10; i++) {
      store.save({
        kind: 'triage', ticketId: 1000 + i, layaSize: 'small', layaRisky: false, layaLatencyMs: 10,
        cloudSize: 'small', cloudRisky: false, cloudLatencyMs: 10, cloudStatus: 'answered', agreed: true,
      });
    }
    store.close();
    const configPath = join(dir, 'genesis.config.yaml');
    writeFileSync(configPath, readFileSync(SHIPPED_CONFIG, 'utf8').replace(/triage_mode: shadow/, 'triage_mode: live'));

    // Laya says large and risky; the cloud says trivial and safe, so every sample disagrees.
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const target = String(url);
        if (target.endsWith('/api/tags')) return json({ models: [] });
        if (target.endsWith('/v1/messages')) return json({ content: [{ type: 'text', text: '{"score": 0.1, "risky": false}' }] });
        if (!target.endsWith('/api/chat')) throw new Error(`unexpected fetch to ${target}`);
        return layaChatReply(init, { score: 0.9, scoreProbability: 0.9, noulProbability: 0.8 });
      }),
    );
    const config = testConfig();
    config.local.laya = {
      ...config.local.laya!,
      triage_mode: 'live',
      authoritative: false,
      shadow: false,
      live_min_agreement: 0.9,
      live_min_samples: 5,
      live_sample_rate: 1,
      live_drift_window: 4,
      live_drift_min_agreement: 0.75,
      thresholds: { small_below: 0.3, large_at_or_above: 0.7, risk_at_or_above: 0.5 },
    };
    const send = vi.fn(async () => {});
    const run = vi.fn(async (p: RunIssueParams) => {
      for (let i = 1; i <= 6; i++) await p.triage!({ ...issue, number: i });
      await (p.triage as Triage).drift!.idle();
      return { outcome: 'merged' as const, prNumber: 5, message: 'ok' };
    });
    const runner = createRealIssueRunner({
      config, github, notifier: { send }, factoryId: 'default', repoRoot: '.', shouldPause: () => false,
      workspace, provider: new FakeProvider([]), worker: vi.fn(), run, mainBranch: async () => 'main',
      configPath, shadowDbPath,
    });

    try {
      await runner.run(issue, new AbortController().signal);
    } finally {
      vi.unstubAllGlobals();
    }

    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('shadow');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: 'needs_you', factory: 'default', summary: expect.stringContaining('0.0%'), reason: 'drift' });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ summary: expect.stringContaining('75.0%') }));
  });
});

describe('Headroom mode test', () => {
  it('sends the arm\'s tickets through the token-mode proxy and the rest through the normal one', async () => {
    const { headroomArm } = await import('./realRunner.js');
    const config = testConfig({ experiments: { headroom_token_mode: { enabled: true, proxy: 'http://127.0.0.1:8789', arm: 'odd' } } });
    expect(headroomArm(config, 301)).toEqual({ arm: 'token', proxyUrl: 'http://127.0.0.1:8789' });
    expect(headroomArm(config, 302)).toEqual({ arm: 'cache', proxyUrl: config.compression.proxy });
    const off = testConfig({ experiments: { headroom_token_mode: { enabled: false, proxy: 'http://127.0.0.1:8789', arm: 'odd' } } });
    expect(headroomArm(off, 301).arm).toBe('cache');
  });

  it('checks the test proxy is alive before using it', async () => {
    const { proxyAlive } = await import('./realRunner.js');
    const up = (async () => new Response('ok')) as unknown as typeof fetch;
    const down = (async () => {
      throw new Error('refused');
    }) as unknown as typeof fetch;
    expect(await proxyAlive('http://127.0.0.1:8789', up)).toBe(true);
    expect(await proxyAlive('http://127.0.0.1:8789', down)).toBe(false);
  });
});
