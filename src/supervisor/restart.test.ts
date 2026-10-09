import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { RUN_LOCK_FILE } from '../run/lock.js';
import { clearStaleLock, formatLocalTime, onGenesisExit, planProcesses, type RestartDeps, type StepResult } from './restart.js';

function fakes(opts: { build?: StepResult; checks?: StepResult[]; restored?: boolean } = {}) {
  const calls: string[] = [];
  let sleptMs = 0;
  const checks = [...(opts.checks ?? [{ ok: true }])];
  const deps: RestartDeps = {
    stopAll: async () => void calls.push('stopAll'),
    sleep: async (ms) => {
      sleptMs = ms;
      calls.push('sleep');
    },
    keepPrevious: async () => void calls.push('keepPrevious'),
    build: async () => (calls.push('build'), opts.build ?? { ok: true }),
    restorePrevious: async () => (calls.push('restorePrevious'), opts.restored ?? true),
    clearStaleLock: async () => void calls.push('clearStaleLock'),
    startAll: async () => void calls.push('startAll'),
    startRun: async () => void calls.push('startRun'),
    check: async () => (calls.push('check'), checks.shift() ?? { ok: true }),
    fileNotice: async (n) => void calls.push(`fileNotice:${n.failure}`),
    log: () => undefined,
  };
  return { deps, calls, slept: () => sleptMs };
}

describe('onGenesisExit', () => {
  it('on exit 75 builds first, then stops, restarts the view and checks', async () => {
    const f = fakes();
    expect(await onGenesisExit(75, f.deps)).toBe('restarted');
    expect(f.calls).toEqual(['keepPrevious', 'build', 'stopAll', 'sleep', 'clearStaleLock', 'startAll', 'check']);
    expect(f.slept()).toBe(10_000);
  });

  it('keeps the old view running and files a notice when the build fails', async () => {
    const f = fakes({ build: { ok: false, detail: 'tsc error' } });
    expect(await onGenesisExit(75, f.deps)).toBe('rolled-back');
    expect(f.calls).toEqual(['keepPrevious', 'build', 'restorePrevious', 'clearStaleLock', 'startRun', 'fileNotice:tsc error']);
  });

  it('rolls back when genesis check fails, stopping the new start first', async () => {
    const f = fakes({ checks: [{ ok: false, detail: 'check broke' }, { ok: true }] });
    expect(await onGenesisExit(75, f.deps)).toBe('rolled-back');
    expect(f.calls.slice(7)).toEqual([
      'stopAll', 'restorePrevious', 'clearStaleLock', 'startAll', 'check', 'fileNotice:check broke',
    ]);
  });

  it('still starts genesis run and files the notice when there is no previous dist', async () => {
    const f = fakes({ build: { ok: false, detail: 'x' }, restored: false });
    expect(await onGenesisExit(75, f.deps)).toBe('rolled-back');
    expect(f.calls).toContain('startRun');
    expect(f.calls).not.toContain('startAll');
    expect(f.calls).not.toContain('stopAll');
    expect(f.calls).toContain('fileNotice:x');
    expect(f.calls).not.toContain('check');
  });

  it.each([0, 1, 130])('on exit %i only stops', async (code) => {
    const f = fakes();
    expect(await onGenesisExit(code, f.deps)).toBe('stopped');
    expect(f.calls).toEqual(['stopAll']);
  });
});

describe('planProcesses', () => {
  const mode = (enabled: boolean) =>
    testConfig({ experiments: { headroom_token_mode: { enabled, proxy: 'http://127.0.0.1:8789', arm: 'odd' } } });

  it('starts the token-test Headroom only while the experiment is enabled', () => {
    expect(planProcesses(mode(true))).toEqual(['genesis-run', 'view', 'headroom-token-test']);
    expect(planProcesses(mode(false))).toEqual(['genesis-run', 'view']);
    expect(planProcesses(testConfig({ experiments: undefined }))).toEqual(['genesis-run', 'view']);
  });
});

describe('formatLocalTime', () => {
  it('uses local date and time, zero padded', () => {
    expect(formatLocalTime(new Date(2026, 9, 9, 5, 4, 3))).toBe('2026-10-09 05:04:03');
  });
});

describe('clearStaleLock', () => {
  const lock = (pid: number) => {
    const dir = mkdtempSync(join(tmpdir(), 'sup-'));
    writeFileSync(join(dir, RUN_LOCK_FILE), JSON.stringify({ pid, startedAt: 't' }));
    return dir;
  };

  it('removes a lock whose process is dead', () => {
    const dir = lock(999999);
    expect(clearStaleLock(dir, () => false)).toBe(true);
    expect(existsSync(join(dir, RUN_LOCK_FILE))).toBe(false);
    rmSync(dir, { recursive: true });
  });

  it('keeps a lock held by a live process', () => {
    const dir = lock(42);
    expect(clearStaleLock(dir, () => true)).toBe(false);
    expect(existsSync(join(dir, RUN_LOCK_FILE))).toBe(true);
    rmSync(dir, { recursive: true });
  });
});
