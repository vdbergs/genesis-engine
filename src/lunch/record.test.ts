import { describe, expect, it } from 'vitest';
import { LunchBreakStore } from './record.js';

describe('LunchBreakStore', () => {
  it('stores a completed break with its trigger and outcome', () => {
    const store = new LunchBreakStore(':memory:');
    const id = store.start(1000, 'owner');
    expect(store.list()).toEqual([{ id, startedAt: 1000, endedAt: null, trigger: 'owner', outcome: null }]);
    store.finish(id, 5000, 'restarted');
    expect(store.list()).toEqual([{ id, startedAt: 1000, endedAt: 5000, trigger: 'owner', outcome: 'restarted' }]);
  });

  it('lets a later outcome replace an earlier one', () => {
    const store = new LunchBreakStore(':memory:');
    const id = store.start(1000, 'ceo');
    store.finish(id, 5000, 'restarted');
    store.finish(id, 6000, 'rolled-back');
    expect(store.list()[0]).toMatchObject({ endedAt: 6000, outcome: 'rolled-back' });
  });
});
