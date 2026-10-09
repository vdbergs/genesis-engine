import { describe, it, expect } from 'vitest';
import type { Agent, Factory, VisibleRole } from '@world/types';
import type { BoardColumnId, BoardData } from '../data/board-api';
import {
  commuterWants,
  CommuterTracker,
  hasEdge,
  HQ_NODE,
  pathBetween,
  roadGraph,
  type CommuterWant,
} from './commuters';
import { placeFactories } from './layout';
import { planTown } from './town';

const agent = (id: string, issue: number | null, role: VisibleRole = 'worker'): Agent => ({
  id,
  role,
  model: 'sonnet',
  activity: 'working',
  currentIssue: issue,
  contextFill: 0,
});

const factory = (id: string, agents: Agent[]): Pick<Factory, 'id' | 'zones'> => ({
  id,
  zones: [{ id: 'main', agents }],
});

/** A board with each ticket in the given column. */
function board(tickets: Record<number, BoardColumnId>): BoardData {
  const ids = [...new Set(Object.values(tickets))];
  return {
    columns: ids.map((id) => ({
      id,
      title: id,
      items: Object.entries(tickets)
        .filter(([, column]) => column === id)
        .map(([n]) => ({ number: Number(n), title: `#${n}`, labels: [], column: id, updatedAt: 0, source: 'owner' })),
    })),
    warehouse: 0,
    nextDeparture: null,
    flightMinutes: null,
    flights: [],
  };
}

/** `n` factories, each with one worker on its own in-progress ticket. */
function town(n: number) {
  const factories = Array.from({ length: n }, (_, i) => factory(`o/f${i}`, [agent(`worker-${i}`, 100 + i)]));
  const tickets = Object.fromEntries(factories.map((_, i) => [100 + i, 'in-progress' as const]));
  const placements = placeFactories(factories.map((f) => f.id));
  const graph = roadGraph(planTown(placements));
  return { factories, tickets, placements, graph };
}

function followsRoads(want: CommuterWant, graph: ReturnType<typeof roadGraph>): boolean {
  return want.path.every((node, i) => i === 0 || hasEdge(graph, want.path[i - 1]!, node));
}

describe('commuterWants', () => {
  it('gives one worker per in-progress ticket, each heading for its factory slot', () => {
    const { factories, tickets, placements, graph } = town(4);
    const wants = commuterWants(factories, board(tickets), placements, graph);
    expect(wants).toHaveLength(4);
    for (const want of wants) {
      const placement = placements.find((p) => p.factoryId === want.factoryId)!;
      expect(want.target).toBe('factory');
      expect(want.slot).toBe(placement.slot);
      expect(want.path[0]).toBe(HQ_NODE);
      expect(want.path.at(-1)).toBe(`yard:${want.factoryId}`);
    }
  });

  it('links the warehouse to HQ through the streets, not by a road of its own', () => {
    const { graph } = town(2);
    const path = pathBetween(graph, HQ_NODE, 'yard:warehouse')!;
    expect(path[0]).toBe(HQ_NODE);
    expect(path.at(-1)).toBe('yard:warehouse');
    expect(hasEdge(graph, HQ_NODE, 'yard:warehouse')).toBe(false);
    expect(followsRoads({ path: pathBetween(graph, 'yard:warehouse', 'yard:o/f0')! } as CommuterWant, graph)).toBe(true);
  });

  it('links the check bays and the QA lab to HQ through the streets', () => {
    const { graph } = town(2);
    for (const name of ['bays', 'qa-lab']) {
      const path = pathBetween(graph, HQ_NODE, `yard:${name}`)!;
      expect(path.at(-1)).toBe(`yard:${name}`);
      expect(path.some((node) => node.startsWith('cross:'))).toBe(true);
    }
  });

  it('leaves out rescues, the crew, reviewers and idle workers', () => {
    const { placements, graph } = town(1);
    const busy = factory('o/f0', [
      agent('worker-0', 100),
      agent('idle', null),
      agent('senior', 100, 'rescue-senior'),
      agent('crew', 100, 'cleaning-crew'),
      agent('reviewer', 100, 'reviewer'),
    ]);
    const wants = commuterWants([busy], board({ 100: 'in-progress' }), placements, graph);
    expect(wants.map((w) => w.agentId)).toEqual(['worker-0']);
  });

  it('sends a worker back to HQ when its ticket leaves the build stage', () => {
    const { factories, tickets, placements, graph } = town(3);
    const moved = { ...tickets, 101: 'review' as const };
    const wants = commuterWants(factories, board(moved), placements, graph);
    const back = wants.find((w) => w.issue === 101)!;
    expect(back.target).toBe('hq');
    expect(back.path.at(-1)).toBe(HQ_NODE);
    expect(wants.filter((w) => w.issue !== 101).every((w) => w.target === 'factory')).toBe(true);
  });

  it('only walks along road edges', () => {
    for (const n of [1, 4, 10]) {
      const { factories, tickets, placements, graph } = town(n);
      const out = commuterWants(factories, board(tickets), placements, graph);
      const home = commuterWants(
        factories,
        board(Object.fromEntries(Object.keys(tickets).map((k) => [k, 'shipped' as const]))),
        placements,
        graph,
      );
      expect(out).toHaveLength(n);
      for (const want of [...out, ...home]) expect(followsRoads(want, graph)).toBe(true);
    }
  });
});

