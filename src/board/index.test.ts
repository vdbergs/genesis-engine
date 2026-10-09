import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { GitHubNotFoundError, GitHubValidationError } from '../github/types.js';
import { boardColumn, IDEA_LABEL, LocalBoard } from './index.js';
import { boardView } from './owner.js';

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
    const col = (labels: string[], state: 'open' | 'closed' = 'open', shippedFlight: number | null = null, loadedFlight: number | null = null) =>
      boardColumn({ labels, state, shippedFlight, loadedFlight });
    expect(col([IDEA_LABEL])).toBe('ideas');
    expect(col([])).toBe('backlog');
    expect(col(['genesis:planning'])).toBe('planning');
    expect(col(['genesis:plan-review'])).toBe('plan-review');
    expect(col(['genesis:working'])).toBe('in-progress');
    expect(col(['genesis:review'])).toBe('review');
    expect(col(['genesis:critic'])).toBe('critic-review');
    expect(col(['genesis:qa'])).toBe('qa');
    expect(col(['genesis:critic', 'genesis:qa'])).toBe('qa');
    expect(col(['genesis:approved'])).toBe('critic-review');
    expect(col(['needs-you'])).toBe('needs-you');
    expect(col(['needs-you', 'genesis:qa', 'genesis:signoff-wait'])).toBe('qa');
    expect(col(['needs-you', 'genesis:parked'])).toBe('parked');
    expect(col(['genesis:merged'], 'closed')).toBe('shipped');
    expect(col(['genesis:merged'], 'closed', null, 4)).toBe('warehouse');
    expect(col(['genesis:merged'], 'closed', 3)).toBe('github-sync');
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

  it('leaves incident tickets out of the done titles', async () => {
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: tmpdir() });
    boards.push(board);
    board.addTicket({ title: 'Headroom down', labels: ['genesis:merged'], state: 'closed', ticketKind: 'incident' });
    board.addTicket({ title: 'Real work', labels: ['genesis:merged'], state: 'closed' });
    const created = await board.createIssue({ title: 'Headroom down', incident: true });
    board.setState(created.number, 'closed');
    expect(board.get(created.number)?.ticketKind).toBe('incident');
    expect(board.doneTitles()).toEqual(['Real work']);
  });

  it('collapses done titles that differ only in case or spacing', () => {
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: tmpdir() });
    boards.push(board);
    board.addTicket({ title: 'Headroom  Down', labels: ['genesis:merged'], state: 'closed' });
    board.addTicket({ title: 'headroom down ', labels: ['genesis:merged'], state: 'closed' });
    board.addTicket({ title: 'Other', labels: ['genesis:merged'], state: 'closed' });
    const titles = board.doneTitles();
    expect(titles).toHaveLength(2);
    expect(titles.filter((t) => t.trim().replace(/\s+/g, ' ').toLowerCase() === 'headroom down')).toHaveLength(1);
  });

  it('adds the ticket_kind column to a board database from before it existed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'board-old-'));
    dirs.push(dir);
    const dbPath = path.join(dir, 'board.db');
    const old = new DatabaseSync(dbPath);
    old.exec(
      "CREATE TABLE items (number INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('issue', 'pull')), title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'open', labels TEXT NOT NULL DEFAULT '[]', head TEXT, base TEXT, merged INTEGER NOT NULL DEFAULT 0, merged_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'genesis', shipped_flight INTEGER, loaded_flight INTEGER);" +
        "INSERT INTO items (number, kind, title, created_at, updated_at) VALUES (1, 'issue', 'Old', 0, 0);",
    );
    old.close();
    const board = new LocalBoard({ dbPath, repoRoot: tmpdir() });
    boards.push(board);
    expect(board.get(1)?.ticketKind).toBe('normal');
    expect(board.addTicket({ title: 'New', ticketKind: 'incident' }).ticketKind).toBe('incident');
  });
});

