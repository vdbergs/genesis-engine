import { afterEach, describe, expect, it } from 'vitest';
import { checkSlots, setCheckSlotReporter, setParallelChecks, withCheckSlot } from './check-slots.js';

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

  it('reports queue, start and end in order, and still holds the limit', async () => {
    setParallelChecks(1);
    const reports: string[] = [];
    setCheckSlotReporter((r) => reports.push(`${r.phase}:${r.ticket ?? '-'}`));
    try {
      const gate = deferred();
      const first = withCheckSlot(() => gate.promise, undefined, undefined, 7);
      const second = withCheckSlot(async () => 'b', undefined, undefined, 8);
      const third = withCheckSlot(async () => 'c');
      await tick();
      expect(reports).toEqual(['started:7', 'queued:8', 'queued:-']);
      expect(checkSlots()).toMatchObject({ running: 1, waiting: 2 });
      gate.resolve();
      await Promise.all([first, second, third]);
      expect(reports).toEqual([
        'started:7', 'queued:8', 'queued:-', 'ended:7', 'started:8', 'ended:8', 'started:-', 'ended:-',
      ]);
    } finally {
      setCheckSlotReporter(undefined);
    }
  });

  it('runs an exclusive check alone: it waits for the others, and the checks behind it wait for it', async () => {
    setParallelChecks(2);
    const order: string[] = [];
    const first = deferred();
    const alone = deferred();
    const a = withCheckSlot(async () => {
      order.push('a');
      await first.promise;
    });
    const x = withCheckSlot(
      async () => {
        order.push('x');
        await alone.promise;
      },
      undefined,
      undefined,
      undefined,
      { exclusive: true },
    );
    const b = withCheckSlot(async () => {
      order.push('b');
    });
    await tick();
    // A slot is free, but the exclusive check waits for "a", and "b" queues behind it.
    expect(order).toEqual(['a']);
    first.resolve();
    await tick();
    await tick();
    expect(order).toEqual(['a', 'x']);
    expect(checkSlots()).toMatchObject({ running: 1, waiting: 1 });
    alone.resolve();
    await Promise.all([a, x, b]);
    expect(order).toEqual(['a', 'x', 'b']);
    expect(checkSlots()).toMatchObject({ running: 0, waiting: 0 });
  });

  it('frees the slot when a check fails', async () => {
    setParallelChecks(1);
    await expect(withCheckSlot(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await withCheckSlot(async () => 'next')).toBe('next');
  });
});
