/**
 * Tests for the QA report formatter.
 *
 * No network access: uses FakeProvider for model calls.
 */
import { describe, expect, it } from 'vitest';
import { createFakeResponse, FakeProvider } from '../providers/fake.js';
import { ProviderError } from '../providers/types.js';
import {
  formatQaReport,
  type QaReportInput,
  truncateToWords,
} from './qaReport.js';

function createTestInput(): QaReportInput {
  return {
    issue: {
      title: 'Fix login flow',
      body: 'Users cannot log in with OAuth',
    },
    reviewerVerdict: {
      passed: true,
      notes: 'Code quality looks good',
    },
    criticVerdict: {
      passed: false,
      notes: 'Tests fail on Windows',
    },
    testSummary: {
      passed: 15,
      failed: 2,
      firstFailure: 'test/auth.test.ts:42 - timeout on Windows platform',
    },
    escalationRung: {
      kind: 'model',
      model: 'sonnet',
    },
  };
}

describe('formatQaReport', () => {
  it('calls the model with the qa_report role', async () => {
    const fake = new FakeProvider([
      createFakeResponse({ text: 'QA Report: All checks passed.' }),
    ]);
    await formatQaReport(createTestInput(), fake, {
      model: 'haiku',
    });
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.model).toBe('haiku');
  });

  it('formats the input as a user prompt', async () => {
    const fake = new FakeProvider([
      createFakeResponse({ text: 'QA Report' }),
    ]);
    const input = createTestInput();
    await formatQaReport(input, fake, { model: 'haiku' });
    const userMsg = fake.requests[0]?.messages?.find((m) => m.role === 'user');
    expect(userMsg?.content).toContain(input.issue.title);
    expect(userMsg?.content).toContain('Approved');
    expect(userMsg?.content).toContain('Rejected');
    expect(userMsg?.content).toContain('15 passed, 2 failed');
  });

  it('returns the model response truncated to ~300 words', async () => {
    const longText = Array(400)
      .fill('word')
      .join(' ');
    const fake = new FakeProvider([
      createFakeResponse({ text: longText }),
    ]);
    const result = await formatQaReport(createTestInput(), fake, {
      model: 'haiku',
    });
    const wordCount = result.split(/\s+/).length;
    expect(wordCount).toBeLessThanOrEqual(301);
    expect(result).toContain('…');
  });

  it('falls back to a plain template when the provider errors', async () => {
    const fake = new FakeProvider([
      new ProviderError('ProviderError', 'Service unavailable'),
    ]);
    const result = await formatQaReport(createTestInput(), fake, {
      model: 'haiku',
    });
    expect(result).toContain('QA Report');
    expect(result).toContain('Fix login flow');
    expect(result).toContain('✅ Approved');
    expect(result).toContain('❌ Rejected');
    expect(result).toContain('15 passed, 2 failed');
  });

  it('includes verdict notes in the fallback template', async () => {
    const fake = new FakeProvider([
      new ProviderError('ProxyUnavailable', 'Headroom is down'),
    ]);
    const input = createTestInput();
    input.reviewerVerdict.notes = 'Great refactoring!';
    input.criticVerdict.notes = 'Windows timeout needs investigation';
    const result = await formatQaReport(input, fake, { model: 'haiku' });
    expect(result).toContain('Great refactoring!');
    expect(result).toContain('Windows timeout needs investigation');
  });

  it('marks escalation to needs_you in the fallback template', async () => {
    const fake = new FakeProvider([
      new ProviderError('ProviderError', 'Failed'),
    ]);
    const input = createTestInput();
    input.escalationRung = { kind: 'needs_you' };
    const result = await formatQaReport(input, fake, { model: 'haiku' });
    expect(result).toContain('human review');
  });

  it('includes first failure in the fallback template when tests fail', async () => {
    const fake = new FakeProvider([
      new ProviderError('ProviderError', 'Failed'),
    ]);
    const input = createTestInput();
    input.testSummary.firstFailure = 'assertion error at line 42';
    const result = await formatQaReport(input, fake, { model: 'haiku' });
    expect(result).toContain('assertion error at line 42');
  });

  it('handles missing optional fields gracefully', async () => {
    const fake = new FakeProvider([
      createFakeResponse({ text: 'OK' }),
    ]);
    const input: QaReportInput = {
      issue: { title: 'Test', body: '' },
      reviewerVerdict: { passed: true },
      criticVerdict: { passed: true },
      testSummary: { passed: 10, failed: 0 },
      escalationRung: { kind: 'model' },
    };
    const result = await formatQaReport(input, fake, { model: 'haiku' });
    expect(result).toBeTruthy();
    expect(result).toContain('OK');
  });
});

describe('truncateToWords', () => {
  it('does not modify text shorter than the limit', () => {
    const text = 'This is a short text with few words.';
    const result = truncateToWords(text, 50);
    expect(result).toBe(text);
  });

  it('truncates to the word limit', () => {
    const text = Array(200)
      .fill('word')
      .join(' ');
    const result = truncateToWords(text, 50);
    const wordCount = result.split(/\s+/).length;
    expect(wordCount).toBe(50);
  });

  it('appends an ellipsis when truncating', () => {
    const text = 'word '.repeat(100);
    const result = truncateToWords(text, 10);
    expect(result).toMatch(/…$/);
    expect(result.split(/\s+/).length).toBe(10);
  });

  it('handles whitespace variations correctly', () => {
    const text = 'word  \n  word\t\tword word';
    const result = truncateToWords(text, 2);
    expect(result.split(/\s+/).length).toBe(2);
  });
});
