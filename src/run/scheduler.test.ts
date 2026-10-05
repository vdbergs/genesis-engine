import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunScheduledEvent } from '../events/types.js';
import { RUN_LOCK_FILE } from './lock.js';
import { createRunSchedule, type RunSchedulerOptions } from './scheduler.js';

const fakeChild = () => Object.assign(new EventEmitter(), { pid: 1, unref: vi.fn() });

describe('run scheduler', () => {
  let stateDir: string;
  let events: RunScheduledEvent[];
  let spawnFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    stateDir = mkdtempSync(join(tmpdir(), 'genesis-sched-'));
    events = [];
    spawnFn = vi.fn(() => fakeChild());
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(stateDir, { recursive: true, force: true });
  });

  const make = (extra: Partial<RunSchedulerOptions> = {}) =>
    createRunSchedule({
      factoryId: 'f',
      trigger: 'internal',
      intervalMs: 100,
      stateDir,
      eventLog: { record: (e) => events.push(e) },
      spawn: spawnFn as unknown as RunSchedulerOptions['spawn'],
      isAlive: () => true,
      log: () => {},
      ...extra,
    });

  const holdLock = () =>
    writeFileSync(
      join(stateDir, RUN_LOCK_FILE),
      JSON.stringify({ pid: 4242, startedAt: new Date(0).toISOString() }),
    );

  it('starts a run each time the interval passes', async () => {
    const schedule = make();
    schedule.start();
    expect(spawnFn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(100);
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(spawnFn).toHaveBeenCalledWith('genesis', ['run', '--once'], expect.any(Object));

    for (let i = 0; i < 2; i += 1) {
      spawnFn.mock.results[i].value.emit('exit', 0);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(spawnFn).toHaveBeenCalledTimes(3);
    expect(events.map((e) => [e.action, e.reason])).toEqual([
      ['start', 'scheduled'],
      ['start', 'scheduled'],
      ['start', 'scheduled'],
    ]);
    await schedule.stop();
  });

  it('skips and logs active-run when a run is active', async () => {
    holdLock();
    const schedule = make();
    schedule.start();
    await vi.advanceTimersByTimeAsync(100);

    expect(spawnFn).not.toHaveBeenCalled();
    expect(events).toEqual([
      {
        kind: 'run_scheduled',
        factory: 'f',
        action: 'skip',
        reason: 'active-run',
        timestamp: 1100,
      },
    ]);
    await schedule.stop();
  });

  it('treats a lock whose process is gone as not active', async () => {
    holdLock();
    await make({ isAlive: () => false }).tick();
    expect(spawnFn).toHaveBeenCalledTimes(1);
  });

  it('never starts a run when the trigger is cubefarm', async () => {
    const schedule = make({ trigger: 'cubefarm' });
    schedule.start();
    await vi.advanceTimersByTimeAsync(1000);
    await schedule.tick();

    expect(spawnFn).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    await schedule.stop();
  });

  it('logs a spawn failure without throwing', async () => {
    const log = vi.fn();
    spawnFn.mockImplementation(() => {
      throw new Error('spawn failed');
    });
    await make({ log }).tick();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('spawn failed'));
  });

  it('skips with active-run while its own child has not exited', async () => {
    const schedule = make();
    await schedule.tick();
    await schedule.tick();
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(events.map((e) => [e.action, e.reason])).toEqual([
      ['start', 'scheduled'],
      ['skip', 'active-run'],
    ]);
  });

  it('starts the run through the configured command', async () => {
    await make({ command: ['node', 'cli.js'] }).tick();
    expect(spawnFn).toHaveBeenCalledWith('node', ['cli.js', 'run', '--once'], expect.any(Object));
  });

  it('logs an async spawn error and records it as a skip', async () => {
    const log = vi.fn();
    const schedule = make({ log });
    await schedule.tick();
    spawnFn.mock.results[0].value.emit('error', new Error('spawn genesis ENOENT'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ENOENT'));
    expect(events.at(-1)).toMatchObject({ action: 'skip', reason: 'spawn-failed' });
    await schedule.tick();
    expect(spawnFn).toHaveBeenCalledTimes(2);
  });
});
