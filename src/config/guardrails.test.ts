/* eslint-disable @typescript-eslint/no-explicit-any -- tests poke at a loose copy of the config */
import { describe, expect, it } from 'vitest';
import { checkGuardrails } from './guardrails.js';
import { testConfig } from './test-config.js';

function doc(mutate: (c: Record<string, any>) => void = () => {}): Record<string, unknown> {
  const config = structuredClone(testConfig()) as unknown as Record<string, any>;
  mutate(config);
  return config;
}

const paths = (d: Record<string, unknown>, opts = {}): string[] =>
  checkGuardrails(d, opts).map((v) => v.path);

describe('checkGuardrails', () => {
  it('allows the shipped config', () => {
    expect(checkGuardrails(doc())).toEqual([]);
  });

  it('refuses effort above medium on roles, rungs and tier slots', () => {
    const d = doc((c) => {
      c.roles.worker.effort = 'high';
      c.escalation[1].effort = 'max';
      c.tiers.gold.critic.effort = 'xhigh';
    });
    expect(paths(d)).toEqual([
      'roles.worker.effort',
      'escalation.1.effort',
      'tiers.gold.critic.effort',
    ]);
  });

  it('refuses a Bronze ladder that reaches Opus', () => {
    expect(paths(doc((c) => (c.tiers.bronze.max_rung = 'opus')))).toContain('tiers.bronze.max_rung');
    // No cap at all: the full ladder reaches Opus.
    expect(paths(doc((c) => delete c.tiers.bronze.max_rung))).toContain('tiers.bronze.max_rung');
    expect(paths(doc((c) => (c.tiers.bronze.start_rung = 'opus')))).toContain('tiers.bronze.max_rung');
  });

  it('refuses Opus as a Bronze reviewer or critic, but allows it for Gold', () => {
    const d = doc((c) => (c.tiers.bronze.reviewer.model = 'opus'));
    expect(paths(d)).toEqual(['tiers.bronze.reviewer.model']);
    expect(paths(doc((c) => (c.tiers.gold.reviewer.model = 'opus')))).toEqual([]);
  });

  it('treats any model whose id contains opus as Opus', () => {
    const d = doc((c) => {
      c.models.big = { provider: 'claude', id: 'claude-opus-9', };
      c.tiers.bronze.max_rung = 'big';
    });
    expect(paths(d)).toContain('tiers.bronze.max_rung');
  });

  it('refuses model IDs outside the models section', () => {
    const d = doc((c) => {
      c.roles.worker.model = 'claude-opus-5-5';
      c.tiers.silver.critic.model = 'qwen3.5:9b';
    });
    expect(paths(d)).toEqual(['roles.worker.model', 'tiers.silver.critic.model']);
    // A plain key is fine here; an unknown key is the loader's job to report.
    expect(paths(doc((c) => (c.roles.worker.model = 'nonesuch')))).toEqual([]);
  });

  it('refuses a weekly limit above 50% without an explicit raise', () => {
    const d = doc((c) => (c.usage.weekly_limit_default = 0.7));
    expect(paths(d)).toEqual(['usage.weekly_limit_default']);
    expect(paths(d, { explicitRaise: true })).toEqual([]);
  });

  it('refuses a weekly limit above 99% even with an explicit raise', () => {
    const d = doc((c) => (c.usage.weekly_limit_default = 1));
    expect(paths(d, { explicitRaise: true })).toEqual(['usage.weekly_limit_default']);
  });

  it('refuses a 5-hour pause above 80% without an explicit raise', () => {
    const d = doc((c) => (c.usage.five_hour_pause = 0.9));
    expect(paths(d)).toEqual(['usage.five_hour_pause']);
    expect(paths(d, { explicitRaise: true })).toEqual([]);
  });
});
