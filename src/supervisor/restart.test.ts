import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { RUN_LOCK_FILE } from '../run/lock.js';
import {
  clearStaleLock,
  formatLocalTime,
  onCrash,
  onGenesisExit,
  planProcesses,
  reportStartupFailure,
  startup,
  type RestartDeps,
  type StepResult,
} from './restart.js';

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
  const noCrashes = { history: [], now: 0 };

  it('on exit 75 builds first, then stops, restarts the view and checks', async () => {
    const f = fakes();
    expect((await onGenesisExit(75, f.deps, noCrashes)).outcome).toBe('restarted');
    expect(f.calls).toEqual(['keepPrevious', 'build', 'stopAll', 'sleep', 'clearStaleLock', 'check', 'startAll']);
    expect(f.slept()).toBe(10_000);
  });

  it('keeps the old view running and files a notice when the build fails', async () => {
    const f = fakes({ build: { ok: false, detail: 'tsc error' } });
    expect((await onGenesisExit(75, f.deps, noCrashes)).outcome).toBe('rolled-back');
    expect(f.calls).toEqual(['keepPrevious', 'build', 'restorePrevious', 'clearStaleLock', 'startRun', 'fileNotice:tsc error']);
  });

  it('rolls back when genesis check fails, before anything new is started', async () => {
    const f = fakes({ checks: [{ ok: false, detail: 'check broke' }] });
    expect((await onGenesisExit(75, f.deps, noCrashes)).outcome).toBe('rolled-back');
    expect(f.calls.slice(5)).toEqual(['check', 'restorePrevious', 'clearStaleLock', 'startAll', 'fileNotice:check broke']);
  });

  it('still starts genesis run and files the notice when there is no previous dist', async () => {
    const f = fakes({ build: { ok: false, detail: 'x' }, restored: false });
    expect((await onGenesisExit(75, f.deps, noCrashes)).outcome).toBe('rolled-back');
    expect(f.calls).toContain('startRun');
    expect(f.calls).not.toContain('startAll');
    expect(f.calls).not.toContain('stopAll');
    expect(f.calls).toContain('fileNotice:x');
    expect(f.calls).not.toContain('check');
  });

  it.each([0, 1, 130])('on exit %i restarts genesis run after 30 s instead of stopping', async (code) => {
    const f = fakes();
    const r = await onGenesisExit(code, f.deps, { history: [], now: 1000 });
    expect(r).toEqual({ outcome: 'restarted', history: [1000] });
    expect(f.slept()).toBe(30_000);
    expect(f.calls).toEqual(['sleep', 'clearStaleLock', 'startRun']);
  });

  it('notifies and stops on the fourth crash in 10 minutes', async () => {
    const f = fakes();
    const r = await onGenesisExit(1, f.deps, { history: [0, 60_000, 120_000], now: 180_000 });
    expect(r.outcome).toBe('stopped');
    expect(f.calls).toEqual([expect.stringContaining('fileNotice:genesis run crashed (exit code 1)'), 'stopAll']);
  });
});

describe('startup', () => {
  it('first start: a failed build restores dist.previous, starts on it and notifies', async () => {
    const f = fakes({ build: { ok: false, detail: 'tsc error' } });
    expect(await startup(f.deps, { viewRunning: false })).toBe('rolled-back');
    expect(f.calls).toEqual(['keepPrevious', 'build', 'restorePrevious', 'clearStaleLock', 'startAll', 'fileNotice:tsc error']);
  });

  it('first start: a failed check restores dist.previous, starts on it and notifies', async () => {
    const f = fakes({ checks: [{ ok: false, detail: 'check broke' }] });
    expect(await startup(f.deps, { viewRunning: false })).toBe('rolled-back');
    expect(f.calls).toEqual([
      'keepPrevious', 'build', 'clearStaleLock', 'check', 'restorePrevious', 'clearStaleLock', 'startAll', 'fileNotice:check broke',
    ]);
  });

  it('first start: builds, checks and starts without stopping anything', async () => {
    const f = fakes();
    expect(await startup(f.deps, { viewRunning: false })).toBe('started');
    expect(f.calls).toEqual(['keepPrevious', 'build', 'clearStaleLock', 'check', 'startAll']);
  });
});

describe('reportStartupFailure', () => {
  it('logs the failure and files one notice', async () => {
    const lines: string[] = [];
    const notices: string[] = [];
    await reportStartupFailure(new Error('Headroom is not running'), {
      log: (l) => void lines.push(l),
      fileNotice: async (n) => void notices.push(n.failure),
    });
    expect(lines).toEqual(['Startup failed: Headroom is not running', 'Needs-you notice filed']);
    expect(notices).toEqual(['Headroom is not running']);
  });
});

describe('onCrash', () => {
  const MIN = 60_000;

  it('restarts genesis run after 30 s', async () => {
    const f = fakes();
    const r = await onCrash(1, [], 1000, f.deps);
    expect(r.outcome).toBe('restarted');
    expect(f.slept()).toBe(30_000);
    expect(f.calls).toEqual(['sleep', 'clearStaleLock', 'startRun']);
  });

  it('notifies and stops on the fourth crash in 10 minutes', async () => {
    const f = fakes();
    let history: number[] = [];
    const outcomes: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await onCrash(1, history, i * MIN, f.deps);
      history = r.history;
      outcomes.push(r.outcome);
    }
    expect(outcomes).toEqual(['restarted', 'restarted', 'restarted', 'stopped']);
    expect(f.calls.filter((c) => c === 'startRun')).toHaveLength(3);
    expect(f.calls.slice(-2)).toEqual([expect.stringContaining('fileNotice:'), 'stopAll']);
  });

  it('does not stop when the crashes are spread over more than 10 minutes', async () => {
    const f = fakes();
    let history: number[] = [];
    for (let i = 0; i < 4; i++) history = (await onCrash(1, history, i * 6 * MIN, f.deps)).history;
    expect(f.calls).not.toContain('stopAll');
    expect(f.calls.filter((c) => c === 'startRun')).toHaveLength(4);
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
