/**
 * Run scheduler: starts genesis runs on a configurable interval.
 *
 * Every interval, checks if a run is already active. If not, starts a new run.
 * Logs each start and skip to the event log with a reason. Does nothing unless the
 * trigger is 'internal' (the default 'cubefarm' leaves starting runs to the outside).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import type { RunScheduledEvent } from '../events/types.js';
import { findActiveRun } from './lock.js';

export interface RunSchedulerOptions {
  /** The factory identifier. */
  factoryId: string;
  /** Which service triggers runs; the scheduler does nothing unless this is 'internal'. */
  trigger?: 'cubefarm' | 'internal';
  /** Interval in milliseconds to check and potentially start a run. */
  intervalMs: number;
  /** Path to state directory (holds the run lock). */
  stateDir: string;
  /** Command and leading args that start the CLI; `run --once` is appended. Defaults to `genesis`. */
  command?: [string, ...string[]];
  /** Records run_scheduled events. */
  eventLog?: { record(event: RunScheduledEvent): void };
  /** Process spawner for testing. */
  spawn?: typeof spawn;
  /** Liveness check for the lock holder, for testing. */
  isAlive?: (pid: number) => boolean;
  /** Clock for testing. */
  now?: () => number;
  /** Logger for testing. */
  log?: (line: string) => void;
}

export interface RunSchedule {
  start(): void;
  stop(): Promise<void>;
  /** One scheduling check; the interval calls this, tests call it directly. */
  tick(): Promise<void>;
}

/**
 * Creates a run scheduler that starts genesis runs on an interval.
 */
export function createRunSchedule(options: RunSchedulerOptions): RunSchedule {
  const {
    factoryId,
    trigger = 'cubefarm',
    intervalMs,
    stateDir,
    command: [bin, ...binArgs] = ['genesis'],
    eventLog,
    spawn: spawnImpl = spawn,
    isAlive,
    now = () => Date.now(),
    log = console.log,
  } = options;

  let timer: NodeJS.Timeout | null = null;
  let running = false;
  /** The child we spawned, until it exits: it may not hold the run lock yet. */
  let child: ChildProcess | null = null;

  const recordEvent = (action: 'start' | 'skip', reason: string): void => {
    eventLog?.record({
      kind: 'run_scheduled',
      factory: factoryId,
      action,
      reason,
      timestamp: now(),
    });
  };

  const tick = async (): Promise<void> => {
    if (trigger !== 'internal' || running) return;
    running = true;

    try {
      const activeRun = findActiveRun(stateDir, isAlive);
      if (activeRun) {
        recordEvent('skip', 'active-run');
        log(`Run scheduler: skip, active-run (pid ${activeRun.pid})`);
        return;
      }

      if (child) {
        recordEvent('skip', 'active-run');
        log(`Run scheduler: skip, active-run (spawned pid ${child.pid})`);
        return;
      }

      // The child takes the run lock itself, so two starts can never overlap.
      const spawned = spawnImpl(bin, [...binArgs, 'run', '--once'], {
        stdio: 'inherit',
        detached: false,
      });
      // A missing binary arrives as an async 'error' event, not a throw.
      spawned.once('error', (error: Error) => {
        if (child === spawned) child = null;
        recordEvent('skip', 'spawn-failed');
        log(`Run scheduler: spawn failed: ${error.message}`);
      });
      spawned.once('exit', () => {
        if (child === spawned) child = null;
      });
      child = spawned;
      spawned.unref?.();
      recordEvent('start', 'scheduled');
      log('Run scheduler: started a new run');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`Run scheduler: error: ${message}`);
    } finally {
      running = false;
    }
  };

  return {
    start() {
      if (trigger !== 'internal' || timer !== null) return;
      timer = setInterval(() => {
        void tick();
      }, intervalMs);
    },

    async stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },

    tick,
  };
}
