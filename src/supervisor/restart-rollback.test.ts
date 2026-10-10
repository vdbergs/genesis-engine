import { describe, expect, it } from 'vitest';
import { restartHarness } from './restart-harness.js';
import { onGenesisExit } from './restart.js';

const lunch = { history: [], now: 0 };

describe('lunch restart rollback', () => {
  it('rolls back and starts the previous build when the health check fails', async () => {
    const h = restartHarness({ check: { ok: false, detail: 'check broke' } });
    expect((await onGenesisExit(75, h.deps, lunch)).outcome).toBe('rolled-back');

    const steps = h.steps();
    expect(steps).toEqual([
      'keepPrevious', 'build', 'stopAll', 'wait:10000', 'clearStaleLock', 'check',
      'restorePrevious', 'clearStaleLock', 'startAll', 'fileNotice',
    ]);
    expect(steps.indexOf('restorePrevious')).toBeLessThan(steps.indexOf('startAll'));
    expect(h.starts()).toEqual([{ step: 'startAll', buildId: 'previous' }]);
    expect(h.notices).toEqual(['check broke']);
  });

  it('does not claim the previous build when there is no dist.previous to restore', async () => {
    const h = restartHarness({ check: { ok: false, detail: 'check broke' }, restored: false });
    expect((await onGenesisExit(75, h.deps, lunch)).outcome).toBe('rolled-back');
    expect(h.starts()).toEqual([{ step: 'startAll', buildId: 'new' }]);
    expect(h.logLines).toContain('No dist.previous to restore: starting on the current dist');
  });

  it('starts nothing from the new build when the build fails', async () => {
    const h = restartHarness({ build: { ok: false, detail: 'tsc error' } });
    expect((await onGenesisExit(75, h.deps, lunch)).outcome).toBe('rolled-back');

    expect(h.starts().filter((e) => e.buildId === 'new')).toEqual([]);
    expect(h.starts()).toEqual([{ step: 'startRun', buildId: 'previous' }]);
    expect(h.steps()).not.toContain('stopAll');
    expect(h.steps()).not.toContain('check');
    expect(h.notices).toEqual(['tsc error']);
  });

  it('runs the steps in order and waits 10 s on the fake clock when all succeeds', async () => {
    const h = restartHarness();
    expect((await onGenesisExit(75, h.deps, lunch)).outcome).toBe('restarted');

    expect(h.steps()).toEqual(['keepPrevious', 'build', 'stopAll', 'wait:10000', 'clearStaleLock', 'check', 'startAll']);
    expect(h.clock()).toBe(h.waitMs);
    expect(h.waitMs).toBe(10_000);
    expect(h.starts()).toEqual([{ step: 'startAll', buildId: 'new' }]);
    expect(h.notices).toEqual([]);
  });
});
