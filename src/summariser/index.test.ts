import { describe, expect, it } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { createFakeResponse, FakeProvider } from '../providers/fake.js';
import { ProviderError } from '../providers/types.js';
import {
  AgentSummariser,
  cleanSummaryText,
  cleanTerminalOutput,
  NO_SUMMARY_TEXT,
  tailBytes,
  type SummariseInput,
  type SummaryUpdate,
} from './index.js';

const role = testConfig().roles.summariser;

function setup(options: { minIntervalMs?: number; maxInputBytes?: number } = {}) {
  const provider = new FakeProvider();
  const updates: SummaryUpdate[] = [];
  const clock = { now: 1_000_000 };
  const summariser = new AgentSummariser({
    provider,
    role,
    now: () => clock.now,
    onSummary: (u) => updates.push(u),
    ...options,
  });
  return { provider, updates, clock, summariser };
}

const input = (output: string): SummariseInput => ({
  factory: 'owner/repo',
  agentId: 'worker-1',
  issue: 42,
  output,
});

const reply = (text: string) => createFakeResponse({ text });

describe('AgentSummariser', () => {
  it('uses the configured summariser model and returns the summary', async () => {
    const { provider, summariser, updates } = setup();
    provider.enqueue(reply('Running the tests for issue 42.'));
    const summary = await summariser.summarise(input('npm test\n 3 passed'));
    expect(summary).toEqual({ text: 'Running the tests for issue 42.', updatedAt: 1_000_000 });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]!.model).toBe(role.model);
    expect(summariser.get('worker-1')).toEqual(summary);
    expect(updates).toEqual([{ factory: 'owner/repo', agentId: 'worker-1', issue: 42, summary }]);
  });

  it('does not call the model again when no new output has arrived', async () => {
    const { provider, summariser, clock } = setup({ minIntervalMs: 0 });
    provider.enqueue(reply('Fixing a type error.'));
    await summariser.summarise(input('error TS2322'));
    clock.now += 120_000;
    const again = await summariser.summarise(input('error TS2322'));
    expect(again.text).toBe('Fixing a type error.');
    expect(provider.requests).toHaveLength(1);
  });

  it('throttles to one call per interval per agent, then refreshes on new output', async () => {
    const { provider, summariser, clock } = setup();
    provider.enqueue(reply('First.'));
    provider.enqueue(reply('Second.'));
    await summariser.summarise(input('a'));
    clock.now += 10_000;
    expect((await summariser.summarise(input('a\nb'))).text).toBe('First.');
    expect(provider.requests).toHaveLength(1);
    clock.now += 25_000;
    expect((await summariser.summarise(input('a\nb'))).text).toBe('Second.');
    expect(provider.requests).toHaveLength(2);
  });

  it('keeps agents independent and shares one call between concurrent requests', async () => {
    const { provider, summariser } = setup();
    provider.enqueue(reply('Worker summary.'));
    provider.enqueue(reply('Reviewer summary.'));
    const [a1, a2, b] = await Promise.all([
      summariser.summarise(input('one')),
      summariser.summarise(input('one more')),
      summariser.summarise({ ...input('two'), agentId: 'reviewer-1' }),
    ]);
    expect(a1).toBe(a2);
    expect(b.text).toBe('Reviewer summary.');
    expect(provider.requests).toHaveLength(2);
  });

  it('falls back to "No summary available" when the model fails and nothing is cached', async () => {
    const { provider, summariser } = setup();
    provider.enqueue(new ProviderError('ProxyUnavailable', 'proxy down'));
    const summary = await summariser.summarise(input('output'));
    expect(summary.text).toBe(NO_SUMMARY_TEXT);
    expect(summariser.get('worker-1')).toBeUndefined();
  });

  it('keeps the last summary when a later call fails, and does not retry inside the window', async () => {
    const { provider, summariser, clock, updates } = setup();
    provider.enqueue(reply('Writing code.'));
    provider.enqueue(new ProviderError('ProviderError', 'boom'));
    await summariser.summarise(input('a'));
    clock.now += 31_000;
    expect((await summariser.summarise(input('a\nb'))).text).toBe('Writing code.');
    clock.now += 5_000;
    expect((await summariser.summarise(input('a\nb\nc'))).text).toBe('Writing code.');
    expect(provider.requests).toHaveLength(2);
    expect(updates).toHaveLength(1);
  });

  it('never throws, even if the provider throws a non-provider error or the listener does', async () => {
    const throwing = new AgentSummariser({
      provider: { complete: () => Promise.reject(new TypeError('weird')) },
      role,
    });
    await expect(throwing.summarise(input('x'))).resolves.toMatchObject({ text: NO_SUMMARY_TEXT });

    const { provider, clock } = setup();
    const noisy = new AgentSummariser({
      provider,
      role,
      now: () => clock.now,
      onSummary: () => {
        throw new Error('listener bug');
      },
    });
    provider.enqueue(reply('Fine.'));
    await expect(noisy.summarise(input('x'))).resolves.toMatchObject({ text: 'Fine.' });
  });

  it('emits an update only when the summary text changes', async () => {
    const { provider, summariser, clock, updates } = setup();
    provider.enqueueMany([reply('Same.'), reply('Same.'), reply('Different.')]);
    for (const out of ['a', 'ab', 'abc']) {
      await summariser.summarise(input(out));
      clock.now += 31_000;
    }
    expect(updates.map((u) => u.summary.text)).toEqual(['Same.', 'Different.']);
  });

  it('bounds the input sent to the model to the tail of the output', async () => {
    const { provider, summariser } = setup({ maxInputBytes: 100 });
    provider.enqueue(reply('Busy.'));
    await summariser.summarise(input(`HEAD-MARKER${'x'.repeat(10_000)}TAIL-MARKER`));
    const sent = provider.requests[0]!.messages!.map((m) => m.content).join('\n');
    expect(sent).toContain('TAIL-MARKER');
    expect(sent).not.toContain('HEAD-MARKER');
    expect(sent.length).toBeLessThan(1_000);
  });

  it('does not call the model for empty output', async () => {
    const { provider, summariser } = setup();
    const summary = await summariser.summarise(input('  \u001b[0m \n'));
    expect(summary.text).toBe(NO_SUMMARY_TEXT);
    expect(provider.requests).toHaveLength(0);
  });
});

describe('cleaning helpers', () => {
  it('tailBytes keeps short text and never tears a multi-byte character', () => {
    expect(tailBytes('hello', 100)).toBe('hello');
    const tail = tailBytes('€'.repeat(50), 10);
    expect(new TextEncoder().encode(tail).length).toBeLessThanOrEqual(10);
    expect(tail).toMatch(/^€+$/);
  });

  it('cleanTerminalOutput strips colour codes and progress redraws', () => {
    const raw = '\u001b[32mPASS\u001b[0m  a.test.ts\r\n10%\r50%\r100%\ndone\u0007';
    expect(cleanTerminalOutput(raw)).toBe('PASS  a.test.ts\n100%\ndone');
  });

  it('cleanSummaryText drops reasoning blocks, markdown and overlong replies', () => {
    expect(cleanSummaryText('<think>hmm</think>\n**Running** `tests`.\n')).toBe('Running tests.');
    const long = cleanSummaryText('word '.repeat(500));
    expect(long.length).toBeLessThanOrEqual(400);
    expect(long.endsWith('…')).toBe(true);
  });
});
