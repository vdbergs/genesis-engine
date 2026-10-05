import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { quietSnapshot } from '@world/fixtures';
import type { Factory } from '@world/types';
import { GE } from './palette';
import { WorldManager } from './manager';
import { roomSignState, hqSignState, type SignState } from './sign-state';
import { ROOM_NAMES, createFactoryShell } from './greybox/factory';
import { GreyboxHq } from './greybox/hq';

const quiet = quietSnapshot.factories[0];
const agent = (activity: 'working' | 'compacting' | 'reviewing' | 'idle', issue: number) => ({
  id: 'a',
  role: 'worker' as const,
  model: 'sonnet',
  activity,
  currentIssue: issue,
  contextFill: 0,
});
const withAgent = (a: ReturnType<typeof agent>): Factory => ({
  ...quiet,
  isOpen: true,
  needsYou: [],
  zones: [{ id: 'main', agents: [a] }],
});

describe('sign state', () => {
  it('maps idle to idle for every room', () => {
    const idle: Factory = { ...quiet, isOpen: true, needsYou: [], zones: [], dockQueue: [] };
    for (const room of ROOM_NAMES) {
      expect(roomSignState(idle, room)).toEqual({
        kind: 'idle',
        text: 'Idle',
        stateColor: GE.dim,
      });
    }
  });

  it('maps working-on-#N in the room that does the work', () => {
    const rooms = { assembly: 'working', print: 'compacting', qa: 'reviewing' } as const;
    for (const [room, activity] of Object.entries(rooms)) {
      const s = roomSignState(withAgent(agent(activity, 42)), room as keyof typeof rooms);
      expect(s.kind).toBe('working');
      expect(s.text).toBe('Working on #42');
    }
    expect(roomSignState(withAgent(agent('working', 7)), 'office').text).toBe('Working on #7');
    expect(roomSignState(withAgent(agent('working', 7)), 'print').kind).toBe('idle');
  });

  it('shows the office idle when every agent is idle', () => {
    expect(roomSignState(withAgent(agent('idle', 3)), 'office')).toEqual({
      kind: 'idle',
      text: 'Idle',
      stateColor: GE.dim,
    });
  });

  it('counts the PRs waiting at the dock', () => {
    const pr = (number: number) => ({ number, title: `PR ${number}`, waitingMs: 0 });
    const docked = (n: number): Factory => ({
      ...withAgent(agent('working', 1)),
      dockQueue: Array.from({ length: n }, (_, i) => pr(i + 1)),
    });
    expect(roomSignState(docked(1), 'dock')).toEqual({
      kind: 'working',
      text: '1 PR waiting',
      stateColor: GE.inkSoft,
    });
    expect(roomSignState(docked(3), 'dock').text).toBe('3 PRs waiting');
    expect(roomSignState(docked(0), 'dock').kind).toBe('idle');
  });

  it('maps needs-you to every room', () => {
    for (const room of ROOM_NAMES) {
      const s = roomSignState({ ...quiet, needsYou: [123] }, room);
      expect(s).toEqual({ kind: 'needs-you', text: 'Needs you', stateColor: GE.needsYou });
    }
  });

  it('maps a closed factory to closed', () => {
    expect(roomSignState({ ...quiet, isOpen: false, needsYou: [] }, 'assembly').kind).toBe(
      'closed',
    );
  });

  it('puts HQ in needs-you whenever the list is not empty', () => {
    expect(hqSignState([quiet, { ...quiet, needsYou: [1] }]).kind).toBe('needs-you');
    expect(hqSignState([{ ...withAgent(agent('working', 1)), needsYou: [5] }]).kind).toBe(
      'needs-you',
    );
    expect(hqSignState([{ ...quiet, needsYou: [] }]).kind).not.toBe('needs-you');
  });

  it('maps HQ to working or idle otherwise', () => {
    expect(hqSignState([withAgent(agent('working', 1))]).kind).toBe('working');
    expect(hqSignState([{ ...quiet, zones: [], needsYou: [] }]).kind).toBe('idle');
  });
});

const signsIn = (root: THREE.Object3D): THREE.Object3D[] => {
  const found: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (o.name.startsWith('sign.')) found.push(o);
  });
  return found;
};

describe('status sign slots', () => {
  it('has one sign on HQ', () => {
    const hq = new GreyboxHq();
    expect(signsIn(hq.object).map((o) => o.name)).toEqual(['sign.hq']);
    hq.dispose();
  });

  it('has one sign in each of the five factory rooms', () => {
    const shell = createFactoryShell(quiet);
    expect(signsIn(shell.group).map((o) => o.name).sort()).toEqual(
      ROOM_NAMES.map((n) => `sign.${n}`).sort(),
    );
    for (const name of ROOM_NAMES) {
      expect(signsIn(shell.room(name))).toHaveLength(1);
    }
    shell.dispose();
  });

  it('updates a sign within one state update', () => {
    const shell = createFactoryShell({ ...quiet, isOpen: true, needsYou: [], zones: [] });
    expect(shell.sign('assembly')?.kind).toBe('idle');
    shell.setFactory(withAgent(agent('working', 9)));
    expect(shell.sign('assembly')?.text).toBe('Working on #9');
    shell.dispose();
  });

  it('puts the HQ sign in needs-you whenever the list is not empty', () => {
    const hq = new GreyboxHq();
    hq.setFactories([quiet]);
    hq.setFactories([{ ...quiet, needsYou: [3] }]);
    expect(hq.signState?.kind).toBe('needs-you');
    hq.setFactories([{ ...quiet, needsYou: [] }]);
    expect(hq.signState?.kind).not.toBe('needs-you');
    hq.dispose();
  });

  it('follows a mocked state feed update in one sync', () => {
    // The store feeds the manager through `sync`; one call is one update cycle.
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 1000);
    const dom = Object.assign(new EventTarget(), {
      style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    }) as unknown as HTMLElement;
    const ctx = new Proxy({ measureText: () => ({ width: 0 }) } as Record<string, unknown>, {
      get: (target, key) => target[key as string] ?? (() => {}),
      set: () => true,
    });
    const canvas = () => ({ width: 0, height: 0, getContext: () => ctx }) as never;
    const world = new WorldManager(scene, camera, dom, canvas, 'greybox');
    const signOf = (name: string) =>
      (scene.getObjectByName(name)?.userData.sign as SignState | undefined) ?? null;

    const idle: Factory = { ...quiet, isOpen: true, needsYou: [], zones: [], dockQueue: [] };
    world.sync([idle]);
    expect(signOf('sign.assembly')?.kind).toBe('idle');
    expect(signOf('sign.hq')?.kind).toBe('idle');

    world.sync([{ ...withAgent(agent('working', 12)), id: idle.id }]);
    expect(signOf('sign.assembly')).toMatchObject({ kind: 'working', text: 'Working on #12' });
    expect(signOf('sign.office')).toMatchObject({ kind: 'working', text: 'Working on #12' });
    expect(signOf('sign.hq')?.kind).toBe('working');

    world.sync([{ ...idle, needsYou: [4] }]);
    expect(signOf('sign.qa')?.kind).toBe('needs-you');
    expect(signOf('sign.hq')?.kind).toBe('needs-you');
    world.dispose();
  });
});
