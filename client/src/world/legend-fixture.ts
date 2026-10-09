/** A seeded town for the legend tests: four factories, two chiefs on the road, a stocked warehouse. */
import * as THREE from 'three';
import { busySnapshot } from '@world/fixtures';
import type { Agent, AgentActivity, Factory, VisibleRole } from '@world/types';
import { WorldManager } from './manager';

function fakeCanvas(): HTMLCanvasElement {
  const ctx = new Proxy({ measureText: () => ({ width: 0 }) } as Record<string, unknown>, {
    get: (target, key) => (key in target ? target[key as string] : () => {}),
    set: () => true,
  });
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

function fakeDom(): HTMLElement {
  return Object.assign(new EventTarget(), {
    style: {} as CSSStyleDeclaration,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  }) as unknown as HTMLElement;
}

const agent = (id: string, role: VisibleRole, issue: number | null, activity: AgentActivity = 'working'): Agent => ({
  id,
  role,
  model: 'muse',
  activity,
  currentIssue: issue,
  contextFill: 0.2,
});

const dock = (n: number): Factory['dockQueue'] =>
  Array.from({ length: n }, (_, i) => ({ number: 100 + i, title: `PR ${i}`, waitingMs: 1000 }));

const base = busySnapshot.factories[0];
const make = (id: string, over: Partial<Factory>): Factory => ({ ...base, id, name: id, dockQueue: [], ...over });

/**
 * Hand-counted: 4 factories; 3 workers with a ticket (walking); 2 chiefs (cars);
 * 4 agents at desks (a, b, c and the idle one: the reviewer, critic and chiefs are not at desks);
 * 3 review crates; 2 needs-you markers.
 */
export const SEEDED_FACTORIES: Factory[] = [
  make('f1', {
    nameplate: 'needs-you',
    dockQueue: dock(3),
    zones: [
      {
        id: 'main',
        agents: [agent('a', 'worker', 1), agent('b', 'worker', 2), agent('r', 'reviewer', 3), agent('c1', 'rescue-chief', 4)],
      },
    ],
  }),
  make('f2', {
    nameplate: 'needs-you',
    zones: [{ id: 'main', agents: [agent('c', 'worker', 5), agent('c2', 'rescue-chief', 6)] }],
  }),
  make('f3', {
    nameplate: 'normal',
    zones: [{ id: 'main', agents: [agent('d', 'worker', null, 'idle'), agent('k', 'critic', null, 'idle')] }],
  }),
  make('f4', { nameplate: 'normal', zones: [{ id: 'main', agents: [] }] }),
];

export function seededTown(warehouse = 15): { scene: THREE.Scene; world: WorldManager } {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 1000);
  const world = new WorldManager(scene, camera, fakeDom(), fakeCanvas, 'greybox');
  world.sync(SEEDED_FACTORIES);
  world.setBoard(null);
  world.setUsage(busySnapshot.hq.usage);
  world.setWarehouse(warehouse);
  // Three checks hold the bays and two wait outside.
  (['started', 'started', 'started', 'queued', 'queued'] as const).forEach((phase, i) =>
    world.handleEvent({ kind: 'check_slot', phase, id: i + 1, ticket: i + 1, timestamp: i }),
  );
  world.setHeld([{ ticket: 9, blocker: 1 }]);
  world.update(1000);
  world.update(1100);
  return { scene, world };
}
