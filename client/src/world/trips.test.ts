import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import type { BoardColumnId, BoardData } from '../data/board-api';
import type { StaffMember } from '../data/staff-api';
import { hasEdge, HQ_NODE, LOT_NODE, roadGraph } from './commuters';
import { CarsMesh } from './greybox/cars';
import { testerWorking } from './greybox/qa-lab';
import { greyboxMaterials as M } from './greybox/palette';
import { placeFactories } from './layout';
import { planTown } from './town';
import { STOP_HOLD_MS, Traffic } from './traffic';
import {
  activeTrips,
  CAR_SPEED,
  BAYS_NODE,
  LAB_NODE,
  laneTrip,
  RECENT_MS,
  shortestPath,
  TripTracker,
  WAREHOUSE_NODE,
  type Trip,
} from './trips';

const FACTORIES = ['o/f0', 'o/f1', 'o/f2'];

/** A board with each ticket in the given column, last updated at `updatedAt`. */
function board(tickets: Record<number, BoardColumnId>, updatedAt = 0): BoardData {
  const ids = [...new Set(Object.values(tickets))];
  return {
    columns: ids.map((id) => ({
      id,
      title: id,
      items: Object.entries(tickets)
        .filter(([, column]) => column === id)
        .map(([n]) => ({ number: Number(n), title: `#${n}`, labels: [], column: id, updatedAt, source: 'owner' })),
    })),
    warehouse: 0,
    nextDeparture: null,
    flightMinutes: null,
    flights: [],
  };
}

const graph = roadGraph(planTown(placeFactories(FACTORIES)));
const factoryFor = (ticket: number): string => FACTORIES[ticket % FACTORIES.length]!;
const tracker = (): TripTracker => new TripTracker(graph, factoryFor);
const sorted = (trips: Trip[]): Trip[] => [...trips].sort((a, b) => a.ticket - b.ticket);

describe('a trip from HQ to Line 3', () => {
  it('follows the street path: every point is on a street or a driveway', () => {
    const plan = planTown(placeFactories(FACTORIES));
    const at = (f: (typeof plan.factories)[number]): boolean =>
      Math.hypot(f.footprint.centre.x - 18.9, f.footprint.centre.z + 52.5) < 0.5;
    const line3 = plan.factories.find(at)!.factoryId;
    const segments = [
      ...plan.streets.map((s) => ({ a: s.a, b: s.b, half: s.width / 2 })),
      ...plan.driveways.map((d) => ({ a: d.door, b: d.end, half: 2.5 })),
    ];
    const offNetwork = (p: { x: number; z: number }): number =>
      Math.min(
        ...segments.map(({ a, b, half }) => {
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
          return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz)) - half;
        }),
      );
    const t = new TripTracker(graph, () => line3);
    t.diff(board({ 2: 'backlog' }), board({ 2: 'in-progress' }));
    let seen = 0;
    for (let i = 0; i < 400 && (seen === 0 || t.states().length > 0); i++) {
      t.step(100);
      for (const s of t.states()) {
        expect(offNetwork(s), `${s.x},${s.z}`).toBeLessThanOrEqual(1e-6);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(10);
  });
});

