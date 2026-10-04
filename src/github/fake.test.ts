import { describe, expect, it } from 'vitest';
import { FakeGitHub } from './fake.js';
import { GitHubNotFoundError, GitHubValidationError } from './types.js';

describe('FakeGitHub', () => {
  it('lists only open issues', async () => {
    const fake = new FakeGitHub({
      issues: [{ title: 'open one' }, { title: 'open two' }, { title: 'doomed' }],
    });
    await fake.closeIssue(3);

    const issues = await fake.listOpenIssues();

    expect(issues.map((issue) => issue.title).sort()).toEqual(['open one', 'open two']);
  });

  it('filters open issues by every label', async () => {
    const fake = new FakeGitHub({
      issues: [
        { title: 'a', labels: ['bug', 'phase-1'] },
        { title: 'b', labels: ['bug'] },
        { title: 'c', labels: ['phase-1'] },
      ],
    });

    expect((await fake.listOpenIssues(['bug'])).map((i) => i.title).sort()).toEqual(['a', 'b']);
    expect(await fake.listOpenIssues(['bug', 'phase-1'])).toHaveLength(1);
    expect(await fake.listOpenIssues(['missing'])).toHaveLength(0);
    expect(await fake.listOpenIssues()).toHaveLength(3);
  });

  it('adds labels idempotently and removes them', async () => {
    const fake = new FakeGitHub({ issues: [{ title: 'labeled', labels: ['bug'] }] });

    await fake.addLabels(1, ['bug', 'phase-1', 'phase-1']);
    expect(fake.getIssue(1).labels.sort()).toEqual(['bug', 'phase-1']);

    await fake.removeLabel(1, 'bug');
    expect(fake.getIssue(1).labels).toEqual(['phase-1']);

    // Removing an absent label is a no-op, not an error.
    await fake.removeLabel(1, 'never-there');
    expect(fake.getIssue(1).labels).toEqual(['phase-1']);
  });

  it('rejects label operations on unknown numbers', async () => {
    const fake = new FakeGitHub();
    await expect(fake.addLabels(99, ['bug'])).rejects.toBeInstanceOf(GitHubNotFoundError);
    await expect(fake.removeLabel(99, 'bug')).rejects.toBeInstanceOf(GitHubNotFoundError);
  });

  it('records comments on issues and PRs', async () => {
    const fake = new FakeGitHub({
      issues: [{ title: 'with comments' }],
      pulls: [{ title: 'a pr', head: 'feat', base: 'main' }],
    });

    await fake.comment(1, 'first');
    await fake.comment(1, 'second');
    await fake.comment(2, 'pr comment');

    expect(fake.getComments(1)).toEqual(['first', 'second']);
    expect(fake.getComments(2)).toEqual(['pr comment']);
    await expect(fake.comment(99, 'lost')).rejects.toBeInstanceOf(GitHubNotFoundError);
  });

  it('opens a pull request with its own number', async () => {
    const fake = new FakeGitHub({ issues: [{ title: 'previous' }] });

    const pull = await fake.openPullRequest({ title: 'Add thing', head: 'feat', base: 'main' });

    expect(pull.number).toBe(2);
    expect(pull).toMatchObject({ title: 'Add thing', head: 'feat', base: 'main', state: 'open' });
    expect(pull.merged).toBe(false);
  });

  it('rejects pull requests with empty title, head or base', async () => {
    const fake = new FakeGitHub();
    await expect(
      fake.openPullRequest({ title: '  ', head: 'a', base: 'b' }),
    ).rejects.toBeInstanceOf(GitHubValidationError);
    await expect(fake.openPullRequest({ title: 't', head: '', base: 'b' })).rejects.toBeInstanceOf(
      GitHubValidationError,
    );
    await expect(fake.openPullRequest({ title: 't', head: 'a', base: '' })).rejects.toBeInstanceOf(
      GitHubValidationError,
    );
  });

  it('reports checks as pending until set, then summarizes them', async () => {
    const fake = new FakeGitHub({ pulls: [{ title: 'pr', head: 'a', base: 'b' }] });

    expect(await fake.getPullRequestChecks(1)).toEqual({
      state: 'pending',
      total: 0,
      succeeded: 0,
      failed: 0,
      pending: 0,
    });

    fake.setPullRequestChecks(1, {
      state: 'success',
      total: 2,
      succeeded: 2,
      failed: 0,
      pending: 0,
    });
    expect(await fake.getPullRequestChecks(1)).toMatchObject({ state: 'success', total: 2 });

    await expect(fake.getPullRequestChecks(99)).rejects.toBeInstanceOf(GitHubNotFoundError);
    expect(() =>
      fake.setPullRequestChecks(99, {
        state: 'success',
        total: 0,
        succeeded: 0,
        failed: 0,
        pending: 0,
      }),
    ).toThrow(GitHubNotFoundError);
  });

  it('merges an open PR and rejects double merges', async () => {
    const fake = new FakeGitHub({ pulls: [{ title: 'pr', head: 'a', base: 'b' }] });

    await fake.mergePullRequest(1, { mergeMethod: 'squash' });
    expect(fake.getPullRequest(1)).toMatchObject({ state: 'closed', merged: true });

    await expect(fake.mergePullRequest(1)).rejects.toBeInstanceOf(GitHubValidationError);
    await expect(fake.mergePullRequest(99)).rejects.toBeInstanceOf(GitHubNotFoundError);
  });

  it('refuses to merge an issue number', async () => {
    const fake = new FakeGitHub({ issues: [{ title: 'not a pr' }] });
    await expect(fake.mergePullRequest(1)).rejects.toBeInstanceOf(GitHubValidationError);
  });

  it('closes an open issue', async () => {
    const fake = new FakeGitHub({ issues: [{ title: 'closable' }] });

    await fake.closeIssue(1);
    expect(fake.getIssue(1).state).toBe('closed');
    expect(await fake.listOpenIssues()).toHaveLength(0);

    await expect(fake.closeIssue(99)).rejects.toBeInstanceOf(GitHubNotFoundError);
  });
});
