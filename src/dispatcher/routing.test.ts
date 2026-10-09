import { describe, expect, it, vi } from 'vitest';
import { LayaUnreachableError, type LayaAnswer, type LayaDecider, type LayaQuestion } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { LayaConfig } from '../config/types.js';
import { routeIssue } from './routing.js';
import { checkPassFail } from './passfail.js';
import type { LayaDecisionRecord } from './laya-log.js';
import { LiveModeGuard, type LiveDecisions } from './spot-check.js';

const issue = { number: 1, title: 'Fix it', body: 'Please', labels: [] } as unknown as GitHubIssue;
const settings = { url: 'http://127.0.0.1:8790', authoritative: true } as LayaConfig;
const roles = ['worker', 'reviewer'] as const;

function decider(answer: (q: LayaQuestion) => LayaAnswer | Error): LayaDecider {
  return {
    decide: async (q) => {
      const a = answer(q);
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

describe('per-decision-type model in the log', () => {
  const perType = { ...settings, model: 'gemma', models: { routing: 'qwen' } } as LayaConfig;

  it('logs the routing model on a shadow routing decision', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const d = decider(() => ({ kind: 'choice', choice: 'worker', probability: 0.9 }));
    await routeIssue(issue, { decider: d, settings: { ...perType, authoritative: false }, tier: 'silver', roles: [...roles], log });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ role: 'routing', model: 'qwen' }));
  });

  it('logs the default model on a pass/fail decision with no entry of its own', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const d = decider(() => ({ kind: 'noul', probability: 0.9 }));
    await checkPassFail({ issue, diff: 'diff', testOutput: 'ok' }, { decider: d, settings: perType, log });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ role: 'pass_fail', model: 'gemma' }));
  });

  it('tags every question with its decision type', async () => {
    const asked: LayaQuestion[] = [];
    const d = decider((q) => {
      asked.push(q);
      return q.kind === 'choice' ? { kind: 'choice', choice: q.options[0]!, probability: 0.9 } : { kind: 'noul', probability: 0.9 };
    });
    await routeIssue(issue, { decider: d, settings, tier: 'silver', roles: [...roles], log: vi.fn() });
    await checkPassFail({ issue, diff: 'diff', testOutput: 'ok' }, { decider: d, settings, log: vi.fn() });
    expect(asked.map((q) => q.decision)).toEqual(['routing', 'routing', 'pass_fail', 'pass_fail']);
  });
});

describe('routeIssue', () => {
  it('uses the role and tier Laya chose, and logs the decision', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const d = decider((q) => ({ kind: 'choice', choice: q.kind === 'choice' && q.options.includes('gold') ? 'gold' : 'reviewer', probability: 0.9 }));
    const result = await routeIssue(issue, { decider: d, settings, tier: 'silver', roles: [...roles], log });
    expect(result).toEqual({ role: 'reviewer', tier: 'gold', decidedBy: 'laya', fallback: false });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ role: 'routing', fallback: false }));
  });

  it.each([
    ['a malformed reply', new ProviderError('ProviderError', 'Laya reply is malformed')],
    ['a timeout', new ProviderError('ProviderError', 'Laya timed out after 50ms')],
  ])('falls back on %s: today\'s tier, no role, fallback logged', async (_name, error) => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const result = await routeIssue(issue, { decider: decider(() => error), settings, tier: 'silver', roles: [...roles], log });
    expect(result).toEqual({ tier: 'silver', decidedBy: 'claude', fallback: true });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ role: 'routing', fallback: true }));
  });

  it('falls back on a reply of the wrong kind', async () => {
    const result = await routeIssue(issue, {
      decider: decider(() => ({ kind: 'noul', probability: 0.5 })),
      settings,
      tier: 'bronze',
      roles: [...roles],
    });
    expect(result).toMatchObject({ tier: 'bronze', fallback: true });
    expect(result.role).toBeUndefined();
  });

  it('falls back on a choice outside the options', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const d = decider(() => ({ kind: 'choice', choice: 'platinum', probability: 0.9 }));
    const result = await routeIssue(issue, { decider: d, settings, tier: 'silver', roles: [...roles], log });
    expect(result).toEqual({ tier: 'silver', decidedBy: 'claude', fallback: true });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ fallback: true }));
  });

  it("only logs Laya's choice when it is not authoritative", async () => {
    const d = decider((q) => ({ kind: 'choice', choice: q.kind === 'choice' ? (q.options[0] ?? '') : '', probability: 0.9 }));
    const result = await routeIssue(issue, { decider: d, settings: { ...settings, authoritative: false }, tier: 'silver', roles: [...roles] });
    expect(result).toEqual({ tier: 'silver', decidedBy: 'claude', fallback: false });
  });
});

