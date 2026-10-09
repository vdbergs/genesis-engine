import { describe, it, expect } from 'vitest';
import { busySnapshot } from '@world/fixtures';
import { roadGraph } from './commuters';
import { CanteenMesh } from './greybox/canteen';
import { placeFactories } from './layout';
import { CANTEEN_NODE, LunchTrips } from './lunch-trips';
import { hqSignState } from './sign-state';
import { planTown } from './town';
import { WorldStore, busyWorkerKeys } from '../data/store';

const graph = roadGraph(planTown(placeFactories(['o/f0', 'o/f1'])));

function settle(trips: LunchTrips): void {
  for (let i = 0; i < 2000; i++) trips.step(100);
}

const signOf = (store: WorldStore) => hqSignState(store.getState().factories, store.getState().gateClosed);

describe('LunchTrips', () => {
  it('has the canteen on the road graph', () => {
    expect(graph.nodes.has(CANTEEN_NODE)).toBe(true);
  });

  it('sends a figure from its yard to the canteen once its ticket has finished, and only then', () => {
    const trips = new LunchTrips(graph);
    // o/f0 is still on its ticket; o/f1 finished.
    trips.sync(true, ['o/f1:worker-1']);
    expect(trips.routes()).toEqual([{ key: 'o/f1:worker-1', from: 'yard:o/f1', to: CANTEEN_NODE, returning: false }]);
    settle(trips);
    const target = graph.nodes.get(CANTEEN_NODE)!;
    expect(trips.view()[0]).toMatchObject({ x: target.x, z: target.z });
    // The second ticket finishes: its figure follows, the first stays seated.
    trips.sync(true, ['o/f1:worker-1', 'o/f0:worker-1']);
    expect(trips.routes().map((r) => r.key)).toEqual(['o/f1:worker-1', 'o/f0:worker-1']);
  });

  it('sends everyone back when lunch ends, and removes them at the yard', () => {
    const trips = new LunchTrips(graph);
    trips.sync(true, ['o/f0:worker-1', 'o/f1:worker-1']);
    settle(trips);
    trips.sync(false, []);
    expect(trips.routes()).toEqual([
      { key: 'o/f0:worker-1', from: CANTEEN_NODE, to: 'yard:o/f0', returning: true },
      { key: 'o/f1:worker-1', from: CANTEEN_NODE, to: 'yard:o/f1', returning: true },
    ]);
    settle(trips);
    expect(trips.view()).toEqual([]);
    expect(trips.routes()).toEqual([]);
  });

  it('seats everyone already idle when the page loads mid-break', () => {
    const store = new WorldStore();
    store.applySnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, draining: { tickets: 1 } } });
    const state = store.getState();
    expect(state.gateClosed).toBe(true);
    expect(signOf(store).kind).toBe('lunch');
    const busy = new Set(busyWorkerKeys(state.factories));
    const idle = state.factories
      .flatMap((f) => f.zones.flatMap((z) => z.agents.filter((a) => a.role === 'worker').map((a) => `${f.id}:${a.id}`)))
      .filter((key) => !busy.has(key));
    const trips = new LunchTrips(graph);
    trips.sync(state.gateClosed, idle);
    expect(trips.routes().map((r) => r.key)).toEqual(idle);
  });

  it('puts the sign up on drain_started and takes it down on drain_finished', () => {
    const store = new WorldStore();
    store.applySnapshot(busySnapshot);
    store.applyEvent({ kind: 'drain_started', factory: 'o/f0', tickets: 1, timestamp: 1 });
    expect(signOf(store).text).toBe('Out for lunch');
    store.applyEvent({ kind: 'drain_finished', factory: 'o/f0', timestamp: 2 });
    expect(signOf(store).kind).not.toBe('lunch');
  });

  it('draws one figure per walker in the canteen mesh', () => {
    const trips = new LunchTrips(graph);
    trips.sync(true, ['o/f0:worker-1', 'o/f1:worker-1']);
    const mesh = new CanteenMesh();
    mesh.update(trips.view());
    expect(mesh.walkers.children).toHaveLength(2);
    mesh.dispose();
  });
});
