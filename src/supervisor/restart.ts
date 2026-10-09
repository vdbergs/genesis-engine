/**
 * Restart logic for tools/genesis-supervisor.ps1, as pure functions with injected steps.
 * The script owns the processes; this module owns the decisions, so they are testable
 * without processes, a clock or a disk.
 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { GenesisConfig } from '../config/types.js';
import { DRAIN_RESTART_EXIT_CODE } from '../run/drain.js';
import { findActiveRun, RUN_LOCK_FILE } from '../run/lock.js';

export const RESTART_WAIT_MS = 10_000;

export type ProcessName = 'genesis-run' | 'view' | 'headroom-token-test';

/** What the supervisor keeps running. The normal Headroom stays with its boot task. */
export function planProcesses(config: GenesisConfig): ProcessName[] {
  const processes: ProcessName[] = ['genesis-run', 'view'];
  if (config.experiments?.headroom_token_mode?.enabled === true) processes.push('headroom-token-test');
  return processes;
}

/** Local time as `YYYY-MM-DD HH:mm:ss`, for the supervisor log. */
export function formatLocalTime(date: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

export interface StepResult {
  ok: boolean;
  /** Why the step failed, for the notice. */
  detail?: string;
}

export interface RestartDeps {
  stopAll(): Promise<void>;
  sleep(ms: number): Promise<void>;
  /** Copies the current dist to dist.previous. */
  keepPrevious(): Promise<void>;
  build(): Promise<StepResult>;
  /** Puts dist.previous back as dist. False when there is no previous dist. */
  restorePrevious(): Promise<boolean>;
  clearStaleLock(): Promise<void>;
  startAll(): Promise<void>;
  /** Starts only `genesis run`, leaving the view as it is. */
  startRun(): Promise<void>;
  /** `genesis check` against the dist now in place. */
  check(): Promise<StepResult>;
  fileNotice(notice: { failure: string }): Promise<void>;
  log(line: string): void;
}

export type ExitOutcome = 'stopped' | 'restarted' | 'rolled-back';

/**
 * The one start sequence, for the first start and every lunch restart: keep dist.previous, build,
 * check, start. A failed build or check restores dist.previous, starts on it and files the notice.
 * `viewRunning` is true on a lunch restart, where only genesis run has exited.
 */
export async function startup(deps: RestartDeps, opts: { viewRunning: boolean }): Promise<'started' | 'rolled-back'> {
  const { log } = deps;
  log('Keeping the current dist as dist.previous');
  await deps.keepPrevious();
  log('Building (npm run build: orchestrator and web app)');
  const built = await deps.build();
  if (!built.ok) {
    const failure = built.detail ?? 'unknown failure';
    log(`Build failed: ${failure}. Restoring dist.previous`);
    const restored = await deps.restorePrevious();
    log(restored ? 'dist.previous restored' : 'No dist.previous to restore: starting on the current dist');
    await deps.clearStaleLock();
    // A running view keeps the old build; only genesis run starts again.
    await (opts.viewRunning ? deps.startRun() : deps.startAll());
    await deps.fileNotice({ failure });
    log('Needs-you notice filed');
    return 'rolled-back';
  }
  if (opts.viewRunning) {
    log('Stopping the view and test Headroom');
    await deps.stopAll();
    log(`Waiting ${RESTART_WAIT_MS / 1000} s`);
    await deps.sleep(RESTART_WAIT_MS);
  }
  await deps.clearStaleLock();
  log('Running genesis check');
  const checked = await deps.check();
  if (!checked.ok) {
    const failure = checked.detail ?? 'unknown failure';
    log(`Check failed: ${failure}. Restoring dist.previous`);
    const restored = await deps.restorePrevious();
    log(restored ? 'dist.previous restored' : 'No dist.previous to restore: starting on the current dist');
    await deps.clearStaleLock();
    log('Starting everything on the previous build');
    await deps.startAll();
    await deps.fileNotice({ failure });
    log('Needs-you notice filed');
    return 'rolled-back';
  }
  log('Starting everything');
  await deps.startAll();
  return 'started';
}

/** Logs a failure before anything started (login, Headroom, config) and files the notice. */
export async function reportStartupFailure(error: unknown, deps: Pick<RestartDeps, 'fileNotice' | 'log'>): Promise<void> {
  const failure = error instanceof Error ? error.message : String(error);
  deps.log(`Startup failed: ${failure}`);
  await deps.fileNotice({ failure });
  deps.log('Needs-you notice filed');
}

export const CRASH_RESTART_DELAY_MS = 30_000;
export const CRASH_MAX_RESTARTS = 3;
export const CRASH_WINDOW_MS = 10 * 60_000;

/** Records a crash at `now`; restarts while fewer than CRASH_MAX_RESTARTS restarts are in the window. */
export function planCrash(history: number[], now: number): { action: 'restart' | 'stop'; history: number[] } {
  const recent = history.filter((t) => now - t < CRASH_WINDOW_MS);
  if (recent.length >= CRASH_MAX_RESTARTS) return { action: 'stop', history: recent };
  return { action: 'restart', history: [...recent, now] };
}

/** Handles a crash of `genesis run` (any exit code but 75): restart after 30 s, or stop after too many. */
export async function onCrash(
  code: number,
  history: number[],
  now: number,
  deps: RestartDeps,
): Promise<{ outcome: 'restarted' | 'stopped'; history: number[] }> {
  const { log } = deps;
  const plan = planCrash(history, now);
  if (plan.action === 'stop') {
    const failure = `genesis run crashed (exit code ${code}) more than ${CRASH_MAX_RESTARTS} times in ${CRASH_WINDOW_MS / 60_000} minutes`;
    log(`${failure}: stopping everything`);
    await deps.fileNotice({ failure });
    log('Needs-you notice filed');
    await deps.stopAll();
    return { outcome: 'stopped', history: plan.history };
  }
  log(`genesis run exited with code ${code}: restarting in ${CRASH_RESTART_DELAY_MS / 1000} s (restart ${plan.history.length} of ${CRASH_MAX_RESTARTS})`);
  await deps.sleep(CRASH_RESTART_DELAY_MS);
  await deps.clearStaleLock();
  await deps.startRun();
  return { outcome: 'restarted', history: plan.history };
}

/**
 * Handles an exit of `genesis run`: code 75 (lunch) takes the same path as the first start, any
 * other code is a crash. `crash` carries the recent crash times; the new history is returned.
 */
export async function onGenesisExit(
  code: number,
  deps: RestartDeps,
  crash: { history: number[]; now: number },
): Promise<{ outcome: ExitOutcome; history: number[] }> {
  if (code !== DRAIN_RESTART_EXIT_CODE) return onCrash(code, crash.history, crash.now, deps);
  deps.log('Back from lunch (exit 75): building before anything is stopped');
  const started = await startup(deps, { viewRunning: true });
  return { outcome: started === 'started' ? 'restarted' : 'rolled-back', history: crash.history };
}

/**
 * Removes `.state/genesis-run.lock` unless a live process holds it.
 * Returns true when a lock file was removed.
 */
export function clearStaleLock(stateDir: string, isAlive?: (pid: number) => boolean): boolean {
  if (findActiveRun(stateDir, isAlive)) return false;
  const path = join(stateDir, RUN_LOCK_FILE);
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}
