import { describe, expect, it } from 'vitest';
import { critique, reviewDiff } from './review.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import type { GenesisConfig } from '../config/types.js';

/** Minimal test config. */
function createTestConfig(overrides?: Partial<GenesisConfig>): GenesisConfig {
  const base: GenesisConfig = {
    limits: { claude_max_effort: 'medium' },
    compression: {
      proxy: 'http://127.0.0.1:8787',
      route: 'all',
      output_shaper: false,
      on_proxy_down: 'restart_then_pause',
    },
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
        reviewer: { model: 'sonnet', effort: 'low' },
        max_rung: 'sonnet',
      },
      silver: {
        critic: { model: 'sonnet', effort: 'medium' },
      },
      gold: {
        critic: { model: 'opus', effort: 'medium' },
        reviewer: { model: 'opus', effort: 'medium' },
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
      allowed_commands: ['test', 'lint', 'typecheck', 'build'],
      max_output_bytes: 100000,
    },
    dispatcher: {
      classifier: 'rules',
      rules: { risk_keywords: ['auth'], risk_labels: [], small_keywords: ['typo'] },
    },
    ...overrides,
  };
  return base;
}

describe('reviewDiff', () => {
  it('returns approve verdict', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["Code looks good"]}',
      }),
    ]);

    const verdict = await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      'diff content',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'approve',
      notes: ['Code looks good'],
    });
  });

  it('returns reject verdict with notes', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "reject", "notes": ["Missing error handling", "Performance issue"]}',
      }),
    ]);

    const verdict = await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      'diff content',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'reject',
      notes: ['Missing error handling', 'Performance issue'],
    });
  });

  it('returns reject with risk flags', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "reject", "notes": ["SQL injection risk"], "risk": ["security"]}',
      }),
    ]);

    const verdict = await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      'diff content',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'reject',
      notes: ['SQL injection risk'],
      risk: ['security'],
    });
  });

  it('retries on malformed JSON and returns valid verdict', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: 'This is not JSON at all',
      }),
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["Fixed on retry"]}',
      }),
    ]);

    const verdict = await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      'diff content',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'approve',
      notes: ['Fixed on retry'],
    });
    expect(provider.requests).toHaveLength(2);
  });

  it('rejects with malformed verdict message if both attempts fail', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Not JSON at all',
      }),
      createFakeResponse({
        text: 'Still not JSON',
      }),
    ]);

    const verdict = await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      'diff content',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'reject',
      notes: ['Reviewer returned malformed verdict (invalid JSON after retry)'],
    });
  });

  it('truncates very large diffs', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    const largeDiff = 'x'.repeat(10000);
    await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      largeDiff,
      provider,
      createTestConfig(),
    );

    const request = provider.requests[0];
    expect(request.messages![1].content).toContain('[... diff truncated ...]');
    expect(request.messages![1].content.length).toBeLessThan(largeDiff.length);
  });

  it('uses silver tier critic config by default', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      'diff',
      provider,
      createTestConfig(),
      'silver',
    );

    const request = provider.requests[0];
    expect(request.model).toBe('sonnet');
    expect(request.effort).toBe('medium');
  });

  it('uses bronze tier with sonnet/low', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      'diff',
      provider,
      createTestConfig(),
      'bronze',
    );

    const request = provider.requests[0];
    expect(request.model).toBe('sonnet');
    expect(request.effort).toBe('low');
  });

  it('uses gold tier with opus/medium for reviewer', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    await reviewDiff(
      { number: 1, title: 'Fix bug', body: 'Details', labels: [], state: 'open' },
      'diff',
      provider,
      createTestConfig(),
      'gold',
    );

    const request = provider.requests[0];
    expect(request.model).toBe('opus');
    expect(request.effort).toBe('medium');
  });
});

describe('critique', () => {
  it('returns approve verdict', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["Tests pass", "Meets requirements"]}',
      }),
    ]);

    const verdict = await critique(
      { number: 2, title: 'Add feature', body: 'Should do X', labels: [], state: 'open' },
      'diff content',
      'All tests passed',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'approve',
      notes: ['Tests pass', 'Meets requirements'],
    });
  });

  it('returns reject verdict with notes', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "reject", "notes": ["Test failure: expected 5 got 3", "Not meeting issue requirement X"]}',
      }),
    ]);

    const verdict = await critique(
      { number: 2, title: 'Add feature', body: 'Should do X', labels: [], state: 'open' },
      'diff content',
      'Test failed',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'reject',
      notes: ['Test failure: expected 5 got 3', 'Not meeting issue requirement X'],
    });
  });

  it('retries on malformed JSON and returns valid verdict', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Broken JSON{',
      }),
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["Retry worked"]}',
      }),
    ]);

    const verdict = await critique(
      { number: 2, title: 'Add feature', body: 'Should do X', labels: [], state: 'open' },
      'diff content',
      'Test output',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'approve',
      notes: ['Retry worked'],
    });
    expect(provider.requests).toHaveLength(2);
  });

  it('rejects with malformed verdict message if both attempts fail', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: 'Not JSON',
      }),
      createFakeResponse({
        text: 'Still not JSON',
      }),
    ]);

    const verdict = await critique(
      { number: 2, title: 'Add feature', body: 'Should do X', labels: [], state: 'open' },
      'diff content',
      'Test output',
      provider,
      createTestConfig(),
    );

    expect(verdict).toEqual({
      verdict: 'reject',
      notes: ['Critic returned malformed verdict (invalid JSON after retry)'],
    });
  });

  it('uses silver tier critic config by default', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    await critique(
      { number: 2, title: 'Add feature', body: 'Should do X', labels: [], state: 'open' },
      'diff',
      'test output',
      provider,
      createTestConfig(),
      'silver',
    );

    const request = provider.requests[0];
    expect(request.model).toBe('sonnet');
    expect(request.effort).toBe('medium');
  });

  it('uses bronze tier critic with sonnet/low', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    await critique(
      { number: 2, title: 'Add feature', body: 'Should do X', labels: [], state: 'open' },
      'diff',
      'test output',
      provider,
      createTestConfig(),
      'bronze',
    );

    const request = provider.requests[0];
    expect(request.model).toBe('sonnet');
    expect(request.effort).toBe('low');
  });

  it('uses gold tier critic with opus/medium', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    await critique(
      { number: 2, title: 'Add feature', body: 'Should do X', labels: [], state: 'open' },
      'diff',
      'test output',
      provider,
      createTestConfig(),
      'gold',
    );

    const request = provider.requests[0];
    expect(request.model).toBe('opus');
    expect(request.effort).toBe('medium');
  });

  it('includes issue body and test output in the prompt', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    const issue = {
      number: 2,
      title: 'Add feature',
      body: 'Detailed requirements here',
      labels: [],
      state: 'open' as const,
    };

    await critique(issue, 'diff content', 'test output here', provider, createTestConfig());

    const request = provider.requests[0];
    const prompt = request.messages![1].content;
    expect(prompt).toContain('Detailed requirements here');
    expect(prompt).toContain('test output here');
    expect(prompt).toContain('Add feature');
  });
});