describe('pathBetween', () => {
  it('goes along the street between factories, not through HQ, and never doubles back', () => {
    const { placements, graph } = town(2);
    const [a, b] = placements.map((p) => p.factoryId);
    const path = pathBetween(graph, `yard:${a}`, `yard:${b}`)!;
    expect(path).not.toContain(HQ_NODE);
    expect(path.at(-1)).toBe(`yard:${b}`);
    expect(new Set(path).size).toBe(path.length);
    expect(pathBetween(graph, `yard:${a}`, `end:${a}`)).toEqual([`yard:${a}`, `end:${a}`]);
    expect(pathBetween(graph, `yard:${a}`, 'yard:nowhere')).toBeNull();
  });
});

describe('CommuterTracker', () => {
  it('walks a worker out to its factory and back to HQ', () => {
    const { factories, tickets, placements, graph } = town(1);
    const tracker = new CommuterTracker(graph);
    tracker.sync(commuterWants(factories, board(tickets), placements, graph));
    expect(tracker.states()[0]).toMatchObject({ ...graph.nodes.get(HQ_NODE)!, walking: true });
    for (let i = 0; i < 1000; i++) tracker.step(100);
    const yard = graph.nodes.get(`yard:${factories[0]!.id}`)!;
    expect(tracker.states()[0]).toMatchObject({ walking: false });
    expect(tracker.states()[0]!.x).toBeCloseTo(yard.x);
    expect(tracker.states()[0]!.z).toBeCloseTo(yard.z);

    tracker.sync(commuterWants(factories, board({ 100: 'review' }), placements, graph));
    tracker.step(100);
    expect(tracker.states()[0]).toMatchObject({ target: 'hq', walking: true });
    for (let i = 0; i < 1000; i++) tracker.step(100);
    expect(tracker.states()[0]).toMatchObject({ ...graph.nodes.get(HQ_NODE)!, walking: false });
  });

  it('removes a worker within one tick of its session ending', () => {
    const { factories, tickets, placements, graph } = town(2);
    const tracker = new CommuterTracker(graph);
    tracker.sync(commuterWants(factories, board(tickets), placements, graph));
    tracker.step(16);
    expect(tracker.states()).toHaveLength(2);

    const ended = [factory('o/f0', []), factories[1]!];
    tracker.sync(commuterWants(ended, board(tickets), placements, graph));
    tracker.step(16);
    expect(tracker.states().map((s) => s.key)).toEqual(['o/f1:worker-1']);
  });

  it('removes a worker within one tick when a rescue takes over its session', () => {
    const { factories, tickets, placements, graph } = town(1);
    const tracker = new CommuterTracker(graph);
    tracker.sync(commuterWants(factories, board(tickets), placements, graph));
    tracker.step(16);

    const rescued = [factory('o/f0', [agent('worker-0', 100, 'rescue-senior')])];
    tracker.sync(commuterWants(rescued, board(tickets), placements, graph));
    tracker.step(16);
    expect(tracker.states()).toEqual([]);
  });
});

describe('drain gate', () => {
  const closed = (running: string[]) => ({ closed: true, running: new Set(running) });

  it('sends no worker out for a ticket claimed after the gate closed', () => {
    const { factories, tickets, placements, graph } = town(2);
    const tracker = new CommuterTracker(graph);
    // f0 was running when the drain began; f1's worker was just claimed.
    const gate = closed(['o/f0:worker-0']);
    tracker.sync(commuterWants(factories, board(tickets), placements, graph, gate));
    tracker.step(16);
    expect(tracker.states().map((s) => s.key)).toEqual(['o/f0:worker-0']);
  });

  it('lets a worker that was already out finish its trip while the gate is closed', () => {
    const { factories, tickets, placements, graph } = town(1);
    const tracker = new CommuterTracker(graph);
    tracker.sync(commuterWants(factories, board(tickets), placements, graph));
    tracker.step(500);
    const gate = closed(['o/f0:worker-0']);
    for (let i = 0; i < 1000; i++) {
      tracker.sync(commuterWants(factories, board(tickets), placements, graph, gate));
      tracker.step(100);
    }
    const yard = graph.nodes.get('yard:o/f0')!;
    expect(tracker.states()[0]).toMatchObject({ key: 'o/f0:worker-0', walking: false });
    expect(tracker.states()[0]!.x).toBeCloseTo(yard.x);
    // Heading home is allowed through the gate too.
    tracker.sync(commuterWants(factories, board({ 100: 'review' }), placements, graph, gate));
    tracker.step(100);
    expect(tracker.states()[0]).toMatchObject({ target: 'hq', walking: true });
  });

  it('sends the held worker out once the gate reopens', () => {
    const { factories, tickets, placements, graph } = town(1);
    const tracker = new CommuterTracker(graph);
    tracker.sync(commuterWants(factories, board(tickets), placements, graph, closed([])));
    expect(tracker.states()).toEqual([]);
    tracker.sync(commuterWants(factories, board(tickets), placements, graph, { closed: false, running: new Set() }));
    expect(tracker.states().map((s) => s.key)).toEqual(['o/f0:worker-0']);
  });
});
