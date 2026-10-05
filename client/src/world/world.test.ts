import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { busySnapshot, limitReachedSnapshot } from '@world/fixtures';
import type { Factory, Usage } from '@world/types';
import { WorldManager, type SelectDetail } from './manager';
import { FactoryMesh, gaugeAngle, HIGHLIGHT, HQMesh, plateScale } from './meshes';
import { nameplateLook, needsYouPulse } from './nameplate';
import { demoFactoryCount, withDemoFactories } from './demo';
import { GE } from './palette';

/** A canvas stand-in for Node: records the text drawn on it. */
function fakeCanvas(): HTMLCanvasElement {
  const drawn: string[] = [];
  const ctx = new Proxy(
    { fillText: (text: string) => drawn.push(text), measureText: () => ({ width: 0 }) },
    {
      get: (target, key) => (key in target ? target[key as keyof typeof target] : () => {}),
      set: () => true,
    },
  );
  return { width: 0, height: 0, getContext: () => ctx, drawn } as unknown as HTMLCanvasElement;
}

const drawnText = (mesh: FactoryMesh): string[] =>
  (mesh.nameplate.material.map!.image as { drawn: string[] }).drawn;

function fakeDom(): HTMLElement {
  return Object.assign(new EventTarget(), {
    style: {} as CSSStyleDeclaration,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  }) as unknown as HTMLElement;
}

const busy = busySnapshot.factories[0];
const closed = limitReachedSnapshot.factories[0];
const factory = (id: string, over: Partial<Factory> = {}): Factory => ({
  ...busy,
  id,
  name: id,
  ...over,
});

function setup() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 1000);
  const world = new WorldManager(scene, camera, fakeDom(), fakeCanvas);
  return { scene, camera, world };
}

describe('nameplateLook', () => {
  it('shows each state with its style-guide colour', () => {
    expect(nameplateLook(busy)).toMatchObject({ state: 'Working', pulse: false });
    expect(nameplateLook(closed)).toMatchObject({
      state: 'Paused · awaiting CEO',
      stateColor: GE.paused,
      nameColor: GE.dim,
      borderColor: GE.tierGold,
    });
    expect(nameplateLook({ ...busy, nameplate: 'needs-you' })).toMatchObject({
      state: 'Needs you',
      stateColor: GE.needsYou,
      borderColor: GE.needsYou,
      tierColor: GE.tierSilver,
      pulse: true,
    });
    expect(nameplateLook({ ...busy, isOpen: false })).toMatchObject({ state: 'Closed' });
  });

  it('says Idle when an open factory has nobody working', () => {
    const idle = {
      ...busy,
      zones: busy.zones.map((z) => ({
        ...z,
        agents: z.agents.map((a) => ({ ...a, activity: 'idle' as const })),
      })),
    };
    expect(nameplateLook(idle).state).toBe('Idle');
  });
});

describe('needsYouPulse', () => {
  it('cycles once per second between 0 and 1', () => {
    expect(needsYouPulse(0)).toBeCloseTo(0, 6);
    expect(needsYouPulse(500)).toBeCloseTo(1, 6);
    expect(needsYouPulse(1000)).toBeCloseTo(0, 6);
    expect(needsYouPulse(250)).toBeCloseTo(0.5, 6);
  });
});

describe('HQMesh', () => {
  const usage = (over: Partial<Usage>): Usage => ({ ...busySnapshot.hq.usage, ...over });

  it('colours the gauge by alert level in place', () => {
    const hq = new HQMesh();
    const meshes = hq.group.children.length;
    hq.setUsage(usage({ alertLevel: 'green' }));
    expect(hq.dialColor).toBe(GE.gaugeGreen);
    hq.setUsage(usage({ alertLevel: 'amber' }));
    expect(hq.dialColor).toBe(GE.gaugeAmber);
    hq.setUsage(usage({ alertLevel: 'red' }));
    expect(hq.dialColor).toBe(GE.gaugeRed);
    expect(hq.group.children.length).toBe(meshes);
    hq.dispose();
  });

  it('eases the needle towards the weekly fraction', () => {
    const hq = new HQMesh();
    hq.setUsage(usage({ weeklyFraction: 0.5 }));
    for (let i = 0; i < 120; i++) hq.tick(1 / 60);
    expect(hq.needleAngle).toBeCloseTo(gaugeAngle(0.5), 3);
    expect(gaugeAngle(0)).toBeGreaterThan(gaugeAngle(1));
    hq.dispose();
  });
});

