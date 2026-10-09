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

/** Handles the exit of `genesis run`: only a drain (code 75) restarts, anything else stops. */
export async function onGenesisExit(code: number, deps: RestartDeps): Promise<ExitOutcome> {
  const { log } = deps;
  if (code !== DRAIN_RESTART_EXIT_CODE) {
    log(`genesis run exited with code ${code}: stopping everything`);
    await deps.stopAll();
    return 'stopped';
  }
  log('Back from lunch (exit 75): building before anything is stopped');
  log('Keeping the current dist as dist.previous');
  await deps.keepPrevious();
  log('Building (npm run build)');
  let result = await deps.build();
  if (!result.ok) {
    // The view keeps running on the old build; only genesis run (already exited) starts again.
    const buildFailure = result.detail ?? 'unknown failure';
    log(`Build failed: ${buildFailure}. Restoring dist.previous, the view keeps running`);
    const restored = await deps.restorePrevious();
    log(restored ? 'dist.previous restored' : 'No dist.previous to restore');
    await deps.clearStaleLock();
    await deps.startRun();
    await deps.fileNotice({ failure: buildFailure });
    log('Needs-you notice filed');
    return 'rolled-back';
  }
  log('Stopping the view and test Headroom');
  await deps.stopAll();
  log(`Waiting ${RESTART_WAIT_MS / 1000} s`);
  await deps.sleep(RESTART_WAIT_MS);
  await deps.clearStaleLock();
  log('Starting everything');
  await deps.startAll();
  log('Running genesis check');
  result = await deps.check();
  if (result.ok) {
    log('Restart done');
    return 'restarted';
  }
  log('Stopping everything for the roll back');
  await deps.stopAll();
  const failure = result.detail ?? 'unknown failure';
  log(`Failed: ${failure}. Restoring dist.previous`);
  const restored = await deps.restorePrevious();
  log(restored ? 'dist.previous restored' : 'No dist.previous to restore: starting on the current dist');
  await deps.clearStaleLock();
  await deps.startAll();
  if (restored) {
    const again = await deps.check();
    log(again.ok ? 'genesis check passes on dist.previous' : `genesis check FAILS on dist.previous: ${again.detail ?? ''}`);
  }
  await deps.fileNotice({ failure });
  log('Needs-you notice filed');
  return 'rolled-back';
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
