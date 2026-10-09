import { describe, it, expect } from 'vitest';
import type { WorldEvent } from '@world/types';
import { ART_NODE, ArtRoomTrips } from './art-trips';
import { HQ_NODE, roadGraph } from './commuters';
import { ArtRoomMesh } from './greybox/art-room';
import { greyboxMaterials } from './greybox/palette';
import { placeFactories } from './layout';
import { planTown } from './town';

const graph = roadGraph(planTown(placeFactories(['o/f0', 'o/f1'])));

function summary(factory: string, design: { phase: 'requested' | 'done'; askOwner?: boolean }): WorldEvent {
  return { kind: 'summary', factory, agentId: 'w', issue: 1, text: 'x', design, timestamp: 1 };
}

function settle(trips: ArtRoomTrips): void {
  for (let i = 0; i < 2000; i++) trips.step(100);
}

describe('ArtRoomTrips', () => {
  it('walks a figure from the requesting line to the art room, where the artist gets busy', () => {
    const trips = new ArtRoomTrips(graph);
    trips.apply(summary('o/f0', { phase: 'requested' }));
    expect(trips.routes()).toEqual([{ kind: 'walker', factory: 'o/f0', from: 'yard:o/f0', to: ART_NODE }]);
    expect(trips.view().artistBusy).toBe(false);
    expect(trips.view().walkers).toHaveLength(1);
    settle(trips);
    const view = trips.view();
    expect(view.artistBusy).toBe(true);
    const target = graph.nodes.get(ART_NODE)!;
    expect(view.walkers[0]).toMatchObject({ x: target.x, z: target.z });
  });

  it('sends a truck from the art room back to the line when the design is done', () => {
    const trips = new ArtRoomTrips(graph);
    trips.apply(summary('o/f0', { phase: 'requested' }));
    settle(trips);
    trips.apply(summary('o/f0', { phase: 'done' }));
    expect(trips.routes()).toEqual([{ kind: 'truck', factory: 'o/f0', from: ART_NODE, to: 'yard:o/f0' }]);
    expect(trips.view().artistBusy).toBe(false);
    expect(trips.view().walkers).toHaveLength(0);
    expect(trips.view().trucks).toHaveLength(1);
    settle(trips);
    expect(trips.view().trucks).toHaveLength(0);
  });

  it('sends an owner-review design to HQ', () => {
    const trips = new ArtRoomTrips(graph);
    trips.apply(summary('o/f1', { phase: 'done', askOwner: true }));
    expect(trips.routes()).toEqual([{ kind: 'truck', factory: 'o/f1', from: ART_NODE, to: HQ_NODE }]);
  });

  it('stays busy while any line has a request open', () => {
    const trips = new ArtRoomTrips(graph);
    trips.apply(summary('o/f0', { phase: 'requested' }));
    trips.apply(summary('o/f1', { phase: 'requested' }));
    settle(trips);
    trips.apply(summary('o/f0', { phase: 'done' }));
    expect(trips.view().artistBusy).toBe(true);
    trips.apply(summary('o/f1', { phase: 'done' }));
    expect(trips.view().artistBusy).toBe(false);
  });

  it('ignores events without a design phase, and makes no trip when a node is missing', () => {
    const trips = new ArtRoomTrips(graph);
    trips.apply({ kind: 'summary', factory: 'o/f0', agentId: 'w', issue: 1, text: 'x', timestamp: 1 });
    trips.apply(summary('o/missing', { phase: 'requested' }));
    expect(trips.routes()).toEqual([]);
    expect(trips.view().artistBusy).toBe(true);
    trips.apply(summary('o/missing', { phase: 'done' }));
    expect(trips.routes()).toEqual([]);
    expect(trips.view().artistBusy).toBe(false);
  });
});

describe('ArtRoomMesh', () => {
  it('shows the artist when idle, the busy marker only while busy and the truck only on the road', () => {
    const mesh = new ArtRoomMesh();
    expect(mesh.artist.visible).toBe(true);
    mesh.update({ walkers: [], trucks: [], artistBusy: false });
    expect(mesh.busy.visible).toBe(false);
    expect(mesh.truck.visible).toBe(false);
    mesh.update({ walkers: [{ factory: 'f', x: 1, z: 2, heading: 0 }], trucks: [{ factory: 'f', x: 3, z: 4, heading: 0 }], artistBusy: true });
    expect(mesh.busy.visible).toBe(true);
    expect(mesh.truck.visible).toBe(true);
    expect(mesh.walkers.children).toHaveLength(1);
    mesh.dispose();
  });

  it('is built from the greybox palette only', () => {
    const mesh = new ArtRoomMesh();
    const palette = new Set<unknown>(Object.values(greyboxMaterials));
    for (const root of [mesh.group, mesh.truck]) {
      root.traverse((o) => {
        const material = (o as { material?: unknown }).material;
        if (material) expect(palette.has(material), o.name).toBe(true);
      });
    }
    mesh.update({ walkers: [{ factory: 'f', x: 0, z: 0, heading: 0 }], trucks: [], artistBusy: false });
    for (const o of mesh.walkers.children) expect(palette.has((o as { material?: unknown }).material)).toBe(true);
  });
});
