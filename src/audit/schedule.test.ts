import { describe, expect, it, vi } from 'vitest';
import { createAuditSchedule } from './schedule.js';

const MIN = 60_000;
const INTERVAL = 120 * MIN;

function setup(flags: { draining?: boolean; paused?: boolean } = {}) {
  let clock = 1_000_000;
  const runAudit = vi.fn(async (since: number) => void since);
  const log = vi.fn();
  const schedule = createAuditSchedule({
    runAudit,
    intervalMs: INTERVAL,
    now: () => clock,
    isDraining: () => flags.draining === true,
    isPaused: () => flags.paused === true,
    log,
  });
  return { schedule, runAudit, log, advance: (ms: number) => (clock += ms), flags, clock: () => clock };
}

describe('AuditSchedule', () => {
  it('does not audit at startup: the first run is one interval later, then every interval', async () => {
    const t = setup();
    const startedAt = t.clock();
    await t.schedule.wake();
    expect(t.runAudit).not.toHaveBeenCalled();

    t.advance(INTERVAL - 1);
    await t.schedule.wake();
    expect(t.runAudit).not.toHaveBeenCalled();

    t.advance(1);
    await t.schedule.wake();
    expect(t.runAudit).toHaveBeenCalledTimes(1);
    expect(t.runAudit).toHaveBeenLastCalledWith(startedAt);

    // Not again until the next interval, and the next period starts where the last ended.
    t.advance(INTERVAL - 1);
    await t.schedule.wake();
    expect(t.runAudit).toHaveBeenCalledTimes(1);
    t.advance(1);
    await t.schedule.wake();
    expect(t.runAudit).toHaveBeenCalledTimes(2);
    expect(t.runAudit).toHaveBeenLastCalledWith(startedAt + INTERVAL);
  });

  it('skips while draining or paused, and runs once that clears', async () => {
    const t = setup({ draining: true });
    t.advance(INTERVAL);
    await t.schedule.wake();
    t.flags.draining = false;
    t.flags.paused = true;
    await t.schedule.wake();
    expect(t.runAudit).not.toHaveBeenCalled();
    t.flags.paused = false;
    await t.schedule.wake();
    expect(t.runAudit).toHaveBeenCalledTimes(1);
  });

  it('logs a failing run and waits for the next interval instead of retrying', async () => {
    const t = setup();
    t.runAudit.mockRejectedValueOnce(new Error('boom'));
    t.advance(INTERVAL);
    await t.schedule.wake();
    expect(t.log).toHaveBeenCalledWith('Audit: run failed: boom');
    await t.schedule.wake();
    expect(t.runAudit).toHaveBeenCalledTimes(1);
  });

  it('does nothing after stop', async () => {
    const t = setup();
    await t.schedule.stop();
    t.advance(INTERVAL);
    await t.schedule.wake();
    expect(t.runAudit).not.toHaveBeenCalled();
  });
});
