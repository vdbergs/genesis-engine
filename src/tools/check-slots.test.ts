import { afterEach, describe, expect, it } from 'vitest';
import { checkSlots, setParallelChecks, withCheckSlot } from './check-slots.js';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('withCheckSlot', () => {
  afterEach(() => setParallelChecks(undefined));

  it('runs at most the limit at once; the rest wait their turn, oldest first', async () => {
    setParallelChecks(2);
    const gates = [deferred(), deferred(), deferred()];
    const started: number[] = [];
    const waited: number[] = [];
    const runs = gates.map((g, i) =>
      withCheckSlot(
        async () => {
          started.push(i);
          await g.promise;
          return i;
        },
        () => waited.push(i),
      ),
    );
    await tick();
    expect(started).toEqual([0, 1]);
    expect(waited).toEqual([2]);
    expect(checkSlots()).toMatchObject({ limit: 2, running: 2, waiting: 1 });

    gates[0]!.resolve();
    await tick();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    gates[1]!.resolve();
    gates[2]!.resolve();
    expect(await Promise.all(runs)).toEqual([0, 1, 2]);
    expect(checkSlots()).toMatchObject({ running: 0, waiting: 0 });
  });

  it('frees the slot when a check fails', async () => {
    setParallelChecks(1);
    await expect(withCheckSlot(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await withCheckSlot(async () => 'next')).toBe('next');
  });
});