describe('FactoryMesh', () => {
  it('draws the name and state, and redraws only when they change', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    expect(drawnText(mesh)).toEqual(['busy-repo', 'Working']);
    const texture = mesh.nameplate.material.map!;
    mesh.setFactory(busy);
    expect(drawnText(mesh)).toHaveLength(2);
    mesh.setFactory({ ...busy, nameplate: 'needs-you' });
    expect(drawnText(mesh).slice(2)).toEqual(['busy-repo', 'Needs you']);
    expect(mesh.nameplate.material.map).toBe(texture);
    mesh.dispose();
  });

  it('is a camera-facing sprite', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    expect(mesh.nameplate).toBeInstanceOf(THREE.Sprite);
    mesh.dispose();
  });

  it('sizes the nameplate with distance, within limits', () => {
    expect(plateScale(65)).toBe(1);
    expect(plateScale(10)).toBe(0.8);
    expect(plateScale(500)).toBe(1.5);
    const mesh = new FactoryMesh(busy, fakeCanvas);
    mesh.setPlateDistance(97.5);
    expect(mesh.nameplate.scale.x).toBeCloseTo(18, 6);
    mesh.dispose();
  });

  it('pulses the halo only while Needs you', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    expect(mesh.halo.visible).toBe(false);
    mesh.setFactory({ ...busy, nameplate: 'needs-you' });
    expect(mesh.halo.visible).toBe(true);
    mesh.tick(0);
    const low = mesh.haloOpacity;
    mesh.tick(500);
    expect(mesh.haloOpacity).toBeGreaterThan(low);
    mesh.setFactory(busy);
    expect(mesh.halo.visible).toBe(false);
    mesh.dispose();
  });

  it('switches between open and closed without adding or removing meshes', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const count = mesh.group.children.length;
    mesh.setFactory(closed);
    expect(mesh.isOpen).toBe(false);
    mesh.setFactory(busy);
    expect(mesh.isOpen).toBe(true);
    expect(mesh.group.children.length).toBe(count);
    mesh.dispose();
  });

  it('restores exactly after hover and selection highlights', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    for (let i = 0; i < 5; i++) {
      mesh.setHighlight(true, false);
      expect(mesh.highlight.level).toBe(HIGHLIGHT.hover);
      mesh.setHighlight(false, false);
    }
    expect(mesh.highlight.level).toBe(HIGHLIGHT.none);
    mesh.setHighlight(true, true);
    expect(mesh.highlight.level).toBe(HIGHLIGHT.selected);
    mesh.dispose();
  });

  it('disposes every geometry, material and texture it made', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const spies: ReturnType<typeof vi.fn>[] = [];
    // Zone and dock meshes share geometry and materials across factories, so only their
    // own sprites (whiteboard material and texture) are watched here.
    const shared = new Set<THREE.Object3D>();
    for (const zone of mesh.zoneMeshes.values()) zone.group.traverse((o) => shared.add(o));
    mesh.dockMesh.group.traverse((o) => shared.add(o));
    mesh.reviewPressMesh.group.traverse((o) => shared.add(o));
    mesh.group.traverse((obj) => {
      const watch = (r: { dispose(): void }) => {
        const spy = vi.fn();
        r.dispose = spy;
        spies.push(spy);
      };
      if (obj instanceof THREE.Mesh && !shared.has(obj)) {
        watch(obj.geometry);
        watch(obj.material as THREE.Material);
      }
      if (obj instanceof THREE.Sprite) {
        watch(obj.material);
        if (obj.material.map) watch(obj.material.map);
      }
    });
    expect(spies.length).toBeGreaterThan(10);
    mesh.dispose();
    for (const spy of spies) expect(spy).toHaveBeenCalled();
  });
});

