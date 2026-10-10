/**
 * Test harness for the restart logic: stubbed stop, build, start and check steps that record
 * every call in order, and a fake clock. No process, disk or network is touched.
 */
import { RESTART_WAIT_MS, type RestartDeps, type StepResult } from './restart.js';

export type BuildId = 'new' | 'previous';

export interface RestartEvent {
  step: string;
  /** The build that was in place (or being started) when the step ran. */
  buildId: BuildId;
}

export interface HarnessOptions {
  build?: StepResult;
  check?: StepResult;
  /** False when there is no dist.previous to restore. */
  restored?: boolean;
}

export function restartHarness(opts: HarnessOptions = {}) {
  const events: RestartEvent[] = [];
  const logLines: string[] = [];
  const notices: string[] = [];
  let current: BuildId = 'new';
  let now = 0;
  const record = (step: string): void => void events.push({ step, buildId: current });

  const deps: RestartDeps = {
    stopAll: async () => record('stopAll'),
    sleep: async (ms) => {
      now += ms;
      record(`wait:${ms}`);
    },
    keepPrevious: async () => record('keepPrevious'),
    build: async () => (record('build'), opts.build ?? { ok: true }),
    restorePrevious: async () => {
      const restored = opts.restored ?? true;
      if (restored) current = 'previous';
      record('restorePrevious');
      return restored;
    },
    clearStaleLock: async () => record('clearStaleLock'),
    startAll: async () => record('startAll'),
    startRun: async () => record('startRun'),
    check: async () => (record('check'), opts.check ?? { ok: true }),
    fileNotice: async (n) => {
      notices.push(n.failure);
      record('fileNotice');
    },
    log: (line) => void logLines.push(line),
  };

  return {
    deps,
    events,
    notices,
    logLines,
    steps: (): string[] => events.map((e) => e.step),
    /** Fake clock: milliseconds slept so far. */
    clock: (): number => now,
    /** Events that started something. */
    starts: (): RestartEvent[] => events.filter((e) => e.step === 'startAll' || e.step === 'startRun'),
    waitMs: RESTART_WAIT_MS,
  };
}