describe('stop signs on the town\'s streets', () => {
  const plan = planTown(placeFactories(FACTORIES));
  const line3 = plan.factories.find((f) => Math.hypot(f.footprint.centre.x - 18.9, f.footprint.centre.z + 52.5) < 0.5)!.factoryId;
  /** A tracker on the town's streets with stop signs, wired as the world manager wires it. */
  const driving = (): TripTracker => {
    const t = new TripTracker(roadGraph(plan), () => line3);
    t.traffic = new Traffic(plan.crossings, CAR_SPEED);
    return t;
  };
  /** Car positions after each 50 ms step, until the car arrives. */
  const drive = (t: TripTracker): { x: number; z: number }[][] => {
    const frames: { x: number; z: number }[][] = [];
    for (let i = 0; i < 2000 && (i === 0 || t.states().length > 0); i++) {
      t.step(50);
      frames.push(t.states().map(({ x, z }) => ({ x, z })));
    }
    return frames;
  };

  it('a car on the town\'s streets stops at a stop line about 1 s, then crosses', () => {
    const t = driving();
    t.diff(board({ 2: 'backlog' }), board({ 2: 'in-progress' }));
    const at = drive(t)
      .filter((f) => f.length > 0)
      .map((f) => f[0]!);
    expect(at.length).toBeGreaterThan(10);
    const stops = plan.crossings.flatMap((c) => c.stops.map((s) => s.at));
    // Runs of steps where the car stands still, away from the trip's two ends.
    const holds: { at: { x: number; z: number }; ms: number }[] = [];
    for (let i = 1; i < at.length - 1; i++) {
      const still = Math.hypot(at[i]!.x - at[i - 1]!.x, at[i]!.z - at[i - 1]!.z) < 1e-9;
      const last = holds[holds.length - 1];
      if (!still) continue;
      if (last && last.at === at[i - 1]) {
        last.ms += 50;
        last.at = at[i]!;
      } else holds.push({ at: at[i]!, ms: 50 });
    }
    const atStop = holds.filter((h) => stops.some((s) => Math.hypot(s.x - h.at.x, s.z - h.at.z) < 0.5));
    expect(atStop.length).toBeGreaterThan(0);
    for (const h of atStop) expect(h.ms).toBeGreaterThanOrEqual(STOP_HOLD_MS - 50);
    // It crossed: the trip ran on to its end past the stop.
    const first = at.indexOf(atStop[0]!.at);
    expect(first).toBeLessThan(at.length - 2);
  });

  it('replaying the same board timeline gives the same car positions', () => {
    const play = (): { x: number; z: number }[][] => {
      const t = driving();
      t.diff(board({ 1: 'backlog', 2: 'backlog', 3: 'review' }), board({ 1: 'in-progress', 2: 'review', 3: 'warehouse' }));
      for (let i = 0; i < 20; i++) t.step(50);
      t.diff(board({ 1: 'in-progress', 2: 'review', 3: 'warehouse', 4: 'backlog' }), board({ 1: 'in-progress', 2: 'review', 3: 'warehouse', 4: 'in-progress' }));
      return drive(t);
    };
    const first = play();
    expect(first.some((f) => f.length > 1)).toBe(true);
    expect(play()).toEqual(first);
  });
});

describe('a Headroom outage', () => {
  const pos = (t: TripTracker): string => JSON.stringify(t.states().map((s) => [s.x, s.z]));

  it('halts cloud-bound cars and lets them go on when it clears', () => {
    const t = tracker();
    t.diff(board({ 1: 'backlog' }), board({ 1: 'in-progress' }));
    t.step(500);
    expect(t.states()[0]!.halted).toBe(false);
    t.setHalted(true);
    const before = pos(t);
    t.step(1000);
    expect(t.states()[0]!.halted).toBe(true);
    expect(pos(t)).toBe(before);
    t.setHalted(false);
    t.step(500);
    expect(t.states()[0]!.halted).toBe(false);
    expect(pos(t)).not.toBe(before);
  });

  it('does not start a queued cloud-bound trip while halted, but lets other trips drive', () => {
    const t = tracker();
    t.setHalted(true);
    t.diff(board({ 1: 'backlog', 2: 'review' }), board({ 1: 'in-progress', 2: 'warehouse' }));
    t.step(100);
    expect(t.states().map((s) => s.ticket)).toEqual([2]);
    expect(t.states()[0]!.halted).toBe(false);
    t.setHalted(false);
    t.step(100);
    expect(t.states().map((s) => s.ticket).sort()).toEqual([1, 2]);
  });
});

