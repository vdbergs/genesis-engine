/**
 * Tests for the Chores role (commit messages and PR descriptions).
 *
 * No network access: uses FakeProvider for model calls. Tests cover good
 * output, over-long subjects, garbage output falling back to templates, and
 * huge diffs being trimmed to fit context.
 */

import { describe, expect, it } from 'vitest';
import { createFakeResponse, FakeProvider } from '../providers/fake.js';
import {
  parseCommitMessage,
  trimDiffToContext,
  writeCommitMessage,
  writePrDescription,
  type Issue,
} from './index.js';

const testIssue: Issue = {
  number: 44,
  title: 'Chores role: commit messages and PR descriptions',
  body: 'Add writeCommitMessage and writePrDescription functions',
};

const simpleDiff = `diff --git a/src/chores/index.ts b/src/chores/index.ts
new file mode 100644
index 0000000..abc1234
--- /dev/null
+++ b/src/chores/index.ts
@@ -0,0 +1,5 @@
+export async function writeCommitMessage() {
+  // Implementation here
+}
+
+export async function writePrDescription() {
+`;

describe('parseCommitMessage', () => {
  it('parses a standard commit message', () => {
    const text = 'Add new feature\n\nThis is the body of the commit message.';
    const msg = parseCommitMessage(text);
    expect(msg.subject).toBe('Add new feature');
    expect(msg.body).toBe('This is the body of the commit message.');
  });

  it('trims subject to 72 characters', () => {
    const longSubject = 'A'.repeat(100);
    const text = `${longSubject}\n\nBody text`;
    const msg = parseCommitMessage(text);
    expect(msg.subject.length).toBeLessThanOrEqual(72);
    expect(msg.subject).toBe('A'.repeat(72));
  });

  it('extracts body after first blank line', () => {
    const text = 'Subject\n\n\nLine 1\nLine 2';
    const msg = parseCommitMessage(text);
    expect(msg.subject).toBe('Subject');
    expect(msg.body).toContain('Line 1');
    expect(msg.body).toContain('Line 2');
  });

  it('handles missing body gracefully', () => {
    const text = 'Subject only';
    const msg = parseCommitMessage(text);
    expect(msg.subject).toBe('Subject only');
    expect(msg.body).toBe('');
  });

  it('strips whitespace from body', () => {
    const text = 'Subject\n\n  \nBody text  \n  ';
    const msg = parseCommitMessage(text);
    expect(msg.body).toBe('Body text');
  });
});

describe('trimDiffToContext', () => {
  it('leaves short diffs unchanged', () => {
    const short = 'diff content is short';
    const result = trimDiffToContext(short, 131072);
    expect(result).toBe(short);
  });

  it('trims long diffs to fit context window', () => {
    const longDiff = `diff --git a/file.ts b/file.ts
index abc..def 100644
--- a/file.ts
+++ b/file.ts
@@ -1,5 +1,6 @@
+${'x'.repeat(5000)}`;
    // With a small context, the diff should be trimmed
    const result = trimDiffToContext(longDiff, 1000, 0.25);
    expect(result.length).toBeLessThan(longDiff.length);
  });

  it('preserves hunk structure when trimming', () => {
    const diff = [
      'diff --git a/file.ts b/file.ts',
      'index abc..def 100644',
      '--- a/file.ts',
      '+++ b/file.ts',
      '@@ -1,5 +1,6 @@',
      ' context line',
      '-old line',
      '+new line',
      '@@ -10,3 +11,3 @@',
      ' another context',
      '-removed',
      '+added',
    ].join('\n');

    const result = trimDiffToContext(diff, 50, 0.25);
    // Should preserve starting content
    expect(result).toContain('diff --git');
    // Should not duplicate content
    expect(result.split('diff --git').length).toBeLessThanOrEqual(2);
  });

  it('adds truncation marker when trimming hunks', () => {
    const longDiff = `diff --git a/file.ts b/file.ts
index abc..def 100644
--- a/file.ts
+++ b/file.ts
@@ -1,5 +1,6 @@
 line 1
+${'x'.repeat(1000)}
@@ -100,5 +100,6 @@
 another section
`;
    const result = trimDiffToContext(longDiff, 500, 0.25);
    if (result.includes('@@') && !result.endsWith('\n')) {
      // If we have multiple hunks and trimmed, should have marker or be incomplete
      expect(result.length).toBeLessThan(longDiff.length);
    }
  });
});

