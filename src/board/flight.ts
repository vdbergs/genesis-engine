/**
 * The plane: every `flight.minutes` (30), what was merged locally (Shipped) flies to GitHub.
 *
 * Work merges into the local `main` all day; GitHub is the backup (option C, owner,
 * 2026-10-08). A flight takes the current `main` commit, runs the full verify on it in a
 * temporary checkout (so merges can carry on meanwhile), and when that passes pushes that
 * exact commit to GitHub's `main`. While it flies its cargo shows in Warehouse; a shipped
 * flight moves it to GitHub sync, a grounded one back to Shipped. A failing verify
 * grounds the flight: nothing is pushed and the owner is told. Local `main` is the master
 * copy, so the push overwrites GitHub's `main` (with a lease on what was just fetched).
 */

import { join } from 'node:path';
import { npmRunAsync } from '../tools/index.js';
import { snapshotBoard } from './snapshot.js';
import type { Notifier } from '../notify/index.js';
import { withCheckSlot } from '../tools/check-slots.js';
import type { StaffStarter } from '../staff/index.js';
import { defaultGit, type Flight, type GitRun, type LocalBoard } from './index.js';

export interface FlightOptions {
  board: LocalBoard;
  /** The main checkout (local `main` lives here). */
  repoRoot: string;
  remote?: string;
  branch?: string;
  /** npm script run on the flight's commit before pushing; null skips it (tests only). */
  verifyCommand?: string | null;
  verifyTimeoutMs?: number;
  git?: GitRun;
  /** Runs the verify script in a directory; injectable for tests. */
  runVerify?: (dir: string, script: string, timeoutMs: number) => { ok: boolean; output: string } | Promise<{ ok: boolean; output: string }>;
  log?: (line: string) => void;
  /** When set, a snapshot of the board is taken here before each departure. */
  snapshotDir?: string;
  /** Snapshots kept in `snapshotDir` (default 48). */
  snapshotKeep?: number;
  /** Called with the reason when the pre-flight snapshot fails (the flight goes ahead). */
  onSnapshotFailed?: (reason: string) => void;
  /** Clock for snapshot names; injectable for tests. */
  snapshotNow?: () => Date;
  /** When set, the flight's wait for the test slots and its verify show as a 'checks' card. */
  staff?: StaffStarter;
}

/**
 * `npm run <script>` in `dir`, with the Headroom-bypassing base URL removed from the env.
 * Without blocking: a flight's verify takes minutes, and `genesis run` serves every ticket.
 */
export function npmVerify(dir: string, script: string, timeoutMs: number): Promise<{ ok: boolean; output: string }> {
  return npmRunAsync(dir, script, timeoutMs);
}

function tail(text: string, max = 4000): string {
  return text.length > max ? `...${text.slice(-max)}` : text;
}

/** The `onSnapshotFailed` handler: raises a needs-you with the reason; a notifier error is swallowed. */
export function snapshotFailedAlert(notifier: Notifier, factory: string): (reason: string) => void {
  return (reason) => {
    void notifier
      .send({ type: 'needs_you', factory, reason: 'other', summary: `Board snapshot failed before a flight (the flight went ahead): ${reason}` })
      .catch(() => undefined);
  };
}

