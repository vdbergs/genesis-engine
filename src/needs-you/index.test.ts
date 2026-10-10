/**
 * Tests for the needs-you escalation handler.
 *
 * Table-driven: label and comment on first run, idempotency on re-run,
 * summary content from fixture history, API failure handling, and
 * notification sending. All GitHub operations use FakeGitHub; no real API.
 */

import { describe, expect, it, vi } from 'vitest';
import { FakeGitHub } from '../github/fake.js';
import { handleNeedsYou, isBlocked } from './index.js';
import type { EscalationHistory } from './types.js';

describe('isBlocked', () => {
  it('returns true when issue has the needs-you label', () => {
    expect(isBlocked({ number: 1, title: 'x', body: '', labels: ['needs-you'], state: 'open' })).toBe(true);
  });

  it('returns false when issue lacks the needs-you label', () => {
    expect(isBlocked({ number: 1, title: 'x', body: '', labels: ['bug', 'phase-1'], state: 'open' })).toBe(false);
  });

  it('returns false for an issue with no labels', () => {
    expect(isBlocked({ number: 1, title: 'x', body: '', labels: [], state: 'open' })).toBe(false);
  });
});

describe('handleNeedsYou', () => {
  const emptyHistory: EscalationHistory = { attempts: [] };

  const sampleHistory: EscalationHistory = {
    attempts: [
      { model: 'muse', rounds: 3, reason: undefined },
      { model: 'sonnet', rounds: 2, reason: 'Failed critic checks' },
      { model: 'opus', rounds: 2, reason: 'Timeout' },
    ],
  };

  it('adds the needs-you label on first run', async () => {
    const github = new FakeGitHub({
      issues: [{ title: 'Broken', labels: [] }],
    });
    const notify = vi.fn();

    const issue = github.getIssue(1);
    await handleNeedsYou(issue, emptyHistory, github, notify, 'other');

    expect(github.getIssue(1).labels).toContain('needs-you');
  });

  it('posts a comment with the escalation summary on first run', async () => {
    const github = new FakeGitHub({
      issues: [{ title: 'Broken', labels: [] }],
    });
    const notify = vi.fn();

    const issue = github.getIssue(1);
    await handleNeedsYou(issue, sampleHistory, github, notify, 'other');

    const comments = github.getComments(1);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain('Escalation Summary');
    expect(comments[0]).toContain('muse');
    expect(comments[0]).toContain('3 rounds');
    expect(comments[0]).toContain('sonnet');
    expect(comments[0]).toContain('2 rounds');
    expect(comments[0]).toContain('Failed critic checks');
    expect(comments[0]).toContain('opus');
    expect(comments[0]).toContain('Timeout');
  });

  it('posts no escalation summary for an owner sign-off, but labels and notifies', async () => {
    const github = new FakeGitHub({ issues: [{ title: 'Broken', labels: [] }] });
    const notify = vi.fn();

    await handleNeedsYou(github.getIssue(1), sampleHistory, github, notify, 'owner-signoff');

    expect(github.getComments(1)).toHaveLength(0);
    expect(github.getIssue(1).labels).toContain('needs-you');
    expect(notify).toHaveBeenCalledWith('Issue #1: waiting for your sign-off', 'owner-signoff');
  });

  it('is idempotent: no duplicate label on re-run', async () => {
    const github = new FakeGitHub({
      issues: [{ title: 'Broken', labels: ['needs-you'] }],
    });
    const notify = vi.fn();

    const issue = github.getIssue(1);
    await handleNeedsYou(issue, emptyHistory, github, notify, 'other');

    const labels = github.getIssue(1).labels;
    expect(labels.filter((l) => l === 'needs-you')).toHaveLength(1);
  });

  it('is idempotent: no duplicate comment on re-run', async () => {
    const github = new FakeGitHub({
      issues: [{ title: 'Broken', labels: ['needs-you'] }],
    });
    const notify = vi.fn();

    const issue = github.getIssue(1);
    await handleNeedsYou(issue, sampleHistory, github, notify, 'other');

    const comments = github.getComments(1);
    expect(comments).toHaveLength(0);
  });

  it('formats summary with single vs plural rounds', async () => {
    const history: EscalationHistory = {
      attempts: [
        { model: 'muse', rounds: 1 },
        { model: 'sonnet', rounds: 2 },
      ],
    };
    const github = new FakeGitHub({
      issues: [{ title: 'Broken', labels: [] }],
    });
    const notify = vi.fn();

    const issue = github.getIssue(1);
    await handleNeedsYou(issue, history, github, notify, 'other');

    const comments = github.getComments(1);
    expect(comments[0]).toContain('1 round');
    expect(comments[0]).toContain('2 rounds');
  });

  it('sends notification with attempt summary', async () => {
    const github = new FakeGitHub({
      issues: [{ title: 'Broken', labels: [] }],
    });
    const notify = vi.fn();

    const issue = github.getIssue(1);
    await handleNeedsYou(issue, sampleHistory, github, notify, 'other');

    expect(notify).toHaveBeenCalledTimes(1);
    const message = notify.mock.calls[0][0];
    expect(message).toContain('#1');
    expect(message).toContain('muse');
    expect(message).toContain('3 rounds');
    expect(message).toContain('sonnet');
    expect(message).toContain('Failed critic checks');
  });

  it('retries once on GitHub API failure, succeeds on second attempt', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const notify = vi.fn();

    let callCount = 0;
    const failingGithub = {
      addLabels: vi.fn(() => {
        callCount++;
        if (callCount < 2) throw new Error('Network error');
        return Promise.resolve();
      }),
      comment: vi.fn(() => Promise.resolve()),
    };

    const issue = { number: 1, title: 'Broken', body: '', labels: [], state: 'open' as const };
    await handleNeedsYou(issue, emptyHistory, failingGithub, notify, 'other');

    expect(failingGithub.addLabels).toHaveBeenCalledTimes(2);
    expect(failingGithub.comment).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('handles GitHub API failure after all retries: still notifies', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const notify = vi.fn();

    const failingGithub = {
      addLabels: vi.fn(() => Promise.reject(new Error('Persistent failure'))),
      comment: vi.fn(),
    };

    const issue = { number: 42, title: 'Broken', body: '', labels: [], state: 'open' as const };
    await handleNeedsYou(issue, sampleHistory, failingGithub, notify, 'other');

    expect(failingGithub.addLabels).toHaveBeenCalledTimes(2);
    expect(failingGithub.comment).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('formats attempt summary for notification even with empty history', async () => {
    const github = new FakeGitHub({
      issues: [{ title: 'Broken', labels: [] }],
    });
    const notify = vi.fn();

    const issue = github.getIssue(1);
    await handleNeedsYou(issue, emptyHistory, github, notify, 'other');

    expect(notify).toHaveBeenCalled();
    const message = notify.mock.calls[0][0];
    expect(message).toContain('#1');
  });
});

describe('handleNeedsYou reason code', () => {
  it('rejects a missing or invalid reason and changes nothing', async () => {
    const github = new FakeGitHub({ issues: [{ title: 'Broken', labels: [] }] });
    const notify = vi.fn();
    const issue = github.getIssue(1);
    // @ts-expect-error the reason is required
    await expect(handleNeedsYou(issue, { attempts: [] }, github, notify)).rejects.toThrow(/reason code/);
    // @ts-expect-error not a known code
    await expect(handleNeedsYou(issue, { attempts: [] }, github, notify, 'because')).rejects.toThrow(/reason code/);
    expect(github.getIssue(1).labels).not.toContain('needs-you');
    expect(notify).not.toHaveBeenCalled();
  });

  it('puts the reason in the comment and the notification', async () => {
    const github = new FakeGitHub({ issues: [{ title: 'Broken', labels: [] }] });
    const notify = vi.fn();
    await handleNeedsYou(github.getIssue(1), { attempts: [] }, github, notify, 'limit-hit');
    expect(notify).toHaveBeenCalledWith(expect.any(String), 'limit-hit');
    expect(github.getComments(1).join('\n')).toContain('limit-hit');
  });
});

describe('handleNeedsYou fallback reason', () => {
  it("warns naming the caller when the reason is 'other'", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const github = new FakeGitHub({ issues: [{ title: 'Broken', labels: [] }] });
    await handleNeedsYou(github.getIssue(1), { attempts: [] }, github, vi.fn(), 'other', 'caller-x');
    expect(String(warn.mock.calls[0][0])).toContain('caller-x');
    warn.mockRestore();
  });
});
