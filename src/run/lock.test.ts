import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acquireRunLock,
  acquireRunLockOrReport,
  installRunLock,
  RunLockHeldError,
  RUN_LOCK_FILE,
} from './lock.js';

describe('run lock', () => {
  let stateDir: string;
  let lockPath: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'genesis-lock-'));
    lockPath = join(stateDir, RUN_LOCK_FILE);
  });
  afterEach(() => rmSync(stateDir, { recursive: true, force: true }));

  const writeLock = (pid: number) =>
    writeFileSync(lockPath, JSON.stringify({ pid, startedAt: '2026-10-05T10:00:00.000Z' }));

  it('refuses to start while a live process holds the lock', () => {
    writeLock(4242);
    expect(() => acquireRunLock({ stateDir, isAlive: () => true })).toThrow(RunLockHeldError);
    expect(() => acquireRunLock({ stateDir, isAlive: () => true })).toThrow(/already running/);
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).pid).toBe(4242);
  });

  it('replaces a stale lock and warns', () => {
    writeLock(4242);
    const warn = vi.fn();
    const lock = acquireRunLock({ stateDir, pid: 7, isAlive: () => false, warn });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/stale/i));
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).pid).toBe(7);
    lock.release();
  });

  it('replaces an unreadable lock', () => {
    writeFileSync(lockPath, 'garbage');
    const warn = vi.fn();
    acquireRunLock({ stateDir, warn });
    expect(warn).toHaveBeenCalled();
  });

  it('writes the pid and an ISO start time', () => {
    acquireRunLock({ stateDir });
    const body = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid: number; startedAt: string };
    expect(body.pid).toBe(process.pid);
    expect(new Date(body.startedAt).toISOString()).toBe(body.startedAt);
  });

  it('is removed on release, which is idempotent', () => {
    const lock = acquireRunLock({ stateDir });
    lock.release();
    expect(existsSync(lockPath)).toBe(false);
    expect(() => lock.release()).not.toThrow();
  });

  it('leaves a lock owned by another pid alone', () => {
    const lock = acquireRunLock({ stateDir, pid: 7 });
    writeLock(8);
    lock.release();
    expect(existsSync(lockPath)).toBe(true);
  });

  const fakeSource = () => {
    const handlers = new Map<string, () => void>();
    return {
      handlers,
      source: {
        on: (s: NodeJS.Signals, l: () => void) => handlers.set(s, l),
        once: (s: 'exit', l: () => void) => handlers.set(s, l),
      },
    };
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)('is removed on %s, after cleanup, with a non-zero exit', async (sig, code) => {
    const { handlers, source } = fakeSource();
    const exit = vi.fn();
    const lock = acquireRunLock({ stateDir });
    let existedDuringCleanup = false;
    const cleanup = vi.fn(async () => {
      await flush();
      existedDuringCleanup = existsSync(lockPath);
    });
    installRunLock(lock, { source, cleanup, exit });
    handlers.get(sig)!();
    await flush();
    await flush();
    expect(existedDuringCleanup).toBe(true);
    expect(existsSync(lockPath)).toBe(false);
    expect(exit).toHaveBeenCalledWith(code);
  });

  it('is removed and exits on a signal that arrives before cleanup is available', async () => {
    const { handlers, source } = fakeSource();
    const exit = vi.fn();
    const lock = acquireRunLock({ stateDir });
    installRunLock(lock, { source, exit });
    handlers.get('SIGINT')!();
    await flush();
    expect(existsSync(lockPath)).toBe(false);
    expect(exit).toHaveBeenCalledWith(130);
  });

  it('is removed on process exit', () => {
    const { handlers, source } = fakeSource();
    const lock = acquireRunLock({ stateDir });
    installRunLock(lock, { source });
    handlers.get('exit')!();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('reports a held lock on stderr with a non-zero exit code', () => {
    writeLock(4242);
    const stderr = { write: vi.fn() };
    const setExitCode = vi.fn();
    const lock = acquireRunLockOrReport({ stateDir, isAlive: () => true }, { stderr, setExitCode });
    expect(lock).toBeUndefined();
    expect(stderr.write).toHaveBeenCalledWith(expect.stringContaining('already running'));
    expect(setExitCode).toHaveBeenCalledWith(1);
  });
});
