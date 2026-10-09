// Headroom watchdog: polls the proxy health and restarts the service after repeated failures.
// Every side effect is injected, so the loop runs in tests with no clock, network or process.
import type { Event } from '../events/types.js';
import type { RestartFn } from './headroom.js';

export interface HeadroomWatchdogDeps {
  check: () => Promise<boolean>;
  /** Restarts the service. Takes no arguments: the service relaunch re-reads the shaper setting itself. */
  restart: RestartFn;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  recordEvent: (event: Event) => void;
  raiseNeedsYou: (reason: 'headroom-down') => Promise<void> | void;
  shouldStop: () => boolean;
}

export interface HeadroomWatchdogOptions {
  factory: string;
  /** Seconds between health checks. */
  intervalSeconds: number;
  /** Consecutive failed checks before a restart. */
  failureThreshold: number;
  /** Failed restarts before the single needs-you is raised. */
  maxFailedRestarts: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  /** Wait after a restart before the re-check that decides whether it worked. */
  settleMs: number;
  /** Give up on a restart that has not returned after this long; absent means wait for it. */
  restartTimeoutMs?: number;
}

export const WATCHDOG_DEFAULTS = {
  intervalSeconds: 30,
  failureThreshold: 3,
  maxFailedRestarts: 5,
  backoffBaseMs: 10_000,
  backoffCapMs: 300_000,
  // The service script waits 3s before it relaunches the proxy, which then needs time to listen.
  settleMs: 15_000,
} as const;

/** Wait after the n-th failed restart (0-based): doubles each time, up to the cap. */
export function backoffMs(n: number, baseMs: number, capMs: number): number {
  return Math.min(capMs, baseMs * 2 ** n);
}

export async function runHeadroomWatchdog(deps: HeadroomWatchdogDeps, opts: HeadroomWatchdogOptions): Promise<void> {
  let failures = 0;
  let failedRestarts = 0;
  let attempt = 0;
  let raised = false;

  const safeCheck = async (): Promise<boolean> => {
    try {
      return await deps.check();
    } catch {
      return false;
    }
  };

  const tryRestart = async (): Promise<'restarted' | 'failed' | 'timeout'> => {
    try {
      if (opts.restartTimeoutMs === undefined) {
        await deps.restart();
      } else {
        const result = await Promise.race([
          deps.restart().then(() => 'done' as const),
          deps.sleep(opts.restartTimeoutMs).then(() => 'timeout' as const),
        ]);
        if (result === 'timeout') return 'timeout';
      }
    } catch {
      return 'failed';
    }
    await deps.sleep(opts.settleMs);
    return (await safeCheck()) ? 'restarted' : 'failed';
  };

  while (!deps.shouldStop()) {
    if (await safeCheck()) {
      failures = 0;
      failedRestarts = 0;
      raised = false;
      await deps.sleep(opts.intervalSeconds * 1000);
      continue;
    }
    failures += 1;
    if (failures < opts.failureThreshold) {
      await deps.sleep(opts.intervalSeconds * 1000);
      continue;
    }

    attempt += 1;
    const outcome = await tryRestart();
    deps.recordEvent({
      kind: 'headroom_restart',
      reason: 'watchdog-restart',
      factory: opts.factory,
      attempt,
      outcome,
      timestamp: deps.now(),
    });
    if (outcome === 'restarted') {
      failures = 0;
      failedRestarts = 0;
      raised = false;
      await deps.sleep(opts.intervalSeconds * 1000);
      continue;
    }
    const wait = backoffMs(failedRestarts, opts.backoffBaseMs, opts.backoffCapMs);
    failedRestarts += 1;
    if (failedRestarts >= opts.maxFailedRestarts && !raised) {
      raised = true;
      try {
        await deps.raiseNeedsYou('headroom-down');
      } catch {
        raised = false; // retry on the next failed restart
      }
    }
    // failures stays at the threshold: the next failed check restarts again, after the longer wait.
    await deps.sleep(wait);
  }
}
