import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { busySnapshot, limitReachedSnapshot } from '@world/fixtures';
import type { Factory, Usage, WorldEvent } from '@world/types';
import { WorldManager, type SelectDetail } from './manager';
import { FactoryMesh, gaugeAngle, HIGHLIGHT, HQMesh, plateScale } from './meshes';
import { nameplateLook, needsYouPulse } from './nameplate';
import { demoFactoryCount, withDemoFactories } from './demo';
import { GE } from './palette';
import { WorldStore } from '../data/store';
import type { AgentFigure } from './figures';
import { isVisitor } from './visits';
import { warehouseCrateIds } from './flights';
import { figureSpot, pressSpot, REVIEW_PRESS_POS } from './visuals';
import { townLayoutFor } from '@world/town-layout';
import { placeFactories } from './layout';
import { HQ_ANCHOR } from './markers';
import { MarkersMesh } from './greybox/markers';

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
    // Zone, dock and review press meshes (figures included) share geometry and materials
    // across factories, so only their own sprites (whiteboard material and texture) are
    // watched here; the next test checks the shared ones survive.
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

  it('detaches review press figures on dispose and leaves their shared resources alone', () => {
    const mesh = new FactoryMesh(busy, fakeCanvas);
    const press = mesh.reviewPressMesh;
    expect(press.figureCount).toBeGreaterThan(0);
    const figures = busy.zones
      .flatMap((z) => z.agents)
      .map((a) => press.figure(a.id))
      .filter((f) => f !== undefined);
    const spies: ReturnType<typeof vi.fn>[] = [];
    const originals: [{ dispose(): void }, () => void][] = [];
    press.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      for (const r of [obj.geometry, obj.material as THREE.Material]) {
        const spy = vi.fn();
        originals.push([r, r.dispose]);
        r.dispose = spy;
        spies.push(spy);
      }
    });
    mesh.dispose();
    for (const [r, dispose] of originals) r.dispose = dispose;
    expect(press.figureCount).toBe(0);
    expect(press.group.parent).toBeNull();
    for (const f of figures) expect(f.group.parent).toBeNull();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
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

  it("grows and shrinks the greybox town with a factory's worker slots", () => {
    const { world } = setup();
    const workers = (n: number): Factory =>
      factory('a/one', {
        zones: [
          {
            id: 'main',
            agents: Array.from({ length: n }, (_, i) => ({ ...busy.zones[0]!.agents[0]!, id: `worker-${i + 1}`, role: 'worker' as const })),
          },
        ],
      });
    world.sync([workers(3)]);
    expect(world.factoryIds).toEqual(['a/one']);
    expect(world.townDecor.slots).toBe(2);
    expect(world.townDecor.labels).toEqual(expect.arrayContaining(['one worker-2', 'one worker-3']));
    world.sync([workers(1)]);
    expect(world.townDecor.slots).toBe(0);
    world.sync([workers(0)]);
    expect(world.factoryIds).toEqual(['a/one']);
    expect(world.townDecor.slots).toBe(0);
    world.dispose();
  });

  it('draws no road from a factory to HQ, and keeps a factory across layout changes', () => {
    const { world } = setup();
    world.sync([factory('a/one'), factory('a/two')]);
    const one = world.factory('a/one')!;
    expect(one.group.getObjectByName('road.strip')).toBeUndefined();
    world.sync([factory('a/one'), factory('a/three')]);
    expect(world.factory('a/one')).toBe(one);
    expect(world.factory('a/two')).toBeUndefined();
  });

  it('builds HQ at the layout HQ centre, with its markers, and leaves nothing tagged hq at the origin', () => {
    const update = vi.spyOn(MarkersMesh.prototype, 'update');
    const { scene, world } = setup();
    const factories = [factory('a/one'), factory('a/two')];
    world.sync(factories);
    const layoutHq = townLayoutFor(placeFactories(factories.map((f) => f.id))).buildings.find((b) => b.type === 'hq')!;
    expect(world.hqCentre!.x).toBeCloseTo(layoutHq.position.x, 1);
    expect(world.hqCentre!.z).toBeCloseTo(layoutHq.position.z, 1);
    const tagged: THREE.Object3D[] = [];
    scene.traverse((o) => {
      if (o.userData.entityType === 'hq') tagged.push(o);
    });
    expect(tagged.length).toBeGreaterThan(0);
    const at = tagged[0]!.getWorldPosition(new THREE.Vector3());
    expect(at.x).toBeCloseTo(layoutHq.position.x, 1);
    expect(at.z).toBeCloseTo(layoutHq.position.z, 1);
    for (const o of tagged) expect(Math.hypot(...o.getWorldPosition(new THREE.Vector3()).toArray())).toBeGreaterThan(1);
    expect(update.mock.lastCall![1].get(HQ_ANCHOR)).toEqual(world.hqCentre);
    update.mockRestore();
    world.dispose();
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

  it('animates HQ and buildings through their slots', () => {
    const { world } = setup();
    world.sync([factory('a/one')]);
    const hqTick = vi.spyOn(world.hq, 'tick');
    const buildingTick = vi.spyOn(world.factory('a/one')!, 'tick');
    world.update(1000);
    world.update(1050);
    expect(hqTick.mock.calls).toEqual([[0], [0.05]]);
    expect(buildingTick.mock.calls).toEqual([[1000], [1050]]);
  });

  it('disposes HQ and every building on dispose', () => {
    const { scene, world } = setup();
    world.sync([factory('a/one'), factory('a/two')]);
    const meshes = [world.hq, world.factory('a/one')!, world.factory('a/two')!];
    const spies = meshes.map((m) => vi.spyOn(m, 'dispose'));
    world.dispose();
    for (const spy of spies) expect(spy).toHaveBeenCalledOnce();
    for (const m of meshes) expect(scene.children).not.toContain(m.group);
    expect(world.factoryIds).toEqual([]);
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

  it('adds a capsule per active worker, drops it when the session ends and on dispose', () => {
    const { scene, world } = setup();
    const worker = { ...busy.zones[0]!.agents[0]!, id: 'w1', role: 'worker' as const, currentIssue: 7 };
    world.sync([factory('a/one', { zones: [{ id: 'main', agents: [worker] }] })]);
    world.update(0);
    world.update(500);
    const group = scene.getObjectByName('commuters')!;
    expect(world.commuterStates.map((s) => s.key)).toEqual(['a/one:w1']);
    expect(group.children).toHaveLength(1);
    expect(Math.hypot(world.commuterStates[0]!.x, world.commuterStates[0]!.z)).toBeGreaterThan(0);

    world.sync([factory('a/one', { zones: [{ id: 'main', agents: [] }] })]);
    world.update(516);
    expect(world.commuterStates).toEqual([]);
    expect(group.children).toHaveLength(0);
    world.dispose();
    expect(group.parent).toBeNull();
  });

  it('removes everything on dispose', () => {
    const { scene, world } = setup();
    world.sync([factory('a/one'), factory('a/two')]);
    world.dispose();
    expect(world.factoryIds).toEqual([]);
    expect(scene.children).toEqual([]);
  });
});

describe('World with the busy fixture', () => {
  const BUSY = busy.id;

  /** A world fed by a store, the way main.ts wires them: every factories change syncs the world. */
  function live() {
    const { world } = setup();
    const store = new WorldStore();
    store.applySnapshot(busySnapshot);
    const sync = () => world.sync(store.getState().factories);
    store.subscribe('factories', sync);
    sync();
    const mesh = () => world.factory(BUSY)!;
    const zone = () => [...mesh().zoneMeshes.values()][0]!;
    const press = () => mesh().reviewPressMesh;
    /** A figure's position in the factory's own frame. */
    const local = (figure: AgentFigure): THREE.Vector3 => {
      mesh().group.updateMatrixWorld(true);
      return mesh().group.worldToLocal(figure.group.getWorldPosition(new THREE.Vector3()));
    };
    return { world, store, mesh, zone, press, local };
  }

  const reviewer = busy.zones[0]!.agents.find((a) => a.role === 'reviewer')!;
  const worker = busy.zones[0]!.agents.find((a) => a.role === 'worker')!;

  it('shows working figures, reviewing figures, clutter and crates', () => {
    const { zone, press, mesh } = live();
    const agents = busy.zones[0]!.agents;
    const workers = agents.filter(
      (a) => !isVisitor(a) && a.role !== 'reviewer' && a.role !== 'critic',
    );
    const reviewers = agents.filter((a) => a.role === 'reviewer' || a.role === 'critic');
    expect(workers.length).toBeGreaterThan(0);
    expect(reviewers.length).toBeGreaterThan(0);
    expect(zone().figureCount).toBe(workers.length);
    expect(press().figureCount).toBe(reviewers.length);
    expect(zone().clutterShown).toBeGreaterThan(0);
    expect(mesh().dockMesh.crateCount).toBe(busy.dockQueue.length);
    expect(mesh().dockMesh.crateCount).toBeGreaterThan(0);
  });

  it('stands reviewers at the review press, not in the worker zone', () => {
    const { zone, press, local } = live();
    expect(zone().figure(reviewer.id)).toBeUndefined();
    const figure = press().figure(reviewer.id)!;
    const at = local(figure);
    expect(Math.hypot(at.x - REVIEW_PRESS_POS.x, at.z - REVIEW_PRESS_POS.z)).toBeLessThan(2.5);
    const zoneAt = local(zone().figure(worker.id)!);
    expect(Math.hypot(at.x - zoneAt.x, at.z - zoneAt.z)).toBeGreaterThan(3);
  });

  it('keeps the review press clear of the zones and the dock', () => {
    const { mesh } = live();
    const press = new THREE.Vector3(REVIEW_PRESS_POS.x, 0, REVIEW_PRESS_POS.z);
    for (const zone of mesh().zoneMeshes.values()) {
      expect(press.distanceTo(zone.group.position)).toBeGreaterThan(5);
    }
    expect(press.distanceTo(mesh().dockMesh.group.position)).toBeGreaterThan(5);
  });

  it('ticks every factory from the world update', () => {
    const { world, mesh } = live();
    const tick = vi.spyOn(mesh(), 'tick');
    world.update(1234);
    expect(tick).toHaveBeenCalledWith(1234);
  });

  it('animates figures when the world updates', () => {
    const { world, zone } = live();
    const figure = zone().figure(worker.id)!;
    world.update(0);
    const pose0 = figure.leftArm.rotation.x;
    world.update(500);
    expect(figure.leftArm.rotation.x).not.toBe(pose0);
  });

  it('replays issue_finished: the worker walks to its rest spot, then stands still', () => {
    const { world, store, zone, press } = live();
    world.update(0);
    const figure = zone().figure(worker.id)!;
    const start = figure.group.position.clone();
    const clutter = zone().clutterShown;
    const reviewerAt = press().figure(reviewer.id)!.group.position.clone();
    expect(figure.walking).toBe(false);

    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 42, timestamp: 1 });
    expect(zone().figure(worker.id)).toBe(figure);
    expect(zone().clutterShown).toBeLessThan(clutter);

    world.update(100);
    expect(figure.walking).toBe(true);
    for (let t = 200; t <= 4000; t += 100) world.update(t);

    const rest = figureSpot(0, 'idle');
    expect(figure.walking).toBe(false);
    expect(figure.group.position.x).toBeCloseTo(rest.x, 1);
    expect(figure.group.position.z).toBeCloseTo(rest.z, 1);
    expect(figure.group.position.distanceTo(start)).toBeGreaterThan(1);

    const settled = figure.group.position.clone();
    world.update(4100);
    expect(figure.group.position.equals(settled)).toBe(true);
    // Unrelated figures stay where they were.
    expect(press().figure(reviewer.id)!.group.position.equals(reviewerAt)).toBe(true);
  });

  it('replays issue_started: an idle worker picks up the issue and walks to the bench', () => {
    const { world, store, zone } = live();
    store.applyEvent({ kind: 'issue_finished', factory: BUSY, issue: 42, timestamp: 1 });
    for (let t = 0; t <= 4000; t += 100) world.update(t);
    const figure = zone().figure(worker.id)!;
    const resting = figure.group.position.clone();

    store.applyEvent({ kind: 'issue_started', factory: BUSY, issue: 43, timestamp: 2 });
    world.update(4100);
    world.update(4200);
    expect(figure.walking).toBe(true);
    for (let t = 4300; t <= 8000; t += 100) world.update(t);
    const bench = figureSpot(0, 'working');
    expect(figure.walking).toBe(false);
    expect(figure.group.position.x).toBeCloseTo(bench.x, 1);
    expect(figure.group.position.z).toBeCloseTo(bench.z, 1);
    expect(figure.group.position.distanceTo(resting)).toBeGreaterThan(1);
  });

  it('replays events into the same meshes without rebuilding them', () => {
    const { store, mesh, zone, press } = live();
    const [m, z, p] = [mesh(), zone(), press()];
    const before = z.clutterShown;
    store.applyEvent({ kind: 'compact', factory: BUSY, issue: 42, reason: 'x', timestamp: 1 });
    store.applyEvent({ kind: 'clear', factory: BUSY, issue: 42, timestamp: 2 });
    expect([mesh(), zone(), press()]).toEqual([m, z, p]);
    expect(zone().clutterShown).toBeLessThan(before);
  });

  it('shows new dock crates from a snapshot with a longer queue', () => {
    const { store, mesh } = live();
    const longer: Factory = {
      ...busy,
      dockQueue: [...busy.dockQueue, { number: 44, title: 'Another', waitingMs: 1000 }],
    };
    store.applySnapshot({ ...busySnapshot, factories: [longer] });
    expect(mesh().dockMesh.crateCount).toBe(busy.dockQueue.length + 1);
  });

  it('walks a reviewer to its rest spot at the press when it goes idle', () => {
    const { world, store, press } = live();
    world.update(0);
    const figure = press().figure(reviewer.id)!;
    const start = figure.group.position.clone();
    // Reviewers are not driven by issue events; replay a fresh snapshot with the reviewer idle.
    const idle: Factory = {
      ...busy,
      zones: busy.zones.map((z) => ({
        ...z,
        agents: z.agents.map((a) =>
          a.id === reviewer.id ? { ...a, activity: 'idle' as const } : a,
        ),
      })),
    };
    store.applySnapshot({ ...busySnapshot, factories: [idle] });
    world.update(100);
    world.update(200);
    expect(figure.walking).toBe(true);
    for (let t = 300; t <= 5000; t += 100) world.update(t);
    const rest = pressSpot(0, 'idle');
    expect(figure.group.position.x).toBeCloseTo(rest.x, 1);
    expect(figure.group.position.z).toBeCloseTo(rest.z, 1);
    expect(figure.group.position.distanceTo(start)).toBeGreaterThan(1);
  });
});