describe('laneTrip', () => {
  const cases: [BoardColumnId, BoardColumnId, { from: string; to: string } | null][] = [
    ['backlog', 'in-progress', { from: 'hq', to: 'factory' }],
    ['planning', 'in-progress', { from: 'hq', to: 'factory' }],
    ['plan-review', 'in-progress', { from: 'hq', to: 'factory' }],
    ['critic-review', 'in-progress', { from: 'lot', to: 'factory' }],
    ['review', 'in-progress', { from: 'lot', to: 'factory' }],
    ['needs-you', 'in-progress', { from: 'lot', to: 'factory' }],
    ['parked', 'in-progress', { from: 'lot', to: 'factory' }],
    ['in-progress', 'review', { from: 'factory', to: 'lot' }],
    ['in-progress', 'needs-you', { from: 'factory', to: 'lot' }],
    ['in-progress', 'parked', { from: 'factory', to: 'lot' }],
    ['review', 'warehouse', { from: 'lot', to: 'warehouse' }],
    ['critic-review', 'warehouse', { from: 'lot', to: 'warehouse' }],
    ['review', 'qa', { from: 'lot', to: 'lab' }],
    ['critic-review', 'qa', { from: 'lot', to: 'lab' }],
    ['qa', 'warehouse', { from: 'lab', to: 'warehouse' }],
    ['qa', 'in-progress', { from: 'lab', to: 'factory' }],
    ['backlog', 'planning', null],
    ['review', 'critic-review', null],
    ['review', 'needs-you', null],
    ['in-progress', 'in-progress', null],
    ['review', 'review', null],
    ['shipped', 'warehouse', null],
  ];
  it.each(cases)('%s to %s', (from, to, expected) => {
    expect(laneTrip(from, to)).toEqual(expected);
  });
});

