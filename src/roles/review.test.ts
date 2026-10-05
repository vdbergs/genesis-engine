import { describe, expect, it } from 'vitest';
import { critique, MAX_DIFF_LENGTH, reviewDiff } from './review.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import type { GenesisConfig } from '../config/types.js';
import { testConfig } from '../config/test-config.js';

/** Shipped config with per-test overrides (see src/config/test-config.ts). */
function createTestConfig(overrides?: Partial<GenesisConfig>): GenesisConfig {
  return testConfig(overrides);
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

  it('sends a typical 1,000-line diff whole, with the issue body (#95, #113)', async () => {
    const provider = new FakeProvider([createFakeResponse({ text: '{"verdict": "approve", "notes": ["OK"]}' })]);
    const diff = Array.from({ length: 1000 }, (_, i) => `+ line ${i} of a realistic change with some code in it`).join('\n');
    await reviewDiff(
      { number: 1, title: 'Wire it', body: 'Acceptance: the scheduler runs', labels: [], state: 'open' },
      diff,
      provider,
      createTestConfig(),
    );
    const content = provider.requests[0].messages![1].content;
    expect(content).toContain('+ line 999 of a realistic change');
    expect(content).not.toContain('[... diff truncated ...]');
    expect(content).toContain('Acceptance: the scheduler runs');
  });

  it('truncates very large diffs', async () => {
    const provider = new FakeProvider([
      createFakeResponse({
        text: '{"verdict": "approve", "notes": ["OK"]}',
      }),
    ]);

    const largeDiff = 'x'.repeat(MAX_DIFF_LENGTH + 1000);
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