describe('warehouse crates from the board', () => {
  const T = 1_000_000;
  const board = {
    columns: [
      {
        id: 'shipped' as const,
        title: 'Shipped',
        items: [4, 5, 6].map((number) => ({ number, title: `t${number}`, labels: [], column: 'shipped' as const, updatedAt: 0, source: 'owner' })),
      },
    ],
    flights: [{ kind: 'flight' as const, id: 1, status: 'shipped' as const, items: [1, 2, 3], finishedAt: T, message: '' }],
  };
  const crates = (world: WorldManager) => {
    const { phase, crates, overflow, planeCrates, planeVisible } = world.flight;
    return { phase, crates, overflow, planeCrates, planeVisible };
  };

  it('a cold start builds the same crates as replaying the full event history', () => {
    // The history, as main.ts feeds it before the board loads: 1-3 merge and fly, then 4-6 merge.
    const store = new WorldStore();
    store.applySnapshot({ ...busySnapshot, generatedAt: 0, hq: { ...busySnapshot.hq, warehouse: 0 } });
    const merged = (issue: number, at: number): WorldEvent => ({ kind: 'issue_finished', factory: busy.id, issue, timestamp: at });
    const history: WorldEvent[] = [
      merged(1, T + 1),
      merged(2, T + 2),
      merged(3, T + 3),
      { kind: 'flight', factory: busy.id, flight: 1, status: 'shipped', items: 3, timestamp: T + 4 },
      merged(4, T + 5),
      merged(5, T + 6),
      merged(6, T + 7),
    ];
    const replay = setup().world;
    for (const [i, e] of history.entries()) {
      store.applyEvent(e);
      replay.setWarehouse(store.getState().warehouse);
      if (e.kind === 'flight') replay.handleEvent(e, i * 100);
    }

    const cold = setup().world;
    cold.setWarehouseCrates(warehouseCrateIds(board));

    const later = 60_000;
    replay.update(later);
    cold.update(later);
    expect(crates(replay)).toEqual(crates(cold));
    expect(crates(cold)).toMatchObject({ phase: 'parked', crates: 3, planeCrates: 0 });
  });

  it('a stale crate set is corrected to the board-derived set on the next snapshot', () => {
    const { world } = setup();
    world.setWarehouseCrates([9, 10, 11, 12, 13]);
    world.update(0);
    expect(world.flight.crates).toBe(5);
    world.setWarehouseCrates(warehouseCrateIds(board));
    world.update(10);
    expect(world.flight).toMatchObject({ crates: 3, overflow: 0 });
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