describe('TripTracker.diff', () => {
  it('queues exactly one trip per transition, between the expected buildings', () => {
    const moves: [BoardColumnId, BoardColumnId, string, string, string, string][] = [
      ['backlog', 'in-progress', 'hq', 'factory', HQ_NODE, 'yard:o/f1'],
      ['in-progress', 'review', 'factory', 'lot', 'yard:o/f1', LOT_NODE],
      ['review', 'warehouse', 'lot', 'warehouse', LOT_NODE, WAREHOUSE_NODE],
    ];
    for (const [from, to, a, b, start, end] of moves) {
      const t = tracker();
      // Ticket 1 is held by factory o/f1 (factoryFor).
      t.diff(board({ 1: from }), board({ 1: to }));
      t.step(0);
      const path = t.paths().get(1)!;
      expect(t.paths().size, `${from} to ${to}`).toBe(1);
      expect(path[0]).toBe(start);
      expect(path.at(-1)).toBe(end);
      expect(t.active()).toEqual([expect.objectContaining({ ticket: 1, from: a, to: b, lane: to })]);
    }
  });

  it('falls back to the first factory yard for a ticket no factory holds', () => {
    const t = new TripTracker(graph, () => null);
    t.diff(board({ 1: 'backlog' }), board({ 1: 'in-progress' }));
    t.step(0);
    const path = t.paths().get(1)!;
    expect(path[0]).toBe(HQ_NODE);
    expect(path.at(-1)).toMatch(/^yard:o\//);
    path.forEach((node, i) => {
      if (i > 0) expect(hasEdge(graph, path[i - 1]!, node)).toBe(true);
    });
  });

  it('makes no trip for moves that do not map to one', () => {
    const moves: [BoardColumnId, BoardColumnId][] = [
      ['backlog', 'planning'],
      ['review', 'critic-review'],
      ['backlog', 'backlog'],
    ];
    for (const [from, to] of moves) {
      const t = tracker();
      t.diff(board({ 1: from }), board({ 1: to }));
      t.step(1000);
      expect(t.states(), `${from} to ${to}`).toEqual([]);
    }
  });

  it('makes no trip when a ticket is only reordered within its lane', () => {
    const t = tracker();
    const before = board({ 1: 'in-progress', 2: 'in-progress' });
    const after = board({ 2: 'in-progress', 1: 'in-progress' });
    after.columns[0]!.items.reverse();
    t.diff(before, after);
    t.step(1000);
    expect(t.states()).toEqual([]);
    expect(t.paths().size).toBe(0);
  });

  it('drops the trips of a deleted ticket, queued and running', () => {
    const t = tracker();
    t.diff(board({ 1: 'backlog', 2: 'backlog' }), board({ 1: 'in-progress', 2: 'in-progress' }));
    t.diff(board({ 1: 'in-progress', 2: 'in-progress' }), board({ 1: 'review', 2: 'review' }));
    t.step(100);
    expect(t.states().map((s) => s.ticket).sort()).toEqual([1, 2]);
    t.diff(board({ 1: 'review', 2: 'review' }), board({ 2: 'review' }));
    expect(t.states().map((s) => s.ticket)).toEqual([2]);
    expect(t.active().map((x) => x.ticket)).toEqual([2]);
    t.step(100000);
    t.step(100000);
    expect(t.states()).toEqual([]);
  });
});

describe('road paths', () => {
  it('has a connected warehouse road, and no road from HQ straight to it', () => {
    expect(hasEdge(graph, HQ_NODE, WAREHOUSE_NODE)).toBe(false);
    expect(shortestPath(graph, HQ_NODE, WAREHOUSE_NODE)).not.toBeNull();
  });

  it('uses only edges of the road graph, for every kind of trip', () => {
    const t = tracker();
    t.diff(
      board({ 1: 'backlog', 2: 'in-progress', 3: 'review' }),
      board({ 1: 'in-progress', 2: 'review', 3: 'warehouse' }),
    );
    t.step(0);
    const paths = t.paths();
    expect(paths.size).toBe(3);
    for (const path of paths.values()) {
      expect(path.length).toBeGreaterThan(1);
      path.forEach((node, i) => {
        expect(graph.nodes.has(node)).toBe(true);
        if (i > 0) expect(hasEdge(graph, path[i - 1]!, node)).toBe(true);
      });
    }
  });

  it('finds no path to an unknown node', () => {
    expect(shortestPath(graph, HQ_NODE, 'yard:nowhere')).toBeNull();
    expect(shortestPath(graph, 'nowhere', HQ_NODE)).toBeNull();
  });

  it('finds the path between two factories along the street, not through HQ', () => {
    const path = shortestPath(graph, 'yard:o/f0', 'yard:o/f1')!;
    expect(path[0]).toBe('yard:o/f0');
    expect(path.at(-1)).toBe('yard:o/f1');
    expect(path).not.toContain(HQ_NODE);
  });
});

describe('a ticket\'s queue', () => {
  it('runs one car at a time, in the order the trips were queued', () => {
    const t = tracker();
    const lanes: BoardColumnId[] = ['backlog', 'in-progress', 'review', 'warehouse'];
    // Three lane moves of ticket 1 land between two board polls.
    t.diff(board({ 1: lanes[0]! }), board({ 1: lanes[1]! }));
    t.diff(board({ 1: lanes[1]! }), board({ 1: lanes[2]! }));
    t.diff(board({ 1: lanes[2]! }), board({ 1: lanes[3]! }));
    const ends: string[] = [];
    let last: string | undefined;
    for (let i = 0; i < 1000; i++) {
      t.step(100);
      expect(t.states().length).toBeLessThanOrEqual(1);
      const end = t.paths().get(1)?.at(-1);
      if (end && end !== last) ends.push(end);
      last = end;
    }
    expect(t.states()).toEqual([]);
    expect(ends).toEqual(['yard:o/f1', LOT_NODE, WAREHOUSE_NODE]);
  });

  it('keeps cars of different tickets apart in the queues, not in one line', () => {
    const t = tracker();
    t.diff(board({ 1: 'backlog', 2: 'backlog' }), board({ 1: 'in-progress', 2: 'in-progress' }));
    t.step(100);
    expect(t.states().map((s) => s.ticket).sort()).toEqual([1, 2]);
  });

  it('drives at a fixed speed', () => {
    const t = tracker();
    t.diff(board({ 1: 'backlog' }), board({ 1: 'in-progress' }));
    t.step(0);
    const at = (): { x: number; z: number } => t.states()[0]!;
    const start = at();
    t.step(500);
    const first = at();
    t.step(500);
    const second = at();
    // The first leg of the road is straight, so equal steps cover equal distances.
    const d1 = Math.hypot(first.x - start.x, first.z - start.z);
    const d2 = Math.hypot(second.x - first.x, second.z - first.z);
    expect(d1).toBeCloseTo(CAR_SPEED * 0.5, 5);
    expect(d2).toBeCloseTo(d1, 5);
  });
});

describe('rebuilding from a board', () => {
  const sequence = [
    board({ 1: 'backlog', 2: 'in-progress', 3: 'review', 4: 'warehouse', 5: 'shipped' }),
    board({ 1: 'in-progress', 2: 'in-progress', 3: 'warehouse', 4: 'warehouse', 5: 'shipped' }),
    board({ 1: 'review', 2: 'review', 3: 'warehouse', 4: 'shipped', 5: 'shipped', 6: 'in-progress' }),
    board({ 1: 'critic-review', 2: 'review', 3: 'warehouse', 5: 'shipped', 6: 'review', 7: 'planning' }),
    board({ 1: 'in-progress', 2: 'review', 3: 'warehouse', 5: 'shipped', 6: 'review', 7: 'in-progress' }),
  ];

  it('gives the same active trips as the live stream', () => {
    const live = tracker();
    live.restore(sequence[0]!, 0);
    for (let i = 1; i < sequence.length; i++) live.diff(sequence[i - 1]!, sequence[i]!);
    const rebuilt = tracker();
    rebuilt.restore(sequence.at(-1)!, 0);
    expect(sorted(rebuilt.active())).toEqual(sorted(live.active()));
    expect(sorted(rebuilt.active())).toEqual(sorted(activeTrips(sequence.at(-1)!)));
    expect(rebuilt.active().length).toBeGreaterThan(0);
  });

  it('agrees after a ticket is deleted mid-sequence', () => {
    const boards = [
      board({ 1: 'backlog', 2: 'backlog' }),
      board({ 1: 'in-progress', 2: 'in-progress' }),
      board({ 1: 'in-progress', 2: 'review' }),
      board({ 2: 'review' }),
    ];
    const live = tracker();
    live.restore(boards[0]!, 0);
    for (let i = 1; i < boards.length; i++) live.diff(boards[i - 1]!, boards[i]!);
    const rebuilt = tracker();
    rebuilt.restore(boards.at(-1)!, 0);
    expect(sorted(live.active()).map((x) => x.ticket)).toEqual([2]);
    expect(sorted(rebuilt.active())).toEqual(sorted(live.active()));
  });

  it('agrees for tickets that only ever appeared on later boards', () => {
    const live = tracker();
    live.restore(board({}), 0);
    live.diff(board({}), board({ 1: 'in-progress', 2: 'backlog' }));
    live.diff(board({ 1: 'in-progress', 2: 'backlog' }), board({ 1: 'in-progress', 2: 'in-progress' }));
    const rebuilt = tracker();
    rebuilt.restore(board({ 1: 'in-progress', 2: 'in-progress' }), 0);
    expect(sorted(live.active())).toEqual(sorted(rebuilt.active()));
  });

  it('starts cars only for recent moves, part-way along their road', () => {
    const now = 1_000_000;
    const t = tracker();
    const recent = board({ 1: 'in-progress' }, now - 1000);
    t.restore(recent, now);
    const [car] = t.states();
    expect(car?.ticket).toBe(1);
    const path = t.paths().get(1)!;
    const start = graph.nodes.get(path[0]!)!;
    expect(Math.hypot(car!.x - start.x, car!.z - start.z)).toBeCloseTo(CAR_SPEED, 3);

    const old = tracker();
    old.restore(board({ 1: 'in-progress' }, now - RECENT_MS - 1), now);
    expect(old.states()).toEqual([]);
    expect(old.active()).toHaveLength(1);
  });

  it('does not move other tickets\' cars while rebuilding', () => {
    const now = 1_000_000;
    const t = tracker();
    const b = board({ 1: 'in-progress', 2: 'in-progress' }, now - 1000);
    b.columns[0]!.items[1]!.updatedAt = now - 20_000;
    t.restore(b, now);
    const one = t.states().find((s) => s.ticket === 1)!;
    const start = graph.nodes.get(t.paths().get(1)![0]!)!;
    expect(Math.hypot(one.x - start.x, one.z - start.z)).toBeCloseTo(CAR_SPEED, 3);
  });

  it('rebuilds from a missing board', () => {
    const t = tracker();
    t.restore(null, 0);
    expect(t.active()).toEqual([]);
    expect(activeTrips(null)).toEqual([]);
  });
});

describe('a ticket through the stages', () => {
  const session = (issue: number, role: StaffMember['role'], lastLine: string | null = null): StaffMember => ({
    id: `s-${issue}-${role}`,
    role,
    model: 'sonnet',
    issue,
    title: `#${issue}`,
    round: 1,
    status: 'working',
    startedAt: 0,
    endedAt: null,
    lastActivityAt: 0,
    turns: 0,
    tokens: { input: 0, output: 0 },
    lastLine,
    outcome: null,
  });

  /** Runs every queued trip to its end and lists the trips in order. */
  function drain(t: TripTracker): string[] {
    const seen: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const run = (t as unknown as { running: Map<number, { trip: Trip }> }).running.get(1);
      if (run) {
        const label = `${run.trip.from}->${run.trip.to}`;
        if (seen.at(-1) !== label) seen.push(label);
      }
      t.step(100);
    }
    return seen;
  }

  it('plans, builds, tests, reviews, critiques and merges as five trips', () => {
    const t = tracker();
    const first = board({ 1: 'backlog' });
    t.restore(first, 0);
    const checks = [session(1, 'checks')];
    let previous = first;
    const step = (lane: BoardColumnId): void => {
      const next = board({ 1: lane });
      t.diff(previous, next);
      previous = next;
    };
    const trips: string[] = [];
    const collect = (): void => {
      trips.push(...drain(t));
    };
    step('planning');
    step('in-progress');
    collect();
    t.setStaff(checks);
    collect();
    t.setStaff([]);
    collect();
    step('review');
    collect();
    step('critic-review');
    collect();
    step('warehouse');
    collect();
    expect(trips).toEqual(['hq->factory', 'factory->bays', 'bays->factory', 'factory->lot', 'lot->warehouse']);
  });

  it('drives the test run to the bays and the review to the lot', () => {
    const t = tracker();
    t.restore(board({ 1: 'in-progress' }), 1_000_000);
    t.setStaff([session(1, 'checks')]);
    t.step(0);
    expect(t.paths().get(1)?.at(-1)).toBe(BAYS_NODE);
    expect(t.siteOf(1)).toBe('bays');
  });

  it.each(['review', 'critic-review'] as const)('sends a rejection from %s back to the line', (lane) => {
    const t = tracker();
    t.diff(board({ 1: lane }), board({ 1: 'in-progress' }));
    t.step(0);
    expect(t.paths().get(1)?.[0]).toBe(LOT_NODE);
    expect(t.paths().get(1)?.at(-1)).toBe(`yard:${factoryFor(1)}`);
    expect(t.siteOf(1)).toBe('factory');
  });

  it('drives the car from the lot to the lab when QA starts, and the tester works once it arrives', () => {
    const t = tracker();
    t.diff(board({ 1: 'critic-review' }), board({ 1: 'qa' }));
    t.step(0);
    expect(t.paths().get(1)?.[0]).toBe(LOT_NODE);
    expect(t.paths().get(1)?.at(-1)).toBe(LAB_NODE);
    expect(t.siteOf(1)).toBe('lab');
    expect(testerWorking(t.arrivedSites())).toBe(false);
    expect(drain(t)).toEqual(['lot->lab']);
    expect(testerWorking(t.arrivedSites())).toBe(true);
  });

  it('sends a pass on to the warehouse and a fail back to the line', () => {
    const pass = tracker();
    pass.diff(board({ 1: 'qa' }), board({ 1: 'warehouse' }));
    pass.step(0);
    expect(pass.paths().get(1)?.[0]).toBe(LAB_NODE);
    expect(pass.paths().get(1)?.at(-1)).toBe(WAREHOUSE_NODE);
    const fail = tracker();
    fail.diff(board({ 1: 'qa' }), board({ 1: 'in-progress' }));
    fail.step(0);
    expect(fail.paths().get(1)?.[0]).toBe(LAB_NODE);
    expect(fail.paths().get(1)?.at(-1)).toBe(`yard:${factoryFor(1)}`);
    expect(testerWorking(fail.arrivedSites())).toBe(false);
  });

  it('leaves the bays from the bays when the ticket moves on before the checks end', () => {
    const t = tracker();
    t.restore(board({ 1: 'in-progress' }), 1_000_000);
    t.setStaff([session(1, 'checks')]);
    t.diff(board({ 1: 'in-progress' }), board({ 1: 'review' }));
    t.setStaff([]);
    expect(drain(t)).toEqual(['factory->bays', 'bays->lot']);
  });

  it('places every ticket at the stop of its stage after a restart, with no car on a road', () => {
    const t = tracker();
    const b = board({ 1: 'backlog', 2: 'planning', 3: 'in-progress', 4: 'in-progress', 5: 'review', 6: 'critic-review', 7: 'warehouse' });
    t.restore(b, 1_000_000, [session(4, 'checks')]);
    expect(Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [n, t.siteOf(n)]))).toEqual({
      1: 'hq',
      2: 'hq',
      3: 'factory',
      4: 'bays',
      5: 'lot',
      6: 'lot',
      7: 'warehouse',
    });
    expect(t.states()).toEqual([]);
    expect(t.siteOf(99)).toBeNull();
  });
});