/** Fly once: verify the current `main` and push it to GitHub, or ground the flight. Null when there is no cargo: the slot is skipped. */
export async function runFlight(options: FlightOptions): Promise<Flight | null> {
  const { board, repoRoot } = options;
  const remote = options.remote ?? 'origin';
  const branch = options.branch ?? 'main';
  const git = options.git ?? defaultGit;
  const log = options.log ?? console.log;
  const verifyCommand = options.verifyCommand === undefined ? 'verify' : options.verifyCommand;

  if (board.awaitingSync().length === 0) return null;

  if (options.snapshotDir) {
    try {
      await snapshotBoard(board, options.snapshotDir, { keep: options.snapshotKeep, now: options.snapshotNow });
    } catch (error) {
      // GitHub is the backup; a failed snapshot does not hold the flight.
      const reason = error instanceof Error ? error.message : String(error);
      log(`Snapshot failed: ${reason}`);
      try {
        options.onSnapshotFailed?.(reason);
      } catch {
        // A broken alert must not hold the flight either.
      }
    }
  }

  const flight = board.startFlight();
  const sha = git(['rev-parse', branch], repoRoot).trim();
  let remoteSha: string | null = null;
  try {
    git(['fetch', remote, branch], repoRoot);
    remoteSha = git(['rev-parse', `${remote}/${branch}`], repoRoot).trim();
  } catch {
    remoteSha = null; // no remote branch yet (or offline: the push will say)
  }
  const cargo = board.awaitingSync().map((i) => i.number);
  // On the plane: the cargo shows in Warehouse until the flight finishes (finishFlight unloads it).
  board.loadCargo(flight.id, cargo);

  if (remoteSha === sha) {
    // GitHub already has this commit; anything in the warehouse went with an earlier push.
    const done = board.finishFlight(flight.id, {
      status: 'shipped',
      commit: sha,
      items: cargo,
      message: `${cargo.length} ticket(s) already on GitHub`,
    });
    log(`Flight ${flight.id}: ${done.message}`);
    return done;
  }

  if (verifyCommand) {
    // Relative to the repo: git on Windows does not match an absolute backslash path on remove.
    const relative = `.genesis/flights/flight-${flight.id}`;
    const dir = join(repoRoot, '.genesis', 'flights', `flight-${flight.id}`);
    let verdict: { ok: boolean; output: string };
    const card = options.staff?.start({ issue: 0, title: `Flight ${flight.id} verify`, role: 'checks', model: 'tests' });
    try {
      git(['worktree', 'add', '--detach', relative, sha], repoRoot);
      const verify = options.runVerify ?? npmVerify;
      const timeoutMs = options.verifyTimeoutMs ?? 15 * 60_000;
      // Alone in the test slots, so tickets' checks cannot slow it into a timeout and ground the
      // plane. One slot covers the retry too: nothing slips in between.
      verdict = await withCheckSlot(
        async () => {
          let result = await verify(dir, verifyCommand, timeoutMs);
          if (!result.ok) {
            // One more try before grounding: with many workers testing at once a slow test can time
            // out under load (Flight 17 on 2026-10-08). A real failure fails twice.
            log(`Flight ${flight.id}: verify failed on ${sha.slice(0, 8)}, trying once more`);
            result = await verify(dir, verifyCommand, timeoutMs);
          }
          return result;
        },
        () => card?.line('status', `Flight ${flight.id} waiting for the test slots`),
        () => card?.line('status', `Flight ${flight.id} running the verify alone`),
        undefined,
        { exclusive: true },
      );
    } catch (error) {
      verdict = { ok: false, output: error instanceof Error ? error.message : String(error) };
    } finally {
      try {
        git(['worktree', 'remove', '--force', relative], repoRoot);
      } catch {
        // a leftover folder is cleared by the next `git worktree prune`
      }
    }
    card?.end(verdict.ok ? 'done' : 'failed', verdict.ok ? 'verify passed' : 'verify failed');
    if (!verdict.ok) {
      const done = board.finishFlight(flight.id, {
        status: 'grounded',
        commit: sha,
        items: cargo,
        message: `Grounded: npm run ${verifyCommand} failed on ${sha.slice(0, 8)}.\n${tail(verdict.output)}`,
      });
      log(`Flight ${flight.id}: grounded, verify failed on ${sha.slice(0, 8)}`);
      return done;
    }
  }

  try {
    const lease = `--force-with-lease=${branch}:${remoteSha ?? ''}`;
    git(['push', lease, remote, `${sha}:refs/heads/${branch}`], repoRoot);
  } catch (error) {
    const done = board.finishFlight(flight.id, {
      status: 'grounded',
      commit: sha,
      items: cargo,
      message: `Grounded: pushing to ${remote}/${branch} failed: ${error instanceof Error ? error.message : String(error)}`,
    });
    log(`Flight ${flight.id}: grounded, push failed`);
    return done;
  }

  const done = board.finishFlight(flight.id, {
    status: 'shipped',
    commit: sha,
    items: cargo,
    message: `Shipped ${cargo.length} ticket(s) to ${remote}/${branch} at ${sha.slice(0, 8)}`,
  });
  log(`Flight ${flight.id}: ${done.message}`);
  return done;
}

export interface FlightSchedule {
  start(): void;
  /** Fly now (skipped while a flight is in the air). */
  flyNow(): Promise<Flight | null>;
  /** Epoch ms of the next scheduled departure. */
  nextDeparture(): number;
  stop(): void;
  /** Resolves once no flight is in the air (a drain waits for this). */
  landed(): Promise<void>;
}

/** An overdue stored departure flies this long after start, so the run loop settles first. */
const OVERDUE_DELAY_MS = 60_000;
/** The longest delay setTimeout accepts. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** "next one leaves at 11:15 (in 30 minutes); then every 30 minutes": for the start log line. */
export function describeNextFlight(at: number, nowMs: number, minutes: number): string {
  const wait = Math.max(0, Math.round((at - nowMs) / 60_000));
  const clock = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `next one leaves at ${clock} (in ${wait} ${wait === 1 ? 'minute' : 'minutes'}); then every ${minutes} minutes`;
}

/** Departs every `minutes`, keeping a stored departure across restarts; one flight at a time; reports each finished flight and each skipped (empty) slot. */
export function createFlightSchedule(
  options: FlightOptions & {
    minutes: number;
    onFlight?: (flight: Flight) => void;
    onSkip?: () => void;
    now?: () => number;
    isDraining?: () => boolean;
  },
): FlightSchedule {
  const now = options.now ?? Date.now;
  const every = options.minutes * 60_000;
  let next = now() + every;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flying: Promise<Flight | null> | null = null;

  const arm = (): void => {
    timer = setTimeout(() => {
      void flyNow().finally(() => {
        if (timer) arm();
      });
    }, Math.min(MAX_TIMER_MS, Math.max(0, next - now())));
  };

  const flyNow = async (): Promise<Flight | null> => {
    if (flying) return null;
    next = now() + every;
    options.board.setNextDeparture(next);
    if (options.isDraining?.()) return null; // nothing new leaves while draining; the timer waits a full period
    flying = runFlight(options);
    try {
      const flight = await flying;
      if (!flight) {
        options.board.recordSkippedFlight();
        options.onSkip?.();
        return null;
      }
      options.onFlight?.(flight);
      return flight;
    } catch (error) {
      (options.log ?? console.log)(`Flight failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      flying = null;
    }
  };

  return {
    start() {
      if (timer) return;
      const stored = options.board.nextDeparture();
      if (stored === null) next = now() + every;
      else if (stored > now()) next = stored;
      else next = now() + OVERDUE_DELAY_MS;
      options.board.setNextDeparture(next);
      arm();
    },
    flyNow,
    nextDeparture: () => next,
    async landed() {
      await flying?.catch(() => undefined);
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
