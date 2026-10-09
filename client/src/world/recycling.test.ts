import { describe, expect, it } from 'vitest';
import { placeFactories } from './layout';
import { roadGraph } from './commuters';
import { planTown } from './town';
import { EMPTY_MS, RecyclingBin, RECYCLING_BIN_CAPACITY, RECYCLING_NODE } from './recycling';

const bin = (): RecyclingBin => {
  const b = new RecyclingBin();
  b.graph = roadGraph(planTown(placeFactories(['a'])));
  return b;
};
const reject = (n: number) => ({ proposalId: `p${n}`, timestamp: n });
/** Run long enough for every trip to finish. */
const settle = (b: RecyclingBin): void => {
  for (let i = 0; i < 200; i++) b.step(1000);
};

describe('RecyclingBin', () => {
  it('has a road from HQ to the recycling yard', () => {
    expect(bin().graph.nodes.has(RECYCLING_NODE)).toBe(true);
  });

  it('sends one figure from HQ to the yard for each of the first four rejections', () => {
    const b = bin();
    for (let n = 1; n <= 4; n++) {
      const trips = b.apply(reject(n));
      expect(trips.map((t) => t.kind)).toEqual(['figure']);
      expect(trips[0]!.path[0]).toBe('hq');
      expect(trips[0]!.path.at(-1)).toBe(RECYCLING_NODE);
      expect(b.count).toBe(n);
    }
  });

  it('sends the dumpster truck on the fifth, which empties the bin when it arrives', () => {
    const b = bin();
    for (let n = 1; n <= 4; n++) b.apply(reject(n));
    expect(b.apply(reject(5)).map((t) => t.kind)).toEqual(['figure', 'truck']);
    expect(b.count).toBe(RECYCLING_BIN_CAPACITY);
    settle(b);
    expect(b.count).toBe(0);
    expect(b.states()).toEqual([]);
  });

  it('keeps the truck at the bin while it empties', () => {
    const b = bin();
    for (let n = 1; n <= 5; n++) b.apply(reject(n));
    // Let the truck get there, then check it is still around a moment later.
    for (let i = 0; i < 100 && b.count > 0; i++) b.step(100);
    expect(b.count).toBe(0);
    expect(b.states().some((s) => s.kind === 'truck')).toBe(true);
    b.step(EMPTY_MS + 100);
    settle(b);
    expect(b.states()).toEqual([]);
  });

  it('starts counting again after the truck', () => {
    const b = bin();
    for (let n = 1; n <= 5; n++) b.apply(reject(n));
    settle(b);
    expect(b.apply(reject(6)).map((t) => t.kind)).toEqual(['figure']);
    expect(b.count).toBe(1);
  });

  it('counts a repeated event once', () => {
    const b = bin();
    b.apply(reject(1));
    expect(b.apply(reject(1))).toEqual([]);
    expect(b.count).toBe(1);
  });

  it('counts history without sending anyone', () => {
    const b = bin();
    for (let n = 1; n <= 7; n++) expect(b.apply(reject(n), false)).toEqual([]);
    expect(b.count).toBe(2);
    expect(b.states()).toEqual([]);
  });

  it('puts back the count after a restart: the rejections since the last emptying', () => {
    const b = bin();
    b.restore(7);
    expect(b.count).toBe(2);
    b.restore(5);
    expect(b.count).toBe(0);
    expect(b.states()).toEqual([]);
    b.restore(3);
    // Two more fill it to 5 and bring the truck.
    b.apply(reject(1));
    expect(b.apply(reject(2)).map((t) => t.kind)).toEqual(['figure', 'truck']);
    settle(b);
    expect(b.count).toBe(0);
  });

  it('skips the trips when there is no road, but still counts', () => {
    const b = new RecyclingBin();
    expect(b.apply(reject(1))).toEqual([]);
    expect(b.count).toBe(1);
  });

  it('shows the figure carrying the box on the way to the bin only', () => {
    const b = bin();
    b.apply(reject(1));
    b.step(1000);
    expect(b.states()[0]!.carrying).toBe(true);
    for (let i = 0; i < 100 && b.states()[0]?.carrying; i++) b.step(500);
    b.step(500);
    expect(b.states()[0]?.carrying ?? false).toBe(false);
  });
});
