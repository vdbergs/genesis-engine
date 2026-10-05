/**
 * Single-run lock: `genesis run` takes an exclusive lock file holding its PID and start time,
 * so a second run refuses to start while the first is alive.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const RUN_LOCK_FILE = 'genesis-run.lock';

export interface RunLockInfo {
  pid: number;
  startedAt: string;
}

export class RunLockHeldError extends Error {
  constructor(readonly holder: RunLockInfo) {
    super(`genesis is already running (pid ${holder.pid}, started ${holder.startedAt})`);
    this.name = 'RunLockHeldError';
  }
}

export interface RunLock {
  path: string;
  /** Removes the lock if it is still ours. Safe to call more than once. */
  release(): void;
}

export interface AcquireRunLockOptions {
  stateDir: string;
  pid?: number;
  now?: () => Date;
  isAlive?: (pid: number) => boolean;
  warn?: (message: string) => void;
}

export function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLock(path: string): RunLockInfo | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<RunLockInfo>;
    if (Number.isInteger(parsed.pid) && typeof parsed.startedAt === 'string') {
      return { pid: parsed.pid as number, startedAt: parsed.startedAt };
    }
  } catch {
    // Unreadable or malformed: treated as stale by the caller.
  }
  return undefined;
}

function tryCreate(path: string, body: string): boolean {
  try {
    writeFileSync(path, body, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

export function acquireRunLock(options: AcquireRunLockOptions): RunLock {
  const {
    stateDir,
    pid = process.pid,
    now = () => new Date(),
    isAlive = defaultIsAlive,
    warn = (message: string) => console.warn(message),
  } = options;
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, RUN_LOCK_FILE);
  const body = JSON.stringify({ pid, startedAt: now().toISOString() });

  if (!tryCreate(path, body)) {
    const holder = readLock(path);
    if (holder && isAlive(holder.pid)) throw new RunLockHeldError(holder);
    warn(
      holder
        ? `Replacing stale run lock (pid ${holder.pid} is not running, started ${holder.startedAt})`
        : 'Replacing stale run lock (unreadable lock file)',
    );
    rmSync(path, { force: true });
    if (!tryCreate(path, body)) {
      // Someone else took it between our remove and create.
      throw new RunLockHeldError(readLock(path) ?? { pid: -1, startedAt: 'unknown' });
    }
  }

  return {
    path,
    release() {
      if (readLock(path)?.pid === pid) rmSync(path, { force: true });
    },
  };
}

export interface LockSignalSource {
  once(signal: NodeJS.Signals, listener: () => void): unknown;
}

/**
 * Release the lock on SIGINT/SIGTERM and on process exit. When `exit` is given, a signal also
 * ends the process with it (for paths that have no shutdown handler of their own).
 */
export function installRunLock(
  lock: RunLock,
  source: LockSignalSource = process,
  exit?: (code: number) => void,
): void {
  source.once('exit' as NodeJS.Signals, () => lock.release());
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    source.once(sig, () => {
      lock.release();
      exit?.(0);
    });
  }
}