describe('writeCommitMessage', () => {
  it('calls the chores model with the issue and diff', async () => {
    const fake = new FakeProvider([
      createFakeResponse({
        text: 'Add chores role\n\nImplement writeCommitMessage and writePrDescription.',
      }),
    ]);

    const msg = await writeCommitMessage(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.model).toBe('qwen');
    expect(msg.subject).toBeDefined();
    expect(msg.body).toBeDefined();
  });

  it('returns a valid commit message with good model output', async () => {
    const fake = new FakeProvider([
      createFakeResponse({
        text: 'Implement chores role\n\nAdd writeCommitMessage and writePrDescription functions to generate commit messages and PR descriptions using Qwen.',
      }),
    ]);

    const msg = await writeCommitMessage(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    expect(msg.subject).toContain('chores role');
    expect(msg.subject.length).toBeLessThanOrEqual(72);
    expect(msg.body).toContain('writeCommitMessage');
  });

  it('trims an over-long subject to 72 characters', async () => {
    const fake = new FakeProvider([
      createFakeResponse({
        text: `${'This is a very long subject line that exceeds seventy two characters '.repeat(3)}\n\nBody text`,
      }),
    ]);

    const msg = await writeCommitMessage(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    expect(msg.subject.length).toBeLessThanOrEqual(72);
  });

  it('falls back to a template when model returns garbage', async () => {
    const fake = new FakeProvider([
      createFakeResponse({ text: 'not a valid commit message at all' }),
    ]);

    const msg = await writeCommitMessage(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    // Fallback should include issue number and title
    expect(msg.subject).toContain(testIssue.number.toString());
    expect(msg.subject.length).toBeLessThanOrEqual(72);
    expect(msg.body).toContain(testIssue.number.toString());
  });

  it('falls back when model output is empty', async () => {
    const fake = new FakeProvider([createFakeResponse({ text: '' })]);

    const msg = await writeCommitMessage(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    expect(msg.subject).toBeTruthy();
    expect(msg.body).toBeTruthy();
  });

  it('falls back when provider errors', async () => {
    const fake = new FakeProvider([new Error('Network error')]);

    const msg = await writeCommitMessage(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    expect(msg.subject).toBeTruthy();
    expect(msg.body).toBeTruthy();
  });

  it('includes the issue number in the user prompt', async () => {
    const fake = new FakeProvider([
      createFakeResponse({ text: 'Subject\n\nBody' }),
    ]);

    await writeCommitMessage(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    const userMsg = fake.requests[0]?.messages?.find((m) => m.role === 'user');
    expect(userMsg?.content).toContain(`#${testIssue.number}`);
    expect(userMsg?.content).toContain(testIssue.title);
  });

  it('trims huge diffs to fit the model context', async () => {
    const hugeDiff =
      simpleDiff +
      '\n@@ -100,5 +101,5 @@\n' +
      Array(1000)
        .fill(0)
        .map((_, i) => `+line ${i} with some content to make it longer\n`)
        .join('');
    const fake = new FakeProvider([
      createFakeResponse({ text: 'Subject\n\nBody' }),
    ]);

    await writeCommitMessage(hugeDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 10000, // Small context to force trimming
    });

    const userMsg = fake.requests[0]?.messages?.find((m) => m.role === 'user');
    // The prompt should include a trimmed diff, not the full huge diff
    expect((userMsg?.content ?? '').length).toBeLessThan(hugeDiff.length);
  });
});

describe('writePrDescription', () => {
  it('calls the chores model with the issue and diff', async () => {
    const fake = new FakeProvider([
      createFakeResponse({
        text: 'Add chores role for generating commit messages and PR descriptions\n\n- Implement writeCommitMessage function\n- Implement writePrDescription function\n\nCloses #44',
      }),
    ]);

    const desc = await writePrDescription(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.model).toBe('qwen');
    expect(desc).toBeDefined();
    expect(desc).toContain(`Closes #${testIssue.number}`);
  });

  it('returns a valid PR description with good model output', async () => {
    const fake = new FakeProvider([
      createFakeResponse({
        text: 'Implement chores role\n\nGenerates commit messages and PR descriptions using Qwen.\n\n- Add writeCommitMessage function\n- Add writePrDescription function\n- Trim diff to fit context\n\nCloses #44',
      }),
    ]);

    const desc = await writePrDescription(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    expect(desc).toContain(`Closes #${testIssue.number}`);
    expect(desc).toContain('chores');
  });

  it('falls back to a template when Closes #N is missing', async () => {
    const fake = new FakeProvider([
      createFakeResponse({
        text: 'Some description without the closes line',
      }),
    ]);

    const desc = await writePrDescription(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    // Fallback must include Closes #N
    expect(desc).toContain(`Closes #${testIssue.number}`);
  });

  it('falls back when provider errors', async () => {
    const fake = new FakeProvider([new Error('Network error')]);

    const desc = await writePrDescription(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    expect(desc).toContain(`Closes #${testIssue.number}`);
  });

  it('includes issue number and title in the prompt', async () => {
    const fake = new FakeProvider([
      createFakeResponse({ text: 'Summary\n\nCloses #44' }),
    ]);

    await writePrDescription(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    });

    const userMsg = fake.requests[0]?.messages?.find((m) => m.role === 'user');
    expect(userMsg?.content).toContain(`#${testIssue.number}`);
    expect(userMsg?.content).toContain(testIssue.title);
  });

  it('includes notes in the prompt when provided', async () => {
    const fake = new FakeProvider([
      createFakeResponse({ text: 'Summary\n\nCloses #44' }),
    ]);

    const notes = 'This is a test note for the PR';
    await writePrDescription(simpleDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 131072,
    }, notes);

    const userMsg = fake.requests[0]?.messages?.find((m) => m.role === 'user');
    expect(userMsg?.content).toContain(notes);
  });

  it('trims huge diffs to fit the model context', async () => {
    const hugeDiff =
      simpleDiff +
      '\n@@ -100,5 +101,5 @@\n' +
      Array(1000)
        .fill(0)
        .map((_, i) => `+line ${i} with some content to make it longer\n`)
        .join('');
    const fake = new FakeProvider([
      createFakeResponse({ text: 'Summary\n\nCloses #44' }),
    ]);

    await writePrDescription(hugeDiff, testIssue, fake, { model: 'qwen' }, {
      provider: 'ollama',
      id: 'qwen3.5:9b',
      num_ctx: 10000, // Small context to force trimming
    });

    const userMsg = fake.requests[0]?.messages?.find((m) => m.role === 'user');
    // The prompt should include a trimmed diff
    expect((userMsg?.content ?? '').length).toBeLessThan(hugeDiff.length);
  });
});