describe('checkPassFail', () => {
  const input = { issue, diff: 'diff --git a/x b/x', testOutput: 'all passed' };

  it('passes when both checks are likely, with a reason', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const result = await checkPassFail(input, { decider: decider(() => ({ kind: 'noul', probability: 0.9 })), settings, log });
    expect(result).toMatchObject({ verdict: 'pass', decidedBy: 'laya', fallback: false });
    expect(result.reason).not.toBe('');
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ role: 'pass_fail', fallback: false }));
  });

  it('fails when the diff is out of scope, with a reason', async () => {
    const d = decider((q) => ({ kind: 'noul', probability: q.question.includes('scope') ? 0.1 : 0.9 }));
    const result = await checkPassFail(input, { decider: d, settings });
    expect(result.verdict).toBe('fail');
    expect(result.reason).toContain('in scope: 0.10');
  });

  it.each([
    ['malformed', new ProviderError('ProviderError', 'Laya reply is malformed')],
    ['timed out', new ProviderError('ProviderError', 'Laya timed out after 50ms')],
  ])('falls back to the Claude review when Laya is %s', async (_name, error) => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const result = await checkPassFail(input, { decider: decider(() => error), settings, log });
    expect(result).toMatchObject({ verdict: 'pass', decidedBy: 'claude', fallback: true });
    expect(result.reason).not.toBe('');
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ role: 'pass_fail', fallback: true }));
  });

  it('skips the green check when there is no test output', async () => {
    const d = decider((q) => ({ kind: 'noul', probability: q.question.includes('test output') ? 0 : 0.9 }));
    const result = await checkPassFail({ ...input, testOutput: '' }, { decider: d, settings });
    expect(result.verdict).toBe('pass');
    expect(result.reason).toContain('no test output');
  });

  it('only logs the verdict when it is not authoritative', async () => {
    const d = decider(() => ({ kind: 'noul', probability: 0.1 }));
    const result = await checkPassFail(input, { decider: d, settings: { ...settings, authoritative: false } });
    expect(result).toMatchObject({ verdict: 'pass', decidedBy: 'claude', fallback: false });
  });
});

describe('routeIssue, live', () => {
  const pick = (q: LayaQuestion): LayaAnswer => ({
    kind: 'choice',
    choice: q.kind === 'choice' && q.options.includes('gold') ? 'gold' : 'reviewer',
    probability: 0.9,
  });
  const neverDrifts = { sample: async () => ({ sampled: false, drifted: false }) };

  function live(cloud: LiveDecisions['cloud'], spotCheck: LiveDecisions['spotCheck'] = neverDrifts): LiveDecisions {
    return { cloud, spotCheck, guard: new LiveModeGuard() };
  }

  it('takes the decision from Laya, not the cloud model, and logs kind, model and spot-check', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const cloud = vi.fn(async () => 'worker');
    const result = await routeIssue(issue, {
      decider: decider(pick),
      settings: { ...settings, authoritative: false, model: 'laya-1' },
      tier: 'silver',
      roles: [...roles],
      log,
      live: live(cloud),
    });
    expect(result).toEqual({ role: 'reviewer', tier: 'gold', decidedBy: 'laya', fallback: false });
    expect(cloud).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'routing', model: 'laya-1', spotChecked: false, mode: 'live', fallback: false }),
    );
  });

  it('falls back to the cloud model when Ollama is unreachable, and logs the fallback', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const cloud = vi.fn(async (_question: string, options: string[]) => (options.includes('gold') ? 'bronze' : 'worker'));
    const result = await routeIssue(issue, {
      decider: decider(() => new ProviderError('ProviderError', 'connect ECONNREFUSED')),
      settings,
      tier: 'silver',
      roles: [...roles],
      log,
      live: live(cloud),
    });
    expect(result).toEqual({ role: 'worker', tier: 'bronze', decidedBy: 'claude', fallback: true });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ role: 'routing', fallback: true, mode: 'live' }));
  });

  it('records invalid_output and still returns the cloud decision when Laya answers outside the options', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const cloud = vi.fn(async (_question: string, options: string[]) => (options.includes('gold') ? 'bronze' : 'worker'));
    const result = await routeIssue(issue, {
      decider: decider((q) => ({ kind: 'choice', choice: q.kind === 'choice' && q.options.includes('gold') ? 'platinum' : 'worker', probability: 0.9 })),
      settings,
      tier: 'silver',
      roles: [...roles],
      log,
      live: live(cloud),
    });
    expect(result).toEqual({ role: 'worker', tier: 'bronze', decidedBy: 'claude', fallback: true });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ fallback: true, fallbackReason: 'invalid_output' }));
  });

  it('records unreachable and other for the matching failures', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const cloud = vi.fn(async () => 'worker');
    const run = (error: Error) =>
      routeIssue(issue, { decider: decider(() => error), settings, tier: 'silver', roles: [...roles], log, live: live(cloud) });
    await run(new LayaUnreachableError('Laya is unreachable at x'));
    await run(new ProviderError('ProviderError', 'Laya returned 500'));
    expect(log.mock.calls.map(([record]) => record.fallbackReason)).toEqual(['unreachable', 'other']);
  });

  it('records spot_check_drift when a spot check drops routing back to shadow', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const drifted = { sample: async () => ({ sampled: true, drifted: true }) };
    await routeIssue(issue, { decider: decider(pick), settings, tier: 'silver', roles: [...roles], log, live: live(async () => 'worker', drifted) });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ fallback: false, fallbackReason: 'spot_check_drift' }));
  });

  it('records a sampled decision as spot-checked', async () => {
    const log = vi.fn<(r: LayaDecisionRecord) => void>();
    const sampled = { sample: async () => ({ sampled: true, drifted: false }) };
    await routeIssue(issue, {
      decider: decider(pick),
      settings,
      tier: 'silver',
      roles: [...roles],
      log,
      live: live(async () => 'worker', sampled),
    });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ spotChecked: true }));
  });

  it('drops routing back to shadow on drift', async () => {
    const drifted = { sample: async () => ({ sampled: true, drifted: true }) };
    const decisions = live(async () => 'worker', drifted);
    await routeIssue(issue, { decider: decider(pick), settings, tier: 'silver', roles: [...roles], live: decisions });
    expect(decisions.guard.isShadowed('routing')).toBe(true);
    expect(decisions.guard.isShadowed('pass_fail')).toBe(false);
  });
});
