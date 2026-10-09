import { describe, expect, it, vi } from 'vitest';
import type { ChiefEngineer, Snapshot } from './index.js';
import { createChiefEngineerSchedule } from './schedule.js';

describe('Chief Engineer schedule while draining', () => {
  it('does not tick while draining, and ticks again once the drain is cancelled', async () => {
    const tick = vi.fn(async () => []);
    const snapshot = vi.fn(async () => ({}) as Snapshot);
    let draining = true;
    const schedule = createChiefEngineerSchedule({
      engineer: { tick } as unknown as ChiefEngineer,
      snapshot,
      log: () => undefined,
      isDraining: () => draining,
    });

    expect(await schedule.wake()).toEqual([]);
    expect(tick).not.toHaveBeenCalled();

    draining = false;
    await schedule.wake();
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('skips a wake-up queued before the drain began', async () => {
    const tick = vi.fn(async () => []);
    let draining = false;
    const schedule = createChiefEngineerSchedule({
      engineer: { tick } as unknown as ChiefEngineer,
      // The drain starts while the first wake-up runs; the second is already queued.
      snapshot: async () => {
        draining = true;
        return {} as Snapshot;
      },
      log: () => undefined,
      isDraining: () => draining,
    });

    await Promise.all([schedule.wake(), schedule.wake()]);
    expect(tick).toHaveBeenCalledTimes(1);
  });
});
