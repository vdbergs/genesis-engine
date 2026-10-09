import { describe, expect, it } from 'vitest';
import type { Event } from '../events/types.js';
import { backoffMs, runHeadroomWatchdog, type HeadroomWatchdogOptions } from './headroom-watchdog.js';

const opts: HeadroomWatchdogOptions = {
  factory: 'o/r',
  intervalSeconds: 1,
  failureThreshold: 3,
  maxFailedRestarts: 3,
  backoffBaseMs: 100,
  backoffCapMs: 400,
  settleMs: 5,
};

/** Runs the loop on a fake clock; `health` answers each check in turn (the last answer repeats). */
async function run(health: boolean[], o: Partial<HeadroomWatchdogOptions> = {}, restartFails = false, maxChecks = health.length) {
  let clock = 0;
  let checks = 0;
  const restartArgs: unknown[][] = [];
  const events: Event[] = [];
  const needsYou: string[] = [];
  await runHeadroomWatchdog(
    {
      check: async () => health[Math.min(checks++, health.length - 1)],
      restart: async (...args: unknown[]) => {
        restartArgs.push(args);
        if (restartFails) throw new Error('boom');
      },
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      recordEvent: (e) => events.push(e),
      raiseNeedsYou: (reason) => {
        needsYou.push(reason);
      },
      shouldStop: () => checks >= maxChecks,
    },
    { ...opts, ...o },
  );
  return { restartArgs, events, needsYou, checks };
}

describe('headroom watchdog', () => {
  it('restarts exactly once after K failed checks in a row', async () => {
    const { restartArgs } = await run([false, false, false], {}, false, 3);
    expect(restartArgs).toHaveLength(1);
    expect(restartArgs[0]).toEqual([]); // no env or config handed over: the shaper setting is untouched
  });

  it('grows the gap between failed restarts and stops at the cap', async () => {
    const { events } = await run([false], { maxFailedRestarts: 99 }, true, 20);
    const times = events.map((e) => (e as { timestamp: number }).timestamp);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(gaps.slice(0, 4)).toEqual([100, 200, 400, 400]); // base*2^n, then the cap
    expect(new Set(gaps.slice(2)).size).toBe(1);
    expect(backoffMs(0, 100, 400)).toBe(100);
    expect(backoffMs(1, 100, 400)).toBe(200);
    expect(backoffMs(2, 100, 400)).toBe(400);
    expect(backoffMs(9, 100, 400)).toBe(400);
  });

  it('raises exactly one needs-you after M failed restarts, and no more', async () => {
    const { needsYou, events } = await run([false], { maxFailedRestarts: 2 }, true, 30);
    expect(events.length).toBeGreaterThan(4);
    expect(needsYou).toEqual(['headroom-down']);
  });

  it('a healthy check resets the failure counter', async () => {
    const { restartArgs } = await run([false, false, true, false, false], {}, false, 5);
    expect(restartArgs).toHaveLength(0);
  });

  it('writes a headroom_restart event per attempt with timestamp and outcome', async () => {
    const failed = await run([false], {}, true, 5);
    expect(failed.events).toHaveLength(failed.restartArgs.length);
    expect(failed.events[0]).toMatchObject({ kind: 'headroom_restart',
      reason: 'watchdog-restart',
      factory: 'o/r',
      attempt: 1,
      outcome: 'failed',
    });
    const ok = await run([false, false, false, true, true], {}, false, 5);
    expect(ok.events).toHaveLength(1);
    expect(ok.events[0]).toMatchObject({ kind: 'headroom_restart', reason: 'watchdog-restart', outcome: 'restarted' });
    expect(typeof (ok.events[0] as { timestamp: number }).timestamp).toBe('number');
  });
});
