import { describe, expect, it, vi } from 'vitest';
import type { LayaAnswer, LayaDecider, LayaQuestion } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { LayaConfig } from '../config/types.js';
import { routeIssue } from './routing.js';
import { checkPassFail } from './passfail.js';
import type { LayaDecisionRecord } from './laya-log.js';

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