describe('LocalBoard pull requests', () => {
  it('merges a PR based on a set branch into that branch, leaving main and the checkout alone', async () => {
    const { repo, board } = setup();
    git(['branch', 'genesis/set-9', 'main'], repo);
    branch(repo, 'genesis/issue-1', 'b.txt', 'bee\n');
    const mainBefore = git(['rev-parse', 'main'], repo).trim();

    const pr = await board.openPullRequest({ title: 'Part one', head: 'genesis/issue-1', base: 'genesis/set-9' });
    expect((await board.getPullRequestChecks(pr.number)).state).toBe('success');
    await board.mergePullRequest(pr.number);

    expect(git(['rev-parse', 'main'], repo).trim()).toBe(mainBefore);
    expect(git(['show', 'genesis/set-9:b.txt'], repo)).toBe('bee\n');
    expect(git(['log', '-1', '--format=%s', 'genesis/set-9'], repo).trim()).toBe(`Part one (#${pr.number})`);
    expect(board.get(pr.number)).toMatchObject({ state: 'closed', merged: true });
  });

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
  it('moves merged issues Shipped → Warehouse (on the plane) → GitHub sync', () => {
    const { board } = setup();
    const done = board.addTicket({ title: 'Done', labels: ['genesis:merged'], state: 'closed' });
    board.addTicket({ title: 'Open' });
    expect(board.awaitingSync().map((i) => i.number)).toEqual([done.number]);
    expect(boardColumn(board.get(done.number)!)).toBe('shipped');

    const flight = board.startFlight();
    board.loadCargo(flight.id, [done.number]);
    expect(boardColumn(board.get(done.number)!)).toBe('warehouse');
    expect(board.awaitingSync().map((i) => i.number)).toEqual([done.number]);
    board.finishFlight(flight.id, { status: 'shipped', commit: 'abc', items: [done.number], message: '1 ticket' });

    expect(board.awaitingSync()).toEqual([]);
    expect(boardColumn(board.get(done.number)!)).toBe('github-sync');
    expect(board.flights()[0]).toMatchObject({ status: 'shipped', commit: 'abc', items: [done.number] });
  });

  it('counts only Shipped, unflown tickets as pending crates', () => {
    const { board } = setup();
    const merged = (title: string) => board.addTicket({ title, labels: ['genesis:merged'], state: 'closed' });
    merged('A');
    merged('B');
    merged('C');
    const loaded = merged('Loaded');
    const flown = merged('Flown');
    board.finishFlight(board.startFlight().id, { status: 'shipped', items: [flown.number] });
    board.loadCargo(board.startFlight().id, [loaded.number]);
    board.addTicket({ title: 'Still open' });
    expect(boardView(board).pendingCrates).toBe(3);
    expect(boardView(board).warehouse).toBe(4);
  });

  it('sends the cargo of a grounded flight back to Shipped', () => {
    const { board } = setup();
    const done = board.addTicket({ title: 'Done', labels: ['genesis:merged'], state: 'closed' });
    const flight = board.startFlight();
    board.loadCargo(flight.id, [done.number]);
    board.finishFlight(flight.id, { status: 'grounded', items: [done.number], message: 'verify failed' });
    expect(boardColumn(board.get(done.number)!)).toBe('shipped');
  });

  it('adds the loaded-flight column to a board made before it existed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'genesis-board-old-'));
    try {
      const dbPath = path.join(dir, 'board.db');
      const old = new DatabaseSync(dbPath);
      old.exec(`CREATE TABLE items (number INTEGER PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'open', labels TEXT NOT NULL DEFAULT '[]', head TEXT, base TEXT, merged INTEGER NOT NULL DEFAULT 0,
        merged_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'genesis', shipped_flight INTEGER)`);
      old.prepare("INSERT INTO items (number, kind, title, state, labels, created_at, updated_at) VALUES (7, 'issue', 'Old', 'closed', '[\"genesis:merged\"]', 1, 1)").run();
      old.close();
      const board = new LocalBoard({ dbPath, repoRoot: dir });
      expect(boardColumn(board.get(7)!)).toBe('shipped');
      const flight = board.startFlight();
      board.loadCargo(flight.id, [7]);
      expect(boardColumn(board.get(7)!)).toBe('warehouse');
      board.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('LocalBoard claims', () => {
  const TIMEOUT = 15 * 60_000;

  // A board with a fake clock; `clock.t` moves time.
  function clocked(): { board: LocalBoard; clock: { t: number } } {
    const repo = mkdtempSync(path.join(tmpdir(), 'genesis-board-'));
    dirs.push(repo);
    const clock = { t: 1_000_000 };
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: repo, now: () => clock.t });
    boards.push(board);
    return { board, clock };
  }

  it('finds a claimed ticket that shares a planned path and holds with a note naming it', () => {
    const { board } = clocked();
    const a = board.addTicket({ title: 'A' }).number;
    const b = board.addTicket({ title: 'B' }).number;
    board.setPlannedFiles(a, ['src/a.ts', './src/x.ts']);
    board.setPlannedFiles(b, ['SRC\\A.ts']);
    board.claim(a, 'w1');

    expect(board.overlappingClaim(b)).toEqual({ number: a, paths: ['src/a.ts'] });
    board.holdTicket(b, a);
    board.holdTicket(b, a);
    expect(board.comments(b).map((c) => c.body)).toEqual([`held: overlaps #${a}`]);
  });

  it('uses the files the branch changed for a ticket without planned files', () => {
    const { board } = clocked();
    const a = board.addTicket({ title: 'A' }).number;
    const b = board.addTicket({ title: 'B' }).number;
    board.setPlannedFiles(a, ['src/a.ts']);
    board.claim(a, 'w1');

    expect(board.overlappingClaim(b, () => ['src/A.ts', 'src/z.ts'])).toEqual({ number: a, paths: ['src/a.ts'] });
    expect(board.overlappingClaim(b, () => ['src/z.ts'])).toBeUndefined();
    expect(board.overlappingClaim(b, () => [])).toBeUndefined();
    // The claimed ticket without planned files is compared by its own branch files.
    const c = board.addTicket({ title: 'C' }).number;
    board.setPlannedFiles(c, ['src/m.ts']);
    board.claim(b, 'w2');
    expect(board.overlappingClaim(c, (n) => (n === b ? ['src/m.ts'] : []))).toEqual({ number: b, paths: ['src/m.ts'] });
  });

  it('finds no overlap for disjoint paths, an unclaimed blocker or a ticket without a plan', () => {
    const { board } = clocked();
    const a = board.addTicket({ title: 'A' }).number;
    const b = board.addTicket({ title: 'B' }).number;
    const c = board.addTicket({ title: 'C' }).number;
    board.setPlannedFiles(a, ['src/a.ts']);
    board.setPlannedFiles(b, ['src/b.ts']);
    board.claim(a, 'w1');

    expect(board.overlappingClaim(b)).toBeUndefined();
    expect(board.overlappingClaim(c)).toBeUndefined();
    board.setPlannedFiles(c, ['src/a.ts']);
    board.releaseClaimRow(a);
    expect(board.overlappingClaim(c)).toBeUndefined();
  });

  it('releases the held ticket when the blocker is merged, and when it is reverted', () => {
    const { board } = clocked();
    const a = board.addTicket({ title: 'A' }).number;
    const b = board.addTicket({ title: 'B' }).number;
    board.setPlannedFiles(a, ['src/a.ts']);
    board.setPlannedFiles(b, ['src/a.ts']);

    // merged: closed with genesis:merged, then the run ends and drops its claim
    board.claim(a, 'w1');
    expect(board.overlappingClaim(b)?.number).toBe(a);
    board.setLabels(a, ['genesis:merged']);
    board.releaseClaimRow(a);
    expect(board.overlappingClaim(b)).toBeUndefined();

    // reverted: reopened without genesis:merged for a new run, its stale claim dropped
    board.claim(a, 'w1');
    expect(board.overlappingClaim(b)?.number).toBe(a);
    board.setLabels(a, []);
    board.releaseClaimRow(a);
    expect(board.overlappingClaim(b)).toBeUndefined();
  });

  it('releases a stale claim and returns the ticket to its previous column', () => {
    const { board, clock } = clocked();
    const n = board.addTicket({ title: 'T', labels: ['genesis:working'] }).number;
    board.claim(n, 'w1');
    board.setLabels(n, ['genesis:review']);
    clock.t += TIMEOUT + 1;

    expect(board.sweepStaleClaims(TIMEOUT)).toEqual([n]);
    expect(board.get(n)!.labels).toEqual(['genesis:working']);
    expect(boardColumn(board.get(n)!)).toBe('in-progress');
    expect(board.sweepStaleClaims(TIMEOUT)).toEqual([]);
  });

  it('never releases a claim with a fresh heartbeat', () => {
    const { board, clock } = clocked();
    const n = board.addTicket({ title: 'T' }).number;
    board.claim(n, 'w1');
    clock.t += TIMEOUT - 1;
    board.heartbeat(n);
    clock.t += TIMEOUT - 1;

    expect(board.sweepStaleClaims(TIMEOUT)).toEqual([]);
    clock.t += 1;
    // exactly the timeout old is not yet older than it
    expect(board.sweepStaleClaims(TIMEOUT)).toEqual([]);
    clock.t += 1;
    expect(board.sweepStaleClaims(TIMEOUT)).toEqual([n]);
  });

  it('writes a claim-released event with the worker id', () => {
    const { board, clock } = clocked();
    const n = board.addTicket({ title: 'T' }).number;
    board.claim(n, 'w1');
    clock.t += TIMEOUT + 1;
    board.sweepStaleClaims(TIMEOUT);

    expect(board.listEvents(n)).toEqual([expect.objectContaining({ kind: 'claim-released', workerId: 'w1', number: n, at: clock.t })]);
  });

  it('sends a ticket released 3 times to Needs you and does not re-queue it', async () => {
    const { board, clock } = clocked();
    const n = board.addTicket({ title: 'T', labels: ['genesis:working'] }).number;
    for (let i = 1; i <= 3; i += 1) {
      board.claim(n, 'w1');
      clock.t += TIMEOUT + 1;
      expect(board.sweepStaleClaims(TIMEOUT)).toEqual([n]);
      expect(board.releaseCount(n)).toBe(i);
      expect(boardColumn(board.get(n)!)).toBe(i < 3 ? 'in-progress' : 'needs-you');
    }
    expect(board.get(n)!.labels).toEqual(['needs-you']);
    expect((await board.listOpenIssues(['genesis:working'])).map((i) => i.number)).toEqual([]);
    expect(board.listEvents(n)).toHaveLength(4);
    clock.t += TIMEOUT * 2;
    expect(board.sweepStaleClaims(TIMEOUT)).toEqual([]);
    expect(boardColumn(board.get(n)!)).toBe('needs-you');
  });

  it('keeps the drift requeue count per ticket and adds one each time', () => {
    const { board } = clocked();
    const n = board.addTicket({ title: 'T' }).number;
    const other = board.addTicket({ title: 'U' }).number;
    expect(board.driftRequeueCount(n)).toBe(0);
    board.recordDriftRequeue(n);
    expect(board.driftRequeueCount(n)).toBe(1);
    board.recordDriftRequeue(n);
    expect(board.driftRequeueCount(n)).toBe(2);
    expect(board.driftRequeueCount(other)).toBe(0);
  });

  it('starts the release count over after a success, and keeps no claim once the run dropped it', () => {
    const { board, clock } = clocked();
    const n = board.addTicket({ title: 'T' }).number;
    board.claim(n, 'w1');
    clock.t += TIMEOUT + 1;
    board.sweepStaleClaims(TIMEOUT);
    expect(board.releaseCount(n)).toBe(1);
    board.resetReleaseCount(n);
    expect(board.releaseCount(n)).toBe(0);

    board.claim(n, 'w1');
    board.releaseClaimRow(n);
    clock.t += TIMEOUT * 2 + 1;
    expect(board.sweepStaleClaims(TIMEOUT)).toEqual([]);
  });
});

describe('LocalBoard archive', () => {
  const HOUR = 3_600_000;
  const TWO_HOURS = 2 * HOUR;

  // A board on an in-memory database with a clock the test moves.
  function clocked(): { board: LocalBoard; clock: { at: number } } {
    const clock = { at: 1_000 * HOUR };
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: tmpdir(), now: () => clock.at });
    boards.push(board);
    return { board, clock };
  }

  // A ticket merged and shipped to GitHub by a flight that finished `agoMs` before now.
  function shipped(board: LocalBoard, clock: { at: number }, title: string, agoMs: number): number {
    const t = board.addTicket({ title, labels: ['genesis:merged'], state: 'closed' });
    const start = clock.at;
    clock.at -= agoMs;
    board.finishFlight(board.startFlight().id, { status: 'shipped', items: [t.number] });
    clock.at = start;
    return t.number;
  }

  it('archives a ticket shipped 3 hours ago and leaves one shipped 1 hour ago', () => {
    const { board, clock } = clocked();
    const old = shipped(board, clock, 'Old', 3 * HOUR);
    const recent = shipped(board, clock, 'Recent', HOUR);
    expect(board.sweepArchive(TWO_HOURS)).toEqual([old]);
    expect(boardColumn(board.get(old)!)).toBe('archived');
    expect(boardColumn(board.get(recent)!)).toBe('github-sync');
    expect(board.listEvents(old).map((e) => e.kind)).toEqual(['archived']);
    expect(board.listEvents(recent)).toEqual([]);
  });

  it('is a no-op the second time, and leaves updated_at alone', () => {
    const { board, clock } = clocked();
    const n = shipped(board, clock, 'Old', 3 * HOUR);
    const updatedAt = board.get(n)!.updatedAt;
    expect(board.sweepArchive(TWO_HOURS)).toEqual([n]);
    expect(board.sweepArchive(TWO_HOURS)).toEqual([]);
    expect(board.listEvents(n)).toHaveLength(1);
    expect(board.get(n)!.updatedAt).toBe(updatedAt);
  });

  it('leaves Shipped tickets alone however old they are', () => {
    const { board, clock } = clocked();
    const waiting = board.addTicket({ title: 'Waiting', labels: ['genesis:merged'], state: 'closed' });
    clock.at += 10 * HOUR;
    expect(board.sweepArchive(TWO_HOURS)).toEqual([]);
    expect(boardColumn(board.get(waiting.number)!)).toBe('shipped');
  });

  it('lists the archive newest first and keeps archived titles in doneTitles', () => {
    const { board, clock } = clocked();
    const first = shipped(board, clock, 'First', 5 * HOUR);
    board.sweepArchive(TWO_HOURS);
    clock.at += HOUR;
    const second = shipped(board, clock, 'Second', 4 * HOUR);
    board.sweepArchive(TWO_HOURS);
    expect(board.listArchive().map((i) => i.number)).toEqual([second, first]);
    expect(board.doneTitles().sort()).toEqual(['First', 'Second']);
    expect(board.awaitingSync()).toEqual([]);
  });

  it('adds the archived_at column to a board made before it existed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'genesis-board-old-'));
    try {
      const dbPath = path.join(dir, 'board.db');
      const old = new DatabaseSync(dbPath);
      old.exec(`CREATE TABLE items (number INTEGER PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'open', labels TEXT NOT NULL DEFAULT '[]', head TEXT, base TEXT, merged INTEGER NOT NULL DEFAULT 0,
        merged_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'genesis', shipped_flight INTEGER, loaded_flight INTEGER)`);
      old.prepare("INSERT INTO items (number, kind, title, state, labels, created_at, updated_at, shipped_flight) VALUES (7, 'issue', 'Old', 'closed', '[\"genesis:merged\"]', 1, 1, 1)").run();
      old.close();
      const board = new LocalBoard({ dbPath, repoRoot: dir, now: () => 10 * HOUR });
      expect(boardColumn(board.get(7)!)).toBe('github-sync');
      expect(board.sweepArchive(TWO_HOURS)).toEqual([7]);
      expect(boardColumn(board.get(7)!)).toBe('archived');
      board.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
