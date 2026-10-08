import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GitHubNotFoundError, GitHubValidationError } from '../github/types.js';
import { boardColumn, IDEA_LABEL, LocalBoard } from './index.js';

const dirs: string[] = [];
const boards: LocalBoard[] = [];

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A repo on main with one commit, and a board over it. */
function setup(): { repo: string; board: LocalBoard } {
  const repo = mkdtempSync(path.join(tmpdir(), 'genesis-board-'));
  dirs.push(repo);
  git(['init', '-b', 'main', repo], tmpdir());
  git(['config', 'user.email', 'grace@example.com'], repo);
  git(['config', 'user.name', 'Grace Hopper'], repo);
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(['add', '-A'], repo);
  git(['commit', '-m', 'initial'], repo);
  const board = new LocalBoard({ dbPath: ':memory:', repoRoot: repo });
  boards.push(board);
  return { repo, board };
}

/** A branch off main that changes `file` to `content`, committed; main stays checked out. */
function branch(repo: string, name: string, file: string, content: string): void {
  git(['checkout', '-q', '-b', name], repo);
  writeFileSync(path.join(repo, file), content);
  git(['add', '-A'], repo);
  git(['commit', '-q', '-m', `work on ${name}`], repo);
  git(['checkout', '-q', 'main'], repo);
}

afterEach(() => {
  for (const b of boards.splice(0)) b.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('LocalBoard tickets', () => {
  it('numbers tickets in sequence and keeps imported numbers, continuing after them', async () => {
    const { board } = setup();
    expect(board.addTicket({ title: 'First' }).number).toBe(1);
    board.addTicket({ title: 'From GitHub', number: 120, source: 'github#120' });
    expect((await board.createIssue({ title: 'Next' })).number).toBe(121);
    expect(() => board.addTicket({ title: 'Again', number: 120 })).toThrow(GitHubValidationError);
  });

  it('lists open issues with all requested labels, and labels change idempotently', async () => {
    const { board } = setup();
    const a = board.addTicket({ title: 'A', labels: ['x'] });
    board.addTicket({ title: 'B' });
    await board.addLabels(a.number, ['x', 'y']);
    expect((await board.listOpenIssues(['x', 'y'])).map((i) => i.title)).toEqual(['A']);
    await board.removeLabel(a.number, 'y');
    await board.removeLabel(a.number, 'not-there');
    expect(board.get(a.number)!.labels).toEqual(['x']);
    await board.closeIssue(a.number);
    expect((await board.listOpenIssues()).map((i) => i.title)).toEqual(['B']);
    await expect(board.addLabels(999, ['x'])).rejects.toThrow(GitHubNotFoundError);
  });

  it('keeps comments in order', async () => {
    const { board } = setup();
    const t = board.addTicket({ title: 'T' });
    await board.comment(t.number, 'first');
    board.addComment(t.number, 'owner', 'second');
    expect(board.comments(t.number).map((c) => `${c.author}:${c.body}`)).toEqual(['genesis:first', 'owner:second']);
  });

  it('puts each ticket in its column', () => {
    const col = (labels: string[], state: 'open' | 'closed' = 'open', shippedFlight: number | null = null) =>
      boardColumn({ labels, state, shippedFlight });
    expect(col([IDEA_LABEL])).toBe('ideas');
    expect(col([])).toBe('backlog');
    expect(col(['genesis:working'])).toBe('in-progress');
    expect(col(['genesis:review'])).toBe('review');
    expect(col(['needs-you'])).toBe('needs-you');
    expect(col(['needs-you', 'genesis:parked'])).toBe('parked');
    expect(col(['genesis:merged'], 'closed')).toBe('warehouse');
    expect(col(['genesis:merged'], 'closed', 3)).toBe('shipped');
    expect(col([], 'closed')).toBe('closed');
  });

  it('lists the titles of tickets closed in the last 60 days as done', () => {
    const day = 86_400_000;
    let clock = 0;
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: tmpdir(), now: () => clock });
    boards.push(board);
    board.addTicket({ title: 'Long ago', labels: ['genesis:merged'], state: 'closed' });
    clock = 61 * day;
    board.addTicket({ title: 'Merged', labels: ['genesis:merged'], state: 'closed' });
    const dropped = board.addTicket({ title: 'Closed without merging' });
    board.setState(dropped.number, 'closed');
    board.addTicket({ title: 'Still open' });
    clock = 62 * day;
    expect(board.doneTitles().sort()).toEqual(['Closed without merging', 'Merged']);
  });
});

