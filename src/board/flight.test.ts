import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { boardColumn, LocalBoard } from './index.js';
import { createFlightSchedule, describeNextFlight, runFlight, snapshotFailedAlert } from './flight.js';
import { listSnapshots, restoreBoard } from './snapshot.js';
import { FakeNotifier } from '../notify/fake.js';
import { checkSlots, withCheckSlot } from '../tools/check-slots.js';
import type { StaffStarter } from '../staff/index.js';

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

  it('snapshots before the flight changes the board', async () => {
    const { repo, board } = setup();
    const snapshotDir = path.join(path.dirname(repo), 'snapshots');
    const cargo = mergeLocally(repo, board, 'order.txt');
    const start = board.startFlight.bind(board);
    let seen: string[] = [];
    board.startFlight = () => {
      seen = listSnapshots(snapshotDir);
      return start();
    };
    await runFlight({ board, repoRoot: repo, verifyCommand: null, snapshotDir, ...quiet });
    expect(seen).toHaveLength(1);
    const snap = new LocalBoard({ dbPath: path.join(snapshotDir, seen[0]), repoRoot: repo });
    boards.push(snap);
    expect(snap.awaitingSync().map((i) => i.number)).toEqual([cargo]);
    expect(snap.flights()).toEqual([]);
  });

  it('keeps only the newest snapshotKeep snapshots over several flights', async () => {
    const { repo, board } = setup();
    const snapshotDir = path.join(path.dirname(repo), 'snapshots');
    const names: string[] = [];
    for (let i = 0; i < 5; i++) {
      mergeLocally(repo, board, `keep-${i}.txt`);
      const at = new Date(Date.UTC(2026, 0, 1, 0, i, 0));
      names.push(`board-${at.toISOString().replace(/[-:]/g, '').replace('.', '')}.db`);
      await runFlight({ board, repoRoot: repo, verifyCommand: null, snapshotDir, snapshotKeep: 3, snapshotNow: () => at, ...quiet });
    }
    expect(listSnapshots(snapshotDir)).toEqual(names.slice(2));
  });

  it('goes ahead and reports the reason when the snapshot fails', async () => {
    const { repo, board } = setup();
    const blocker = path.join(path.dirname(repo), 'not-a-folder');
    writeFileSync(blocker, 'a file where the snapshot folder should be');
    mergeLocally(repo, board, 'fail.txt');
    const lines: string[] = [];
    const reasons: string[] = [];
    const flight = await runFlight({
      board,
      repoRoot: repo,
      verifyCommand: null,
      snapshotDir: blocker,
      log: (line) => lines.push(line),
      onSnapshotFailed: (reason) => reasons.push(reason),
    });
    expect(flight!.status).toBe('shipped');
    expect(lines.some((l) => l.startsWith('Snapshot failed: '))).toBe(true);
    expect(reasons).toHaveLength(1);
    expect(reasons[0].length).toBeGreaterThan(0);
  });

  it('snapshotFailedAlert raises a needs-you with the reason and survives a failing notifier', async () => {
    const notifier = new FakeNotifier();
    snapshotFailedAlert(notifier, 'f1')('disk full');
    await Promise.resolve();
    expect(notifier.messages).toHaveLength(1);
    expect(notifier.messages[0]).toMatchObject({ type: 'needs_you', factory: 'f1' });
    expect(JSON.stringify(notifier.messages[0])).toContain('disk full');
    expect(() => snapshotFailedAlert({ send: () => Promise.reject(new Error('down')) }, 'f1')('x')).not.toThrow();
  });

  it('restoring the newest automatic snapshot gives the board as it was before that flight', async () => {
    const { repo } = setup();
    const root = path.dirname(repo);
    const dbPath = path.join(root, 'board.db');
    const board = new LocalBoard({ dbPath, repoRoot: repo });
    const cargo = mergeLocally(repo, board, 'restore.txt');
    await runFlight({ board, repoRoot: repo, verifyCommand: null, snapshotDir: path.join(root, 'snapshots'), ...quiet });
    expect(board.awaitingSync()).toEqual([]);
    expect(board.flights()).toHaveLength(1);
    board.close();

    const newest = listSnapshots(path.join(root, 'snapshots')).at(-1)!;
    await restoreBoard({ stateDir: root, snapshot: path.join(root, 'snapshots', newest) });
    const restored = new LocalBoard({ dbPath, repoRoot: repo });
    boards.push(restored);
    expect(restored.awaitingSync().map((i) => i.number)).toEqual([cargo]);
    expect(restored.flights()).toEqual([]);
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

  it('departs a flight that comes due during a drain', async () => {
    const { repo, board } = setup();
    mergeLocally(repo, board, 'b.txt');
    const seen: string[] = [];
    const schedule = createFlightSchedule({
      board,
      repoRoot: repo,
      minutes: 30,
      runVerify: () => ({ ok: true, output: '' }),
      onFlight: (f) => seen.push(f.status),
      ...quiet,
    });
    const flight = await schedule.flyNow(); // the schedule no longer looks at the drain
    expect(flight).not.toBeNull();
    expect(seen).toEqual(['shipped']);
    schedule.stop();
  });

  it('makes the drained exit wait until a flight in the air has landed', async () => {
    const { repo, board } = setup();
    mergeLocally(repo, board, 'b.txt');
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const schedule = createFlightSchedule({
      board,
      repoRoot: repo,
      minutes: 30,
      runVerify: async () => {
        await gate;
        return { ok: true, output: '' };
      },
      onFlight: (f) => seen.push(f.status),
      ...quiet,
    });
    const flight = schedule.flyNow();
    schedule.stop();
    let landed = false;
    const landing = schedule.landed().then(() => (landed = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(landed).toBe(false); // still in the air
    release();
    await landing;
    await flight;
    expect(seen).toEqual(['shipped']);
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

describe('runFlight in the test slots', () => {
  const idle = { running: 0, waiting: 0 };
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('waits for running checks, and a check queued after it waits for the flight', async () => {
    const { repo, board } = setup();
    mergeLocally(repo, board, 'slot-a.txt');
    const order: string[] = [];
    const held = gate();
    const verifyGate = gate();
    const first = withCheckSlot(async () => {
      order.push('check-1');
      await held.opened;
    });
    const flight = runFlight({
      board,
      repoRoot: repo,
      ...quiet,
      runVerify: async () => {
        order.push('verify');
        await verifyGate.opened;
        return { ok: true, output: '' };
      },
    });
    await tick();
    expect(order).toEqual(['check-1']);
    expect(checkSlots()).toMatchObject({ running: 1, waiting: 1 });
    const later = withCheckSlot(async () => void order.push('check-2'));
    await tick();
    expect(checkSlots().waiting).toBe(2);
    held.open();
    await first;
    await tick();
    expect(order).toEqual(['check-1', 'verify']);
    expect(checkSlots()).toMatchObject({ running: 1, waiting: 1 });
    verifyGate.open();
    expect((await flight)?.status).toBe('shipped');
    await later;
    expect(order).toEqual(['check-1', 'verify', 'check-2']);
    expect(checkSlots()).toMatchObject(idle);
  });

  it('keeps the slot through the retry', async () => {
    const { repo, board } = setup();
    mergeLocally(repo, board, 'slot-b.txt');
    const order: string[] = [];
    let later: Promise<void> | undefined;
    let calls = 0;
    const flight = await runFlight({
      board,
      repoRoot: repo,
      ...quiet,
      runVerify: async () => {
        calls += 1;
        order.push(`verify-${calls}`);
        if (calls === 1) {
          later = withCheckSlot(async () => void order.push('check'));
          await tick();
          return { ok: false, output: 'flaky' };
        }
        return { ok: true, output: '' };
      },
    });
    await later;
    expect(flight?.status).toBe('shipped');
    expect(order).toEqual(['verify-1', 'verify-2', 'check']);
  });

  it('frees the slots when the flight is grounded, by a failure or a throw', async () => {
    for (const runVerify of [
      async () => ({ ok: false, output: 'red' }),
      async (): Promise<{ ok: boolean; output: string }> => {
        throw new Error('boom');
      },
    ]) {
      const { repo, board } = setup();
      mergeLocally(repo, board, 'slot-c.txt');
      const flight = await runFlight({ board, repoRoot: repo, ...quiet, runVerify });
      expect(flight?.status).toBe('grounded');
      expect(checkSlots()).toMatchObject(idle);
      let ran = false;
      await withCheckSlot(async () => void (ran = true));
      expect(ran).toBe(true);
    }
  });

  it('frees the slots when the flight ships', async () => {
    const { repo, board } = setup();
    mergeLocally(repo, board, 'slot-d.txt');
    const flight = await runFlight({ board, repoRoot: repo, ...quiet, runVerify: async () => ({ ok: true, output: '' }) });
    expect(flight?.status).toBe('shipped');
    expect(checkSlots()).toMatchObject(idle);
  });

  it('shows the wait on the staff board', async () => {
    const { repo, board } = setup();
    mergeLocally(repo, board, 'slot-e.txt');
    const lines: string[] = [];
    const ended: string[] = [];
    const staff: StaffStarter = {
      start: (info) => {
        expect(info.role).toBe('checks');
        return { line: (_kind, text) => void lines.push(text), progress: () => undefined, end: (status) => void ended.push(status) };
      },
    };
    const held = gate();
    const first = withCheckSlot(() => held.opened);
    const flight = runFlight({ board, repoRoot: repo, ...quiet, staff, runVerify: async () => ({ ok: true, output: '' }) });
    await tick();
    expect(lines).toEqual([expect.stringMatching(/^Flight \d+ waiting for the test slots$/)]);
    held.open();
    await first;
    await flight;
    expect(lines[1]).toMatch(/^Flight \d+ running the verify alone$/);
    expect(ended).toEqual(['done']);
  });
});
