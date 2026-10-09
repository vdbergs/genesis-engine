import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { boardColumn, LocalBoard } from './index.js';
import { createFlightSchedule, describeNextFlight, runFlight } from './flight.js';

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
  it('takes exactly one board snapshot per departure, and none without a snapshot folder', async () => {
    const { repo, board } = setup();
    const snapshotDir = path.join(path.dirname(repo), 'snapshots');
    const snapshots = () => (existsSync(snapshotDir) ? readdirSync(snapshotDir).filter((n) => /^board-.*\.db$/.test(n)) : []);

    mergeLocally(repo, board, 'snap-a.txt');
    await runFlight({ board, repoRoot: repo, verifyCommand: null, ...quiet });
    expect(snapshots()).toHaveLength(0);

    mergeLocally(repo, board, 'snap-b.txt');
    await runFlight({ board, repoRoot: repo, verifyCommand: null, snapshotDir, ...quiet });
    expect(snapshots()).toHaveLength(1);
  });

  it('verifies main in its own checkout, pushes it, and ships the warehouse', async () => {
    const { repo, remote, board } = setup();
    const a = mergeLocally(repo, board, 'b.txt');
    const b = mergeLocally(repo, board, 'c.txt');
    const runVerify = vi.fn(() => ({ ok: true, output: 'all good' }));

    const flight = await runFlight({ board, repoRoot: repo, runVerify, ...quiet });

    expect(flight!.status).toBe('shipped');
    expect(flight!.items.sort()).toEqual([a, b].sort());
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

  it('tries the verify once more before grounding, so one slow test under load does not ground a flight', async () => {
    const { repo, remote, board } = setup();
    mergeLocally(repo, board, 'b.txt');
    const results = [{ ok: false, output: 'Test timed out in 20000ms' }, { ok: true, output: 'all good' }];
    const runVerify = vi.fn(() => results.shift()!);

    const flight = await runFlight({ board, repoRoot: repo, runVerify, ...quiet });

    expect(runVerify).toHaveBeenCalledTimes(2);
    expect(flight?.status).toBe('shipped');
    expect(remoteHead(remote)).toBe(localHead(repo));
  });

  it('grounds the flight and pushes nothing when verify fails', async () => {
    const { repo, remote, board } = setup();
    const before = remoteHead(remote);
    mergeLocally(repo, board, 'b.txt');

    const flight = await runFlight({ board, repoRoot: repo, runVerify: () => ({ ok: false, output: 'FAIL src/x.test.ts' }), ...quiet });

    expect(flight!.status).toBe('grounded');
    expect(flight!.message).toContain('FAIL src/x.test.ts');
    expect(remoteHead(remote)).toBe(before);
    expect(board.awaitingSync()).toHaveLength(1);
    // Back on the ground: the cargo returns to Shipped for the next flight.
    expect(boardColumn(board.awaitingSync()[0]!)).toBe('shipped');
  });

  it('skips the flight, without touching git, when there is nothing to ship', async () => {
    const { repo, board } = setup();
    const run = vi.fn(() => '');
    const flight = await runFlight({ board, repoRoot: repo, git: run, runVerify: () => ({ ok: true, output: '' }), ...quiet });
    expect(flight).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(board.flights()).toEqual([]);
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

    expect(flight!.status).toBe('shipped');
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
    expect(board.nextDeparture()).toBe(schedule.nextDeparture()); // a restart keeps the timetable
  });

  it('starts no new flight while draining', async () => {
    const { repo, board } = setup();
    mergeLocally(repo, board, 'b.txt');
    const seen: string[] = [];
    const schedule = createFlightSchedule({
      board,
      repoRoot: repo,
      minutes: 30,
      isDraining: () => true,
      runVerify: () => ({ ok: true, output: '' }),
      onFlight: (f) => seen.push(f.status),
      ...quiet,
    });
    expect(await schedule.flyNow()).toBeNull();
    expect(seen).toEqual([]);
    await schedule.landed(); // nothing in the air
  });

  describe('across restarts (injected clock)', () => {
    const clock = Date.UTC(2026, 9, 8, 10, 0, 0);
    const minute = 60_000;

    afterEach(() => vi.useRealTimers());

    function scheduleOn(board: LocalBoard, repo: string, seen: string[] = [], onSkip?: () => void) {
      vi.useFakeTimers();
      return createFlightSchedule({
        board,
        repoRoot: repo,
        minutes: 30,
        now: () => clock,
        runVerify: () => ({ ok: true, output: '' }),
        onFlight: (f) => seen.push(f.status),
        onSkip,
        ...quiet,
      });
    }

    it('keeps a stored future departure on start', () => {
      const { repo, board } = setup();
      board.setNextDeparture(clock + 10 * minute);
      const schedule = scheduleOn(board, repo);
      schedule.start();
      expect(schedule.nextDeparture()).toBe(clock + 10 * minute);
      expect(board.nextDeparture()).toBe(clock + 10 * minute);
      schedule.stop();
    });

    it('flies an overdue departure shortly after start', async () => {
      const { repo, board } = setup();
      board.setNextDeparture(clock - 5 * minute);
      const seen: string[] = [];
      let skips = 0;
      const schedule = scheduleOn(board, repo, seen, () => skips++);
      schedule.start();
      expect(schedule.nextDeparture()).toBe(clock + minute);
      await vi.advanceTimersByTimeAsync(minute - 1);
      expect(seen).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(skips).toBe(1));
      expect(seen).toEqual([]);
      schedule.stop();
    });

    it('advances the timetable by one slot after a skip, and keeps it across a restart', async () => {
      const { repo } = setup();
      const dbPath = path.join(path.dirname(repo), 'board.db');
      const first = new LocalBoard({ dbPath, repoRoot: repo });
      let skips = 0;
      const schedule = scheduleOn(first, repo, [], () => skips++);
      expect(await schedule.flyNow()).toBeNull();
      expect(skips).toBe(1);
      expect(first.nextDeparture()).toBe(clock + 30 * minute);
      expect(first.skippedFlights()).toBe(1);
      first.close();

      const second = new LocalBoard({ dbPath, repoRoot: repo });
      boards.push(second);
      expect(second.nextDeparture()).toBe(clock + 30 * minute);
      expect(second.skippedFlights()).toBe(1);
      const restarted = scheduleOn(second, repo);
      restarted.start();
      expect(restarted.nextDeparture()).toBe(clock + 30 * minute);
      restarted.stop();
    });

    it('leaves the stored departure in place on stop', () => {
      const { repo, board } = setup();
      const schedule = scheduleOn(board, repo);
      schedule.start();
      schedule.stop();
      expect(board.nextDeparture()).toBe(clock + 30 * minute);
    });

    it('starts a fresh now + minutes without a stored departure', () => {
      const { repo, board } = setup();
      const schedule = scheduleOn(board, repo);
      schedule.start();
      expect(schedule.nextDeparture()).toBe(clock + 30 * minute);
      expect(board.nextDeparture()).toBe(clock + 30 * minute);
      schedule.stop();
    });
  });
});

describe('describeNextFlight', () => {
  it('rounds the minutes and names the clock time', () => {
    const at = Date.UTC(2026, 9, 8, 11, 15, 0);
    const clock = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const text = describeNextFlight(at, at - 29.6 * 60_000, 30);
    expect(text).toContain('in 30 minutes');
    expect(text).toContain(clock);
    expect(describeNextFlight(at, at - 60_000, 30)).toContain('in 1 minute)');
  });
});
