/**
 * Tests for triage: the rules always run, Laya is asked when configured, and the
 * `authoritative` flag decides whose answer counts. Laya is a fake decider: no network.
 */

import { describe, expect, it } from 'vitest';
import { testConfig } from '../config/test-config.js';
import type { LayaThresholds } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { LayaAnswer, LayaDecider, LayaQuestion } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import { RuleClassifier } from './classify.js';
import { sizeFromDifficulty, triageIssue } from './triage.js';

const shipped = testConfig();
const rules = shipped.dispatcher.rules!;
const settings = shipped.local.laya!;
const classifier = new RuleClassifier(rules);

function issue(overrides: Partial<GitHubIssue> = {}): GitHubIssue {
  return { number: 1, title: 'Fix the parser', body: 'Parser crashes on empty input', labels: [], state: 'open', ...overrides };
}

/** Answers from fixed values; throws ProviderError when `down` is set. */
class FakeLaya implements LayaDecider {
  readonly questions: LayaQuestion[] = [];

  constructor(
    private readonly difficulty: number,
    private readonly riskProbability: number,
    private readonly down: string | undefined = undefined,
  ) {}

  async decide(question: LayaQuestion): Promise<LayaAnswer> {
    this.questions.push(question);
    if (this.down !== undefined) throw new ProviderError('ProviderError', this.down);
    if (question.kind === 'score') return { kind: 'score', score: this.difficulty, probability: 0.9 };
    if (question.kind === 'noul') return { kind: 'noul', probability: this.riskProbability };
    throw new Error('unexpected question');
  }
}

describe('triageIssue', () => {
  it('uses the rules alone when Laya is not configured', async () => {
    const result = await triageIssue(issue(), { classifier });

    expect(result.decidedBy).toBe('rules');
    expect(result.laya).toEqual({ status: 'not_configured' });
    expect(result.size).toBe(result.rules.size);
    expect(result.risky).toBe(result.rules.risky);
  });

  it('falls back to the rules when Laya is down, and records why', async () => {
    const laya = new FakeLaya(0, 0, 'Laya is unreachable at http://127.0.0.1:8790/v1/systemone');

    const result = await triageIssue(issue({ title: 'Fix auth token refresh' }), {
      classifier,
      laya: { decider: laya, settings: { ...settings, authoritative: true } },
    });

    expect(result.decidedBy).toBe('rules');
    expect(result.size).toBe(result.rules.size);
    expect(result.risky).toBe(result.rules.risky);
    expect(result.risky).toBe(true);
    expect(result.laya).toEqual({
      status: 'unavailable',
      reason: 'Laya is unreachable at http://127.0.0.1:8790/v1/systemone',
      fallbackReason: 'other',
    });
  });

  it('logs Laya answers beside the rules without letting them decide when not authoritative', async () => {
    const laya = new FakeLaya(0.9, 0.95);

    const result = await triageIssue(issue(), {
      classifier,
      laya: { decider: laya, settings: { ...settings, authoritative: false } },
    });

    expect(result.decidedBy).toBe('rules');
    expect(result.size).toBe(result.rules.size);
    expect(result.risky).toBe(result.rules.risky);
    expect(result.laya).toEqual({
      status: 'answered',
      difficulty: { score: 0.9, probability: 0.9 },
      risk: { probability: 0.95 },
    });
  });

  it('lets Laya decide while it is up when authoritative, even where the rules differ', async () => {
    const laya = new FakeLaya(0.9, 0.2);

    const result = await triageIssue(issue({ title: 'Fix auth token refresh' }), {
      classifier,
      laya: { decider: laya, settings: { ...settings, authoritative: true } },
    });

    expect(result.rules.risky).toBe(true);
    expect(result.decidedBy).toBe('laya');
    expect(result.size).toBe('large');
    expect(result.risky).toBe(false);
  });

  it('asks Laya for difficulty (score) and risk (noul) about the ticket text', async () => {
    const laya = new FakeLaya(0.5, 0.5);

    await triageIssue(issue({ title: 'Unique title ZX9', body: 'Unique body QW7' }), {
      classifier,
      laya: { decider: laya, settings },
    });

    expect(laya.questions.map((q) => q.kind).sort()).toEqual(['noul', 'score']);
    for (const question of laya.questions) {
      expect(question.question).toContain('ZX9');
      expect(question.question).toContain('QW7');
    }
  });
});

describe('sizeFromDifficulty', () => {
  const thresholds: LayaThresholds = { small_below: 0.33, large_at_or_above: 0.67, risk_at_or_above: 0.5 };

  it.each([
    [0, 'small'],
    [0.329, 'small'],
    [0.33, 'normal'],
    [0.669, 'normal'],
    [0.67, 'large'],
    [1, 'large'],
  ])('maps difficulty %s to %s', (score, size) => {
    expect(sizeFromDifficulty(score, thresholds)).toBe(size);
  });

  it('marks a ticket risky at exactly the risk threshold when authoritative', async () => {
    const atThreshold = await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0.5, 0.5), settings: { ...settings, authoritative: true } },
    });
    const belowThreshold = await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0.5, 0.49), settings: { ...settings, authoritative: true } },
    });

    expect(atThreshold.risky).toBe(true);
    expect(belowThreshold.risky).toBe(false);
  });
});
