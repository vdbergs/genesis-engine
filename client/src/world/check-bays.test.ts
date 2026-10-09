import { describe, expect, it } from 'vitest';
import { CHECK_BAYS, CheckBays } from './check-bays';

const run = (bays: CheckBays, events: ['queued' | 'started' | 'ended', number][]): void => {
  for (const [phase, id] of events) bays.apply({ phase, id, ticket: id });
};
const ids = (cars: ({ id: number } | null)[]): (number | null)[] => cars.map((c) => c?.id ?? null);

describe('CheckBays', () => {
  it('shows 3 occupied bays and a queue of 2 in event order', () => {
    const bays = new CheckBays();
    run(bays, [['started', 1], ['started', 2], ['started', 3], ['queued', 5], ['queued', 4]]);
    const view = bays.view();
    expect(view.occupied).toBe(3);
    expect(ids(view.bays)).toEqual([1, 2, 3]);
    expect(ids(view.queue)).toEqual([5, 4]);
  });

  it('frees a bay on a check end and moves the first queued ticket into it', () => {
    const bays = new CheckBays();
    run(bays, [['started', 1], ['started', 2], ['started', 3], ['queued', 4], ['queued', 5], ['ended', 2]]);
    expect(ids(bays.view().bays)).toEqual([1, 4, 3]);
    expect(ids(bays.view().queue)).toEqual([5]);
    // The start the server sends for it afterwards changes nothing.
    run(bays, [['started', 4]]);
    expect(ids(bays.view().bays)).toEqual([1, 4, 3]);
    expect(ids(bays.view().queue)).toEqual([5]);
  });

  it('leaves a bay free when nothing waits', () => {
    const bays = new CheckBays();
    run(bays, [['started', 1], ['ended', 1]]);
    expect(bays.view()).toMatchObject({ occupied: 0, queue: [] });
  });

  it('takes a started ticket out of the queue from wherever it stood, and only that ticket', () => {
    const bays = new CheckBays();
    run(bays, [['queued', 1], ['queued', 2], ['queued', 3], ['started', 2]]);
    expect(ids(bays.view().bays)).toEqual([2, null, null]);
    expect(ids(bays.view().queue)).toEqual([1, 3]);
  });

  it('never shows more than 3 occupied bays, whatever the events', () => {
    const bays = new CheckBays();
    let seed = 7;
    const next = (n: number): number => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    for (let i = 0; i < 2000; i++) {
      bays.apply({ phase: (['queued', 'started', 'ended'] as const)[next(3)]!, id: next(12) });
      const view = bays.view();
      expect(view.bays).toHaveLength(CHECK_BAYS);
      expect(view.occupied).toBeLessThanOrEqual(CHECK_BAYS);
      const all = [...ids(view.bays), ...ids(view.queue)].filter((x) => x !== null);
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('ignores repeats, and a check that already ended', () => {
    const bays = new CheckBays();
    run(bays, [['started', 1], ['started', 1], ['queued', 2], ['queued', 2], ['ended', 1], ['started', 1], ['queued', 1]]);
    expect(ids(bays.view().bays)).toEqual([2, null, null]);
    expect(bays.view().queue).toEqual([]);
  });

  it('keeps a start with no free bay waiting in view (more checks run than bays)', () => {
    const bays = new CheckBays();
    run(bays, [['started', 1], ['started', 2], ['started', 3], ['started', 4]]);
    expect(bays.view().occupied).toBe(3);
    expect(ids(bays.view().queue)).toEqual([4]);
  });
});
