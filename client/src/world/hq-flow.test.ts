import { describe, it, expect } from 'vitest';
import type { BoardColumnId, BoardData } from '../data/board-api';
import { GATE_A_NODE, GATE_B_NODE, hasEdge, HQ_NODE, LOT_NODE, roadGraph } from './commuters';
import { HqFlow, QUEUE_CAP, queueSlots, queueView } from './hq-flow';
import { placeFactories } from './layout';
import { planTown } from './town';
import { RECENT_MS, shortestPath, TripTracker } from './trips';

const plan = planTown(placeFactories(['o/f0', 'o/f1']));
const graph = roadGraph(plan);

/** A board with the tickets in each column, in the given order. */
function board(columns: Partial<Record<BoardColumnId, number[]>>, updatedAt = 0): BoardData {
  return {
    columns: Object.entries(columns).map(([id, numbers]) => ({
      id: id as BoardColumnId,
      title: id,
      items: numbers!.map((n) => ({ number: n, title: `#${n}`, labels: [], column: id as BoardColumnId, updatedAt, source: 'owner' })),
    })),
    warehouse: 0,
    nextDeparture: null,
    flightMinutes: null,
    flights: [],
  };
}

const range = (from: number, count: number): number[] => Array.from({ length: count }, (_, i) => from + i);

describe('the Gate A queue', () => {
  it.each([0, 3, QUEUE_CAP, QUEUE_CAP + 4])('follows a backlog of %i tickets, capped', (count) => {
    const view = queueView(board({ backlog: range(1, count) }));
    expect(view.tickets).toEqual(range(1, Math.min(count, QUEUE_CAP)));
    expect(view.overflow).toBe(Math.max(0, count - QUEUE_CAP));
  });

  it('is empty without a board', () => {
    expect(queueView(null)).toEqual({ tickets: [], overflow: 0 });
  });

  it('stands in a line away from HQ, starting at Gate A', () => {
    const slots = queueSlots(graph, 3);
    expect(slots).toHaveLength(3);
    const gate = graph.nodes.get(GATE_A_NODE)!;
    const dist = (p: { x: number; z: number }) => Math.hypot(p.x - gate.x, p.z - gate.z);
    expect(dist(slots[0]!)).toBeLessThan(dist(slots[1]!));
    expect(dist(slots[1]!)).toBeLessThan(dist(slots[2]!));
  });

  it('lets a picked ticket leave the queue and walks its figure in through Gate A', () => {
    const flow = new HqFlow(graph, plan.lot.spaces);
    const before = board({ backlog: [1, 2, 3], 'in-progress': [] });
    flow.restore(before);
    expect(flow.queue().tickets).toEqual([1, 2, 3]);
    flow.diff(before, board({ backlog: [2, 3], 'in-progress': [1] }));
    expect(flow.queue().tickets).toEqual([2, 3]);
    const keys = flow.walkerStates().map((w) => w.key);
    expect(keys.some((k) => k.startsWith('in:1'))).toBe(true);
    // The work is handed out through Gate B too.
    expect(keys.some((k) => k.startsWith('out:1'))).toBe(true);
    const gate = graph.nodes.get(GATE_A_NODE)!;
    const walker = flow.walkerStates().find((w) => w.key.startsWith('in:1'))!;
    expect(walker.x).toBeCloseTo(gate.x);
    flow.step(60_000);
    expect(flow.walkerStates()).toEqual([]);
  });
});

describe('the lot', () => {
  it('has a road from the line to the lot and from Gate B to HQ', () => {
    expect(shortestPath(graph, 'yard:o/f0', LOT_NODE)).not.toBeNull();
    expect(hasEdge(graph, GATE_B_NODE, LOT_NODE)).toBe(true);
    expect(hasEdge(graph, HQ_NODE, GATE_A_NODE)).toBe(true);
  });

  it.each(['review', 'needs-you'] as const)('drives a ticket entering %s line, lot, walk-in', (lane) => {
    const tracker = new TripTracker(graph, () => 'o/f0');
    const flow = new HqFlow(graph, plan.lot.spaces);
    const before = board({ 'in-progress': [7] });
    const after = board({ 'in-progress': [], [lane]: [7] });
    flow.restore(before);
    tracker.restore(before, 10 * RECENT_MS);
    tracker.diff(before, after);
    flow.diff(before, after);
    tracker.step(0);
    // 1. The car drives from the line to the lot.
    const path = tracker.paths().get(7)!;
    expect(path[0]).toBe('yard:o/f0');
    expect(path.at(-1)).toBe(LOT_NODE);
    expect(flow.lot(new Set(tracker.states().map((s) => s.ticket))).cars).toEqual([]);
    expect(flow.walkerStates()).toEqual([]);
    // 2. It parks in a space.
    for (let i = 0; i < 100 && tracker.states().length > 0; i++) tracker.step(1000);
    flow.arrive(tracker.takeArrived());
    const [car] = flow.lot().cars;
    expect(car).toMatchObject({ ticket: 7, ...plan.lot.spaces[0]! });
    // 3. A figure walks in through Gate B.
    const walker = flow.walkerStates();
    expect(walker).toHaveLength(1);
    const gate = graph.nodes.get(GATE_B_NODE)!;
    expect(walker[0]!.x).toBeCloseTo(gate.x);
    expect(walker[0]!.z).toBeCloseTo(gate.z);
  });

  it('drives back to the line when the round continues', () => {
    const tracker = new TripTracker(graph, () => 'o/f0');
    const before = board({ review: [7] });
    tracker.restore(before, 10 * RECENT_MS);
    tracker.diff(before, board({ 'in-progress': [7] }));
    tracker.step(0);
    const path = tracker.paths().get(7)!;
    expect(path[0]).toBe(LOT_NODE);
    expect(path.at(-1)).toBe('yard:o/f0');
  });

  it('keeps a car in the lot per parked ticket after a restart', () => {
    const flow = new HqFlow(graph, plan.lot.spaces);
    flow.restore(board({ parked: [4, 5, 6] }, 1));
    const view = flow.lot();
    expect(view.cars.map((c) => c.ticket)).toEqual([4, 5, 6]);
    expect(view.overflow).toBe(0);
    expect(flow.walkerStates()).toEqual([]);
  });

  it('draws up to the number of spaces and counts the rest', () => {
    const flow = new HqFlow(graph, plan.lot.spaces);
    flow.restore(board({ parked: range(1, 25) }));
    const view = flow.lot();
    expect(view.cars).toHaveLength(20);
    expect(view.overflow).toBe(5);
    expect(new Set(view.cars.map((c) => `${c.x},${c.z}`)).size).toBe(20);
  });

  it('keeps a ticket in its space while others come and go', () => {
    const flow = new HqFlow(graph, plan.lot.spaces);
    const first = board({ parked: [5, 9] });
    flow.restore(first);
    const space = flow.lot().cars.find((c) => c.ticket === 9)!;
    flow.diff(first, board({ parked: [9], review: [2] }));
    expect(flow.lot().cars.find((c) => c.ticket === 9)).toEqual(space);
  });
});
