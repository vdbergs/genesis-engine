import { describe, expect, it } from 'vitest';
import { storeSource } from './source';
import { WorldStore } from '../data/store';
import { quietSnapshot } from '@world/fixtures';

describe('storeSource', () => {
  it('reads usage, events and connection from the store, not a fixture', () => {
    const store = new WorldStore();
    const source = storeSource(store);
    expect(source.connection()).toBe('connecting');
    expect(source.snapshot().events).toEqual([]);

    const live = {
      ...quietSnapshot,
      hq: {
        ...quietSnapshot.hq,
        usage: { ...quietSnapshot.hq.usage, weeklyFraction: 0.23, fiveHourFraction: 0.07 },
      },
    };
    let calls = 0;
    source.subscribe(() => (calls += 1));
    store.applySnapshot(live);
    store.setConnection('connected', 'server');

    expect(calls).toBeGreaterThan(0);
    expect(source.connection()).toBe('live');
    expect(source.snapshot().hq.usage.weeklyFraction).toBe(0.23);
    expect(source.snapshot().hq.usage.fiveHourFraction).toBe(0.07);
  });

  it('shows the demo badge state only for fixture data', () => {
    const store = new WorldStore();
    const source = storeSource(store);
    store.setConnection('connected', 'fixture');
    expect(source.connection()).toBe('fixture');
    store.setConnection('offline', 'server');
    expect(source.connection()).toBe('offline');
  });
});