describe('LocalBoard pull requests', () => {
  it('opens a PR for a local branch, passes checks when it merges cleanly, and squash-merges into main', async () => {
    const { repo, board } = setup();
    const issue = board.addTicket({ title: 'Add b' });
    branch(repo, 'genesis/issue-1', 'b.txt', 'bee\n');

    const pr = await board.openPullRequest({ title: 'Add b', head: 'genesis/issue-1', base: 'main', body: `Fixes #${issue.number}` });
    expect((await board.listOpenPullRequests()).map((p) => p.number)).toEqual([pr.number]);
    expect((await board.getPullRequestChecks(pr.number)).state).toBe('success');

    await board.mergePullRequest(pr.number);

    expect(git(['log', '-1', '--format=%s'], repo).trim()).toBe(`Add b (#${pr.number})`);
    expect(git(['show', 'main:b.txt'], repo)).toBe('bee\n');
    expect(board.get(pr.number)).toMatchObject({ state: 'closed', merged: true });
    expect(await board.getLastMergeTime()).not.toBeNull();
    await expect(board.openPullRequest({ title: 'x', head: 'nope', base: 'main' })).rejects.toThrow(GitHubValidationError);
  });

  it('reports a conflicting PR as conflicted and refuses to merge it, leaving main clean', async () => {
    const { repo, board } = setup();
    branch(repo, 'genesis/issue-2', 'a.txt', 'two\n');
    writeFileSync(path.join(repo, 'a.txt'), 'three\n');
    git(['commit', '-qam', 'main moved'], repo);
    const pr = await board.openPullRequest({ title: 'Change a', head: 'genesis/issue-2', base: 'main' });

    expect(await board.getPullRequestChecks(pr.number)).toMatchObject({ conflicted: true });
    await expect(board.mergePullRequest(pr.number)).rejects.toThrow(GitHubValidationError);
    expect(git(['status', '--porcelain'], repo).trim()).toBe('');
    expect(board.get(pr.number)!.state).toBe('open');
  });

  it('refuses to merge while the main checkout is on another branch', async () => {
    const { repo, board } = setup();
    branch(repo, 'genesis/issue-3', 'c.txt', 'c\n');
    const pr = await board.openPullRequest({ title: 'C', head: 'genesis/issue-3', base: 'main' });
    git(['checkout', '-q', 'genesis/issue-3'], repo);
    await expect(board.mergePullRequest(pr.number)).rejects.toThrow(/not main/);
  });
});

describe('LocalBoard flights', () => {
  it('keeps merged issues in the warehouse until a flight ships them', () => {
    const { board } = setup();
    const done = board.addTicket({ title: 'Done', labels: ['genesis:merged'], state: 'closed' });
    board.addTicket({ title: 'Open' });
    expect(board.warehouse().map((i) => i.number)).toEqual([done.number]);

    const flight = board.startFlight();
    board.finishFlight(flight.id, { status: 'shipped', commit: 'abc', items: [done.number], message: '1 ticket' });

    expect(board.warehouse()).toEqual([]);
    expect(boardColumn(board.get(done.number)!)).toBe('shipped');
    expect(board.flights()[0]).toMatchObject({ status: 'shipped', commit: 'abc', items: [done.number] });
  });
});
