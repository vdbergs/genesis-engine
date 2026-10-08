import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { boardColumn, LocalBoard } from './index.js';
import { createFlightSchedule, runFlight } from './flight.js';

const dirs: string[] = [];
const boards: LocalBoard[] = [];

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A local repo on main, pushed to a bare "GitHub", with a board over it. */
function setup(): { repo: string; remote: string; board: LocalBoard } {
  const root = mkdtempSync(path.join(tmpdir(), 'genesis-flight-'));
  dirs.push(root);
  const remote = path.join(root, 'github.git');
  const repo = path.join(root, 'local');
  git(['init', '--bare', '-b', 'main', remote], root);
  git(['init', '-b', 'main', repo], root);
  git(['config', 'user.email', 'grace@example.com'], repo);
  git(['config', 'user.name', 'Grace Hopper'], repo);
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(['add', '-A'], repo);
  git(['commit', '-qm', 'initial'], repo);
  git(['remote', 'add', 'origin', remote], repo);
  git(['push', '-q', 'origin', 'main'], repo);
  const board = new LocalBoard({ dbPath: ':memory:', repoRoot: repo });
  boards.push(board);
  return { repo, remote, board };
}

/** A ticket merged locally: a commit on main and a closed, merged issue in the warehouse. */
function mergeLocally(repo: string, board: LocalBoard, file: string): number {
  writeFileSync(path.join(repo, file), `${file}\n`);
  git(['add', '-A'], repo);
  git(['commit', '-qm', `add ${file}`], repo);
  return board.addTicket({ title: `Add ${file}`, labels: ['genesis:merged'], state: 'closed' }).number;
}

const remoteHead = (remote: string): string => git(['rev-parse', 'main'], remote).trim();
const localHead = (repo: string): string => git(['rev-parse', 'main'], repo).trim();
const quiet = { log: () => undefined };

afterEach(() => {
  for (const b of boards.splice(0)) b.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('runFlight', () => {
  it('verifies main in its own checkout, pushes it, and ships the warehouse', async () => {
    const { repo, remote, board } = setup();
    const a = mergeLocally(repo, board, 'b.txt');
    const b = mergeLocally(repo, board, 'c.txt');
    const runVerify = vi.fn(() => ({ ok: true, output: 'all good' }));

    const flight = await runFlight({ board, repoRoot: repo, runVerify, ...quiet });

    expect(flight.status).toBe('shipped');
    expect(flight.items.sort()).toEqual([a, b].sort());
    expect(remoteHead(remote)).toBe(localHead(repo));
    expect(board.awaitingSync()).toEqual([]);
    // The verify ran in a separate checkout of that commit, removed afterwards.
    const [dir] = runVerify.mock.calls[0] as unknown as [string];
    expect(dir).toContain(path.join('.genesis', 'flights'));
    expect(git(['worktree', 'list'], repo)).not.toContain('.genesis/flights');
  });

  it('shows the cargo in Warehouse while the plane flies, then in GitHub sync', async () => {
    const { repo, board } = setup();
    const a = mergeLocally(repo, board, 'b.txt');
    expect(boardColumn(board.get(a)!)).toBe('shipped');
    let during = '';
    const runVerify = (): { ok: boolean; output: string } => {
      during = boardColumn(board.get(a)!);
      return { ok: true, output: '' };
    };

    await runFlight({ board, repoRoot: repo, runVerify, ...quiet });

    expect(during).toBe('warehouse');
    expect(boardColumn(board.get(a)!)).toBe('github-sync');
  });

  it('grounds the flight and pushes nothing when verify fails', async () => {
    const { repo, remote, board } = setup();
    const before = remoteHead(remote);
    mergeLocally(repo, board, 'b.txt');

    const flight = await runFlight({ board, repoRoot: repo, runVerify: () => ({ ok: false, output: 'FAIL src/x.test.ts' }), ...quiet });

    expect(flight.status).toBe('grounded');
    expect(flight.message).toContain('FAIL src/x.test.ts');
    expect(remoteHead(remote)).toBe(before);
    expect(board.awaitingSync()).toHaveLength(1);
    // Back on the ground: the cargo returns to Shipped for the next flight.
    expect(boardColumn(board.awaitingSync()[0]!)).toBe('shipped');
  });

  it('has nothing to ship when GitHub already has main', async () => {
    const { repo, board } = setup();
    const flight = await runFlight({ board, repoRoot: repo, runVerify: () => ({ ok: true, output: '' }), ...quiet });
    expect(flight.status).toBe('empty');
  });

  it('overwrites a GitHub main that moved on: local main is the master copy', async () => {
    const { repo, remote, board } = setup();
    // Someone pushed to GitHub directly.
    const other = path.join(path.dirname(repo), 'other');
    git(['clone', '-q', remote, other], path.dirname(repo));
    git(['config', 'user.email', 'x@example.com'], other);
    git(['config', 'user.name', 'X'], other);
    writeFileSync(path.join(other, 'stray.txt'), 'stray\n');
    git(['add', '-A'], other);
    git(['commit', '-qm', 'stray'], other);
    git(['push', '-q', 'origin', 'main'], other);
    mergeLocally(repo, board, 'b.txt');

    const flight = await runFlight({ board, repoRoot: repo, runVerify: () => ({ ok: true, output: '' }), ...quiet });

    expect(flight.status).toBe('shipped');
    expect(remoteHead(remote)).toBe(localHead(repo));
  });
});

describe('createFlightSchedule', () => {
  it('flies one at a time and reports each flight', async () => {
    const { repo, board } = setup();
    mergeLocally(repo, board, 'b.txt');
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const schedule = createFlightSchedule({
      board,
      repoRoot: repo,
      minutes: 30,
      runVerify: () => ({ ok: true, output: '' }),
      onFlight: (f) => seen.push(f.status),
      ...quiet,
    });
    const first = schedule.flyNow();
    expect(await schedule.flyNow()).toBeNull(); // the first is still in the air
    release();
    await gate;
    await first;
    expect(seen).toEqual(['shipped']);
    expect(schedule.nextDeparture()).toBeGreaterThan(Date.now());
    expect(board.nextDeparture()).toBe(schedule.nextDeparture()); // the web view reads it from the board
    schedule.stop();
    expect(board.nextDeparture()).toBeNull();
  });
});