describe('WorldManager', () => {
  it('adds HQ and a building per factory', () => {
    const { scene, world } = setup();
    world.sync([factory('a/one'), factory('a/two'), closed]);
    expect(world.factoryIds.sort()).toEqual(['a/one', 'a/two', closed.id].sort());
    expect(scene.children).toContain(world.hq.group);
    expect(world.factory(closed.id)!.isOpen).toBe(false);
  });

  it('updates in place and removes and disposes buildings that leave', () => {
    const { scene, world } = setup();
    world.sync([factory('a/one'), factory('a/two')]);
    const one = world.factory('a/one')!;
    const two = world.factory('a/two')!;
    const position = one.group.position.clone();
    const dispose = vi.spyOn(two, 'dispose');

    world.sync([factory('a/one', { isOpen: false })]);
    expect(world.factory('a/one')).toBe(one);
    expect(one.isOpen).toBe(false);
    expect(one.group.position.equals(position)).toBe(true);
    expect(dispose).toHaveBeenCalledOnce();
    expect(scene.children).not.toContain(two.group);
  });

  it('keeps buildings in place when another factory is added', () => {
    const { world } = setup();
    world.sync([factory('a/one'), factory('a/two')]);
    const before = world.factoryIds.map((id) => world.factory(id)!.group.position.clone());
    world.sync([factory('a/zero'), factory('a/one'), factory('a/two')]);
    const after = ['a/one', 'a/two'].map((id) => world.factory(id)!.group.position);
    after.forEach((p, i) => expect(p.equals(before[i])).toBe(true));
  });

  it('fires select on select and deselect, and highlights the selection', () => {
    const { world } = setup();
    world.sync([factory('a/one'), factory('a/two')]);
    const events: (string | null)[] = [];
    world.addEventListener('select', (e) =>
      events.push((e as CustomEvent<SelectDetail>).detail.factoryId),
    );
    world.select('a/one');
    world.select('a/one');
    world.select('a/two');
    world.select(null);
    expect(events).toEqual(['a/one', 'a/two', null]);

    world.select('a/one');
    expect(world.factory('a/one')!.highlight.selected).toBe(true);
    expect(world.factory('a/two')!.highlight.selected).toBe(false);
    world.sync([factory('a/two')]);
    expect(world.selectedId).toBeNull();
    expect(events.at(-1)).toBeNull();
  });

  it('picks the building under the pointer', () => {
    const { camera, world } = setup();
    world.sync([factory('a/one')]);
    const target = world.factory('a/one')!.group.position;
    camera.position.set(target.x * 2, 20, target.z * 2);
    camera.lookAt(target.x, 3, target.z);
    camera.updateMatrixWorld();
    expect(world.factoryAt(new THREE.Vector2(0, 0))).toBe('a/one');
    expect(world.factoryAt(new THREE.Vector2(0.99, 0.99))).toBeNull();
  });

  it('hovers without drifting the highlight', () => {
    const { world } = setup();
    world.sync([factory('a/one')]);
    world.hover('a/one');
    world.hover(null);
    world.hover('a/one');
    expect(world.factory('a/one')!.highlight.level).toBe(HIGHLIGHT.hover);
    world.hover(null);
    expect(world.factory('a/one')!.highlight.level).toBe(HIGHLIGHT.none);
  });

  it('removes everything on dispose', () => {
    const { scene, world } = setup();
    world.sync([factory('a/one'), factory('a/two')]);
    world.dispose();
    expect(world.factoryIds).toEqual([]);
    expect(scene.children).toEqual([]);
  });
});

