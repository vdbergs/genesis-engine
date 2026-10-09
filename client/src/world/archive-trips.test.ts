import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import type { BoardData } from '../data/board-api';
import { ARCHIVE_NODE, ArchiveTruck, BOX_CAP, archiveSignText, boxCount } from './archive-trips';
import { HQ_NODE, roadGraph } from './commuters';
import { ArchiveMesh } from './greybox/archive';
import { placeFactories } from './layout';
import { planTown } from './town';
import { RECENT_MS, shortestPath } from './trips';

const graph = roadGraph(planTown(placeFactories(['o/f0', 'o/f1'])));

function board(archived: number, sweeps: Array<{ at: number; tickets: number[] }> = []): BoardData {
  return { columns: [], warehouse: 0, nextDeparture: null, flightMinutes: null, archived, archiveSweeps: sweeps, flights: [] };
}

/** Drive until the truck is parked again, returning the farthest point it reached and the counts it showed. */
function drive(truck: ArchiveTruck): { seen: number[]; reachedArchive: boolean } {
  const seen: number[] = [];
  const target = graph.nodes.get(ARCHIVE_NODE)!;
  let reached = false;
  for (let i = 0; i < 4000 && (i === 0 || truck.state() !== null); i++) {
    truck.step(100);
    seen.push(truck.count());
    const s = truck.state();
    if (s && Math.hypot(s.x - target.x, s.z - target.z) < 7) reached = true;
  }
  return { seen, reachedArchive: reached };
}

describe('the archive on the road graph', () => {
  it('is reachable from HQ', () => {
    expect(shortestPath(graph, HQ_NODE, ARCHIVE_NODE)).not.toBeNull();
  });
});

describe('ArchiveTruck', () => {
  it('drives one HQ to archive trip for a sweep of 3 tickets, drops 3 boxes and returns', () => {
    const truck = new ArchiveTruck(graph);
    truck.restore(board(0), 0);
    truck.diff(board(0), board(3, [{ at: 1000, tickets: [1, 2, 3] }]));
    expect(truck.count()).toBe(0);
    truck.step(100);
    expect(truck.state()?.loaded).toBe(3);
    const { seen, reachedArchive } = drive(truck);
    expect(reachedArchive).toBe(true);
    expect(seen[0]).toBe(0);
    expect(truck.count()).toBe(3);
    expect(truck.boxes().boxes).toBe(3);
    expect(truck.state()).toBeNull();
    // Seeing the same sweep again does not send another truck.
    truck.diff(board(3), board(3, [{ at: 1000, tickets: [1, 2, 3] }]));
    expect(truck.state()).toBeNull();
    truck.step(100);
    expect(truck.state()).toBeNull();
  });

  it('makes no trip for an empty sweep', () => {
    const truck = new ArchiveTruck(graph);
    truck.restore(board(0), 0);
    truck.diff(board(0), board(0, [{ at: 1000, tickets: [] }]));
    truck.step(100);
    expect(truck.state()).toBeNull();
  });

  it('shows the board total after a restart, with or without the live event', () => {
    const sweeps = [{ at: 1000, tickets: [1, 2] }];
    const fresh = new ArchiveTruck(graph);
    fresh.restore(board(7, sweeps), 1000 + RECENT_MS * 10);
    expect(fresh.count()).toBe(7);
    expect(fresh.state()).toBeNull();

    const missed = new ArchiveTruck(graph);
    missed.restore(board(5), 0);
    missed.diff(board(5), board(7));
    expect(missed.count()).toBe(7);
    expect(archiveSignText(missed.count())).toBe('Archive 7');
  });

  it('drives a truck on restart only for a recent sweep, holding its boxes back until it arrives', () => {
    const truck = new ArchiveTruck(graph);
    truck.restore(board(7, [{ at: 1000, tickets: [1, 2, 3] }]), 1500);
    expect(truck.state()).not.toBeNull();
    expect(truck.count()).toBe(4);
    drive(truck);
    expect(truck.count()).toBe(7);
  });

  it('adds the boxes of a second sweep and follows the new total', () => {
    const truck = new ArchiveTruck(graph);
    truck.restore(board(0), 0);
    const first = board(2, [{ at: 1000, tickets: [1, 2] }]);
    truck.diff(board(0), first);
    drive(truck);
    truck.diff(first, board(5, [...first.archiveSweeps!, { at: 2000, tickets: [3, 4, 5] }]));
    drive(truck);
    expect(truck.count()).toBe(5);
    expect(truck.boxes().boxes).toBe(5);
  });

  it('caps the boxes and leaves the rest to the sign', () => {
    expect(boxCount(BOX_CAP + 30)).toEqual({ boxes: BOX_CAP, overflow: 30 });
    expect(boxCount(3)).toEqual({ boxes: 3, overflow: 0 });
  });
});

describe('ArchiveMesh', () => {
  it('draws one box per archived ticket and puts the total on the sign', () => {
    const mesh = new ArchiveMesh();
    mesh.setCount(3);
    const boxes = mesh.group.children.filter((c) => c.name === 'archive.boxes')[0] as THREE.Group;
    expect(boxes.children).toHaveLength(3);
    mesh.setCount(BOX_CAP + 5);
    expect(boxes.children).toHaveLength(BOX_CAP);
    const sign = mesh.group.getObjectByName('archive.count');
    expect(sign).toBeDefined();
    mesh.updateTruck({ x: 1, z: 2, heading: 0, loaded: 3 });
    expect(mesh.truck.visible).toBe(true);
    mesh.updateTruck(null);
    expect(mesh.truck.visible).toBe(false);
    mesh.dispose();
  });
});
