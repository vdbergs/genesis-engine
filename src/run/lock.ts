/**
 * Single-run lock: `genesis run` takes an exclusive lock file holding its PID and start time,
 * so a second run refuses to start while the first is alive.
 */
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUN_LOCK_FILE = 'genesis-run.lock';

/**
 * The repo's `.state` folder (home of `board.db` and the run lock), for a module URL that sits
 * two levels under the repo root (`src/<dir>/file`). Defaults to this module, so `genesis run`
 * and `genesis check` always agree on the folder, and each worktree gets its own.
 */
export function boardStateDir(moduleUrl: string = import.meta.url): string {
  return join(dirname(fileURLToPath(moduleUrl)), '..', '..', '.state');
}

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

/** The live run holding the lock in `stateDir`, if any. A stale or unreadable lock is not active. */
export function findActiveRun(
  stateDir: string,
  isAlive: (pid: number) => boolean = defaultIsAlive,
): RunLockInfo | undefined {
  const holder = readLock(join(stateDir, RUN_LOCK_FILE));
  return holder && isAlive(holder.pid) ? holder : undefined;
}

/**
 * Publishes `body` at `path` only if nothing is there. The content goes to a private temp file
 * first and is hard-linked into place, so a reader never sees a half-written lock.
 */
function tryCreate(path: string, body: string): boolean {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, body);
  try {
    linkSync(tmp, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    rmSync(tmp, { force: true });
  }
}

const unknownHolder = (found: RunLockInfo | undefined): RunLockInfo =>
  found ?? { pid: -1, startedAt: 'unknown' };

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
  const startedAt = now().toISOString();
  const body = JSON.stringify({ pid, startedAt });

  if (!tryCreate(path, body)) {
    const holder = readLock(path);
    if (holder && isAlive(holder.pid)) throw new RunLockHeldError(holder);
    warn(
      holder
        ? `Taking over stale run lock from pid ${holder.pid} (not running, started ${holder.startedAt})`
        : 'Taking over stale run lock (unreadable lock file)',
    );
    // Re-check just before removing: if another run already replaced the stale lock, keep theirs.
    const current = readLock(path);
    if (current?.pid !== holder?.pid || current?.startedAt !== holder?.startedAt) {
      throw new RunLockHeldError(unknownHolder(current));
    }
    rmSync(path, { force: true });
    if (!tryCreate(path, body)) {
      // Someone else took it between our remove and create.
      throw new RunLockHeldError(unknownHolder(readLock(path)));
    }
  }

  // Confirm the lock is still ours (a racing replacement of the same stale lock could have won).
  const owner = readLock(path);
  if (owner?.pid !== pid || owner.startedAt !== startedAt) {
    throw new RunLockHeldError(unknownHolder(owner));
  }

  return {
    path,
    release() {
      if (readLock(path)?.pid === pid) rmSync(path, { force: true });
    },
  };
}

export interface RunLockIo {
  stderr: { write(text: string): unknown };
  setExitCode(code: number): void;
}

/**
 * Takes the lock for a CLI run. When another live run holds it, reports the reason on stderr,
 * asks for a non-zero exit code and returns undefined.
 */
export function acquireRunLockOrReport(
  options: AcquireRunLockOptions,
  io: RunLockIo,
): RunLock | undefined {
  try {
    return acquireRunLock(options);
  } catch (error) {
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    io.setExitCode(1);
    return undefined;
  }
}

export interface LockSignalSource {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  once(signal: 'exit', listener: () => void): unknown;
}

export interface InstallRunLockOptions {
  source?: LockSignalSource;
  /** Shuts the run down; the lock is released only after it finishes. */
  cleanup?: () => Promise<void> | void;
  exit?: (code: number) => void;
}

const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

/**
 * Release the lock when the process exits, and on SIGINT/SIGTERM run `cleanup`, release, then exit
 * with the conventional 128+signal code. Install it before startup work so an early signal still
 * ends the process.
 */
export function installRunLock(lock: RunLock, options: InstallRunLockOptions = {}): void {
  const { source = process, cleanup, exit = (code) => process.exit(code) } = options;
  source.once('exit', () => lock.release());
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    source.on(sig, () => {
      console.log(`\nReceived ${sig}, shutting down...`);
      void (async () => {
        try {
          await cleanup?.();
        } catch (error) {
          console.error('Shutdown error:', error);
        } finally {
          lock.release();
          exit(SIGNAL_EXIT_CODES[sig]);
        }
      })();
    });
  }
}