describe('FactoryMesh with fixture', () => {
  it('displays working figures, clutter and crates from the busy fixture', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const workingAgentsCount = busy.zones[0]!.agents.filter(
      (a) => a.role !== 'reviewer' && a.role !== 'critic',
    ).length;

    expect(mesh.zoneMeshes.size).toBeGreaterThan(0);
    const zoneMesh = [...mesh.zoneMeshes.values()][0]!;
    expect(zoneMesh.figureCount).toBe(workingAgentsCount);
    expect(zoneMesh.clutterShown).toBeGreaterThan(0);
    expect(mesh.dockMesh.crateCount).toBe(busy.dockQueue.length);

    mesh.dispose();
  });

  it('shows reviewers and critics at the review press', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const reviewersAndCritics = busy.zones[0]!.agents.filter(
      (a) => a.role === 'reviewer' || a.role === 'critic',
    );

    expect(reviewersAndCritics.length).toBeGreaterThan(0);
    expect(mesh.reviewPressMesh.figureCount).toBe(reviewersAndCritics.length);

    for (const agent of reviewersAndCritics) {
      const figure = mesh.reviewPressMesh.figure(agent.id);
      expect(figure).toBeDefined();
      expect(figure?.role).toBe(agent.role);
    }

    mesh.dispose();
  });

  it('walks figures to new positions when activity changes', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const zoneMesh = [...mesh.zoneMeshes.values()][0]!;
    const workingAgents = busy.zones[0]!.agents.filter(
      (a) => a.role !== 'reviewer' && a.role !== 'critic' && a.activity === 'working',
    );

    expect(workingAgents.length).toBeGreaterThan(0);
    const workingAgent = workingAgents[0]!;
    const figure = zoneMesh.figure(workingAgent.id)!;
    expect(figure).toBeDefined();

    mesh.tick(0);
    expect(figure.group.position.z).toBeCloseTo(0.6, 1);
    expect(figure.walking).toBe(false);

    const withAllIdle = {
      ...busy,
      zones: busy.zones.map((z) => ({
        ...z,
        agents: z.agents.map((a) => ({ ...a, activity: 'idle' as const })),
      })),
    };

    mesh.setFactory(withAllIdle);
    mesh.tick(100);
    expect(figure.walking).toBe(true);
    expect(figure.group.position.z).toBeLessThan(0.6);

    mesh.tick(1000);
    expect(figure.group.position.z).toBeGreaterThan(0.2);
    expect(figure.group.position.z).toBeLessThan(0.6);

    mesh.dispose();
  });

  it('updates clutter when context fill changes', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const zoneMesh = [...mesh.zoneMeshes.values()][0]!;
    const zoneMeshRef = zoneMesh;
    const clutterBefore = zoneMesh.clutterShown;
    expect(clutterBefore).toBeGreaterThan(0);

    const lessBusy = {
      ...busy,
      zones: busy.zones.map((z) => ({
        ...z,
        agents: z.agents.map((a) => ({ ...a, contextFill: 0.1 })),
      })),
    };

    mesh.setFactory(lessBusy);
    expect(zoneMeshRef.clutterShown).toBeLessThan(clutterBefore);
    expect([...mesh.zoneMeshes.values()][0]).toBe(zoneMeshRef);

    mesh.dispose();
  });

  it('updates dock crates when queue changes', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    expect(mesh.dockMesh.crateCount).toBe(busy.dockQueue.length);

    const withMoreCrates = {
      ...busy,
      dockQueue: [
        ...busy.dockQueue,
        { number: 44, title: 'Another PR', waitingMs: 3 * 60 * 1000 },
        { number: 45, title: 'Yet another', waitingMs: 2 * 60 * 1000 },
      ],
    };

    mesh.setFactory(withMoreCrates);
    expect(mesh.dockMesh.crateCount).toBe(busy.dockQueue.length + 2);

    mesh.dispose();
  });

  it('animates figures each frame via render loop tick', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const zoneMesh = [...mesh.zoneMeshes.values()][0]!;
    const workingAgents = busy.zones[0]!.agents.filter(
      (a) => a.role !== 'reviewer' && a.role !== 'critic',
    );

    expect(workingAgents.length).toBeGreaterThan(0);
    const figure = zoneMesh.figure(workingAgents[0]!.id)!;
    expect(figure).toBeDefined();

    mesh.tick(0);
    const pose0 = figure.leftArm.rotation.x;

    mesh.tick(500);
    const pose500 = figure.leftArm.rotation.x;

    expect(pose500).not.toBe(pose0);

    mesh.dispose();
  });

  it('replays events: updates figures when activity changes', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const reviewingAgents = busy.zones[0]!.agents.filter(
      (a) => (a.role === 'reviewer' || a.role === 'critic') && a.activity === 'reviewing',
    );

    expect(reviewingAgents.length).toBeGreaterThan(0);
    const reviewingAgent = reviewingAgents[0]!;
    const figure = mesh.reviewPressMesh.figure(reviewingAgent.id)!;

    mesh.tick(0);
    expect(figure.group.position.z).toBeCloseTo(0.6, 1);

    const reviewingIdle = {
      ...busy,
      zones: busy.zones.map((z) => ({
        ...z,
        agents: z.agents.map((a) =>
          a.id === reviewingAgent.id ? { ...a, activity: 'idle' as const } : a,
        ),
      })),
    };

    mesh.setFactory(reviewingIdle);
    mesh.tick(100);
    expect(figure.walking).toBe(true);
    expect(figure.group.position.z).toBeLessThan(0.6);

    mesh.dispose();
  });
});

describe('demo factories', () => {
  it('reads ?factories=N within 0-20', () => {
    expect(demoFactoryCount('')).toBe(0);
    expect(demoFactoryCount('?factories=10')).toBe(10);
    expect(demoFactoryCount('?fixture=busy&factories=99')).toBe(20);
    expect(demoFactoryCount('?factories=x')).toBe(0);
  });

  it('pads the real factories up to the total with unique ids', () => {
    const padded = withDemoFactories(busySnapshot.factories, 10);
    expect(padded).toHaveLength(10);
    expect(padded[0]).toBe(busy);
    expect(new Set(padded.map((f) => f.id)).size).toBe(10);
    expect(padded.some((f) => f.nameplate === 'needs-you')).toBe(true);
    expect(padded.some((f) => !f.isOpen)).toBe(true);
    expect(withDemoFactories(busySnapshot.factories, 0)).toEqual(busySnapshot.factories);
  });
});
