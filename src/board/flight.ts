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

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { npmInvocation } from '../tools/index.js';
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
  runVerify?: (dir: string, script: string, timeoutMs: number) => { ok: boolean; output: string };
  log?: (line: string) => void;
}

/** `npm run <script>` in `dir`, with the Headroom-bypassing base URL removed from the env. */
export function npmVerify(dir: string, script: string, timeoutMs: number): { ok: boolean; output: string } {
  const npm = npmInvocation();
  const env = { ...process.env };
  delete env.ANTHROPIC_BASE_URL;
  const result = spawnSync(npm.command, [...npm.prefix, 'run', script], {
    cwd: dir,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  return { ok: result.status === 0, output: result.error ? `${output}\n${result.error.message}` : output };
}

function tail(text: string, max = 4000): string {
  return text.length > max ? `...${text.slice(-max)}` : text;
}

/** Fly once: verify the current `main` and push it to GitHub, or ground the flight. */
export async function runFlight(options: FlightOptions): Promise<Flight> {
  const { board, repoRoot } = options;
  const remote = options.remote ?? 'origin';
  const branch = options.branch ?? 'main';
  const git = options.git ?? defaultGit;
  const log = options.log ?? console.log;
  const verifyCommand = options.verifyCommand === undefined ? 'verify' : options.verifyCommand;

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
      status: cargo.length ? 'shipped' : 'empty',
      commit: sha,
      items: cargo,
      message: cargo.length ? `${cargo.length} ticket(s) already on GitHub` : 'Nothing to ship',
    });
    log(`Flight ${flight.id}: ${done.message}`);
    return done;
  }

  if (verifyCommand) {
    // Relative to the repo: git on Windows does not match an absolute backslash path on remove.
    const relative = `.genesis/flights/flight-${flight.id}`;
    const dir = join(repoRoot, '.genesis', 'flights', `flight-${flight.id}`);
    let verdict: { ok: boolean; output: string };
    try {
      git(['worktree', 'add', '--detach', relative, sha], repoRoot);
      verdict = (options.runVerify ?? npmVerify)(dir, verifyCommand, options.verifyTimeoutMs ?? 15 * 60_000);
    } catch (error) {
      verdict = { ok: false, output: error instanceof Error ? error.message : String(error) };
    } finally {
      try {
        git(['worktree', 'remove', '--force', relative], repoRoot);
      } catch {
        // a leftover folder is cleared by the next `git worktree prune`
      }
    }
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
}

/** Departs every `minutes`; one flight at a time; reports each finished flight. */
export function createFlightSchedule(
  options: FlightOptions & { minutes: number; onFlight?: (flight: Flight) => void; now?: () => number },
): FlightSchedule {
  const now = options.now ?? Date.now;
  const every = options.minutes * 60_000;
  let next = now() + every;
  let timer: ReturnType<typeof setInterval> | null = null;
  let flying: Promise<Flight> | null = null;

  const flyNow = async (): Promise<Flight | null> => {
    if (flying) return null;
    next = now() + every;
    options.board.setNextDeparture(next);
    flying = runFlight(options);
    try {
      const flight = await flying;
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
      next = now() + every;
      options.board.setNextDeparture(next);
      timer = setInterval(() => void flyNow(), every);
    },
    flyNow,
    nextDeparture: () => next,
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      options.board.setNextDeparture(null);
    },
  };
}
