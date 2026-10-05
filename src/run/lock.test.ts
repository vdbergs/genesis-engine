import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireRunLock, installRunLock, RunLockHeldError, RUN_LOCK_FILE } from './lock.js';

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

  it.each(['SIGINT', 'SIGTERM'] as const)('is removed on %s', (sig) => {
    const handlers = new Map<string, () => void>();
    const exit = vi.fn();
    const lock = acquireRunLock({ stateDir });
    installRunLock(lock, { once: (s, l) => handlers.set(s, l) }, exit);
    handlers.get(sig)!();
    expect(existsSync(lockPath)).toBe(false);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('is removed on process exit', () => {
    const handlers = new Map<string, () => void>();
    const lock = acquireRunLock({ stateDir });
    installRunLock(lock, { once: (s, l) => handlers.set(s, l) });
    handlers.get('exit')!();
    expect(existsSync(lockPath)).toBe(false);
  });
});
