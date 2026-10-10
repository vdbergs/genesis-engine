import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { busySnapshot, quietSnapshot } from '@world/fixtures';
import type { Factory } from '@world/types';
import { GE } from './palette';
import { roomSignState, hqSignState, lineSignState, pillStateOf } from './sign-state';
import { ENTITY_REGISTRY } from './entities';
import { PILL, PILL_STATES } from './nameplate';
import { ROOM_NAMES, createFactoryShell } from './greybox/factory';
import { GreyboxHq } from './greybox/hq';

const quiet = quietSnapshot.factories[0];
const agent = (activity: 'working' | 'compacting' | 'reviewing', issue: number) => ({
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
  it('shows a grey Stalled sign on a stalled line, unlike the needs-you marker', () => {
    const line = { issue: 9, stage: 'Building' as const, round: 1, roundWarning: false, stalled: true };
    const s = lineSignState(line);
    expect(s).toMatchObject({ kind: 'stalled', text: '#9 Stalled', stateColor: GE.dim });
    expect(s.stateColor).not.toBe(GE.needsYou);
    expect(lineSignState({ ...line, stalled: false }).kind).toBe('working');
    expect(ENTITY_REGISTRY['marker.stalled'].meaning).toContain('not at HQ');
  });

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
    const docked = { ...quiet, isOpen: true, needsYou: [], dockQueue: busySnapshot.factories[0].dockQueue };
    if (docked.dockQueue.length > 0) expect(roomSignState(docked, 'dock').kind).toBe('working');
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

  it('says "Out for lunch" during the break, but needs-you still wins', () => {
    const lunch = hqSignState([quiet], true);
    expect(lunch.kind).toBe('lunch');
    expect(lunch.text).toBe('Out for lunch');
    expect(hqSignState([quiet], false).kind).not.toBe('lunch');
    expect(hqSignState([{ ...quiet, needsYou: [1] }], true).kind).toBe('needs-you');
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

  it('puts the HQ sign in needs-you through the feed', () => {
    const hq = new GreyboxHq();
    hq.setFactories([quiet]);
    hq.setFactories([{ ...quiet, needsYou: [3] }]);
    expect(hq.signState?.kind).toBe('needs-you');
    hq.setFactories([{ ...quiet, needsYou: [] }]);
    expect(hq.signState?.kind).not.toBe('needs-you');
    hq.dispose();
  });
});

describe('status pill', () => {
  it('shows five states, each with its own label and style-guide colour', () => {
    expect(PILL_STATES.map((s) => PILL[s].label)).toEqual([
      'Running',
      'Lunch break',
      'Needs you',
      'Stalled',
      'Idle',
    ]);
    expect(new Set(PILL_STATES.map((s) => PILL[s].color)).size).toBe(5);
    expect(PILL['needs-you'].color).toBe(GE.needsYou);
    expect(PILL['lunch-break'].color).toBe(GE.paused);
    expect(PILL.stalled.color).toBe(GE.gaugeAmber);
  });

  it('maps sign kinds to pill states', () => {
    expect(pillStateOf('working')).toBe('running');
    expect(pillStateOf('lunch')).toBe('lunch-break');
    expect(pillStateOf('needs-you')).toBe('needs-you');
    expect(pillStateOf('idle')).toBe('idle');
    expect(pillStateOf('closed')).toBe('idle');
  });
});