describe('CarsMesh', () => {
  const state = (ticket: number, seq = 0) => ({ key: `${ticket}:${seq}`, ticket, x: ticket, z: 0, heading: 0, halted: false });

  it('turns a halted car red with a HALT label, and back when it moves again', () => {
    const mesh = new CarsMesh();
    mesh.update([{ ...state(1), halted: true }]);
    expect(mesh.group.getObjectByName('label.#1 HALT')).toBeDefined();
    expect((mesh.group.getObjectByName('car.1:0') as THREE.Mesh).material).toBe(M.gaugeRed);
    mesh.update([state(1)]);
    expect(mesh.group.getObjectByName('label.#1 HALT')).toBeUndefined();
    expect(mesh.group.getObjectByName('label.#1')).toBeDefined();
    expect((mesh.group.getObjectByName('car.1:0') as THREE.Mesh).material).toBe(M.wallTop);
    mesh.dispose();
  });

  it('shows a labelled box per car and frees the cars that left', () => {
    const mesh = new CarsMesh();
    mesh.update([state(1), state(2)]);
    expect(mesh.count).toBe(2);
    const labels: string[] = [];
    mesh.group.traverse((o) => {
      if (o instanceof THREE.Sprite) labels.push(o.name);
    });
    expect(labels.sort()).toEqual(['label.#1', 'label.#2']);

    const sprite = mesh.group.getObjectByName('label.#1') as THREE.Sprite;
    let freed = false;
    sprite.material.addEventListener('dispose', () => (freed = true));
    mesh.update([state(2)]);
    expect(mesh.count).toBe(1);
    expect(mesh.group.getObjectByName('label.#1')).toBeUndefined();
    expect(freed).toBe(true);

    mesh.update([{ ...state(2), x: 5, z: 7, heading: 1 }]);
    const box = mesh.group.getObjectByName('car.2:0')!;
    expect([box.position.x, box.position.z, box.rotation.y]).toEqual([5, 7, 1]);

    mesh.dispose();
    expect(mesh.count).toBe(0);
    expect(mesh.group.children).toHaveLength(0);
  });
});
