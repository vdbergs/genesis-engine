import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { busySnapshot } from '@world/fixtures';
import type { Factory } from '@world/types';
import { buildFactory, type FactoryAsset } from '../assets';
import { withDemoFactories } from '../demo';
import { GREY } from './palette';
import { activeRooms, createFactoryShell, floorColor, ROOM_NAMES, roomOrigin, ROOMS, visitPoints } from './factory';

function fakeCanvas(): HTMLCanvasElement {
  const ctx = new Proxy({}, { get: () => () => ({ width: 0 }), set: () => true });
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

const busy = busySnapshot.factories[0];
const build = (factory = busy) => buildFactory('greybox', factory, fakeCanvas);
const part = (root: THREE.Object3D, name: string): THREE.Object3D => {
  const found = root.getObjectByName(name);
  expect(found, name).toBeDefined();
  return found!;
};
const bounds = (o: THREE.Object3D): THREE.Box3 => {
  o.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(o);
};
const quiet = { ...busy, zones: [], dockQueue: [] };

/** Height of the first surface straight down from above `x`,`z`. */
function surfaceAt(root: THREE.Object3D, x: number, z: number): number {
  root.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
  const shell = ['factory.shell', 'factory.floors'].map((n) => part(root, n));
  const [hit] = ray.intersectObjects(shell, false);
  expect(hit, `surface at ${x},${z}`).toBeDefined();
  return hit!.point.y;
}

/** The room a factory-local point stands in, by footprint (the office is above the hall). */
function roomAt(p: THREE.Vector3): string | undefined {
  return ROOM_NAMES.filter((n) => n !== 'office').find((n) => {
    const r = ROOMS[n];
    return p.x > r.x0 && p.x < r.x1 && p.z > r.z0 && p.z < r.z1;
  });
}

/** Factory-local position of `o` inside `asset`. */
function local(asset: FactoryAsset, o: THREE.Object3D): THREE.Vector3 {
  asset.object.updateMatrixWorld(true);
  return asset.object.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
}

/** Agent figures: drawn by the figure slot, counted against its own budget. */
function figures(asset: FactoryAsset, factory: Factory): Set<THREE.Object3D> {
  const out = new Set<THREE.Object3D>();
  const ids = factory.zones.flatMap((z) => z.agents.map((a) => a.id));
  for (const id of ids) {
    for (const zone of asset.mesh.zoneMeshes.values()) {
      const f = zone.figure(id);
      if (f) out.add(f.group);
    }
    const f = asset.mesh.reviewPressMesh.figure(id);
    if (f) out.add(f.group);
  }
  return out;
}

/** Draw calls `root` makes: one per visible mesh, sprite or non-empty instanced mesh, skipping `skip`. */
function drawCalls(root: THREE.Object3D, skip = new Set<THREE.Object3D>()): number {
  if (!root.visible || skip.has(root)) return 0;
  let calls = 0;
  if (root instanceof THREE.InstancedMesh) calls = root.count > 0 ? 1 : 0;
  else if (root instanceof THREE.Mesh || root instanceof THREE.Sprite) calls = 1;
  for (const child of root.children) calls += drawCalls(child, skip);
  return calls;
}

function triangles(root: THREE.Object3D): number {
  let total = 0;
  root.traverseVisible((o) => {
    if (o instanceof THREE.Sprite) total += 2;
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    const per = (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    total += per * (o instanceof THREE.InstancedMesh ? o.count : 1);
  });
  return total;
}

describe('greybox factory', () => {
  it('has the five rooms, the chimney and the roller door', () => {
    const asset = build();
    const names = ROOM_NAMES.map((r) => `factory.room.${r}`);
    for (const name of [...names, 'factory.chimney', 'factory.roller-door'])
      part(asset.object, name);
    asset.dispose();
  });

  it('puts the office floor one storey up and the others on the ground', () => {
    const asset = build();
    expect(part(asset.object, 'factory.room.office').position.y).toBeCloseTo(3.1);
    // Clear of the office walls and desk: the top of the office floor.
    expect(surfaceAt(asset.object, 2.6, -1)).toBeCloseTo(3.1);
    for (const r of ['assembly', 'print', 'qa', 'dock'] as const)
      expect(part(asset.object, `factory.room.${r}`).position.y).toBeCloseTo(0.1);
    expect(surfaceAt(asset.object, -5, 1)).toBeCloseTo(0.1);
    asset.dispose();
  });

  it('cuts near walls to 1 m and stands far walls 3 m', () => {
    const asset = build();
    // Front, right and interior walls.
    for (const [x, z] of [
      [-6, 3.85],
      [7.85, -2],
      [-2, -3],
      [7, 0.5],
    ])
      expect(surfaceAt(asset.object, x, z)).toBeCloseTo(1);
    // Back and left walls.
    for (const [x, z] of [
      [-4, -3.85],
      [-7.85, 2],
    ])
      expect(surfaceAt(asset.object, x, z)).toBeCloseTo(3);
    asset.dispose();
  });

  it('lights active rooms and dims quiet ones', () => {
    const working = build();
    expect(activeRooms(busy).assembly).toBe(true);
    expect(floorColor(working.object, 'assembly')).toBe(GREY.floorActive);
    const idle = build(quiet);
    for (const r of ROOM_NAMES) expect(floorColor(idle.object, r)).toBe(GREY.floorQuiet);
    expect(GREY.floorActive).toBeGreaterThan(GREY.floorQuiet);
    working.dispose();
    idle.dispose();
  });

  it('dims every room and lowers the door when closed', () => {
    const asset = build();
    const door = part(asset.object, 'factory.roller-door');
    const openBottom = bounds(door).min.y;
    asset.mesh.setFactory({ ...busy, isOpen: false });
    for (const r of ROOM_NAMES) expect(floorColor(asset.object, r)).toBe(GREY.floorDim);
    expect(bounds(door).min.y).toBeLessThan(openBottom);
    expect(bounds(door).min.y).toBeCloseTo(0);
    asset.mesh.setFactory(busy);
    expect(floorColor(asset.object, 'assembly')).toBe(GREY.floorActive);
    expect(bounds(door).min.y).toBeCloseTo(openBottom);
    asset.dispose();
  });

  it('attaches zones, clutter, the dock, the review press and the nameplate to their rooms', () => {
    const asset = build();
    const room = (name: string) => part(asset.object, `factory.room.${name}`);
    const zones = [...asset.mesh.zoneMeshes.values()];
    expect(zones.length).toBeGreaterThan(0);
    for (const zone of zones) {
      expect(zone.group.parent).toBe(room('assembly'));
      expect(roomAt(local(asset, zone.group))).toBe('assembly');
      // The clutter is part of the zone, so it lies inside the hall too.
      const pad = bounds(zone.group);
      for (const x of [pad.min.x, pad.max.x])
        for (const z of [pad.min.z, pad.max.z])
          expect(roomAt(asset.object.worldToLocal(new THREE.Vector3(x, 0, z)))).toBe('assembly');
    }
    expect(asset.mesh.dockMesh.group.parent).toBe(room('dock'));
    expect(roomAt(local(asset, asset.mesh.dockMesh.group))).toBe('dock');
    expect(asset.mesh.reviewPressMesh.group.parent).toBe(room('print'));
    expect(roomAt(local(asset, asset.mesh.reviewPressMesh.group))).toBe('print');
    expect(asset.mesh.nameplate.parent).toBe(room('office'));
    expect(local(asset, asset.mesh.nameplate).y).toBeCloseTo(12);
    asset.dispose();
  });

  it('keeps every crate of a full dock inside the yard', () => {
    const full = {
      ...busy,
      dockQueue: Array.from({ length: 40 }, (_, i) => ({ number: i, title: '', waitingMs: 0 })),
    };
    const asset = build(full);
    const box = bounds(asset.mesh.dockMesh.group);
    const dock = ROOMS.dock;
    expect(box.min.x).toBeGreaterThan(dock.x0 + 0.15);
    expect(box.max.x).toBeLessThan(dock.x1 - 0.3);
    expect(box.min.z).toBeGreaterThan(dock.z0 + 0.15);
    expect(box.max.z).toBeLessThan(dock.z1 - 0.3);
    asset.dispose();
  });

  it('walks visitors in at the roller door and through the hall doorway', () => {
    const points = visitPoints(40, { x: 0, z: 0.6 }, { x: 0, z: 0.8 });
    const end = points.at(-1)!;
    const hall = roomOrigin('assembly');
    expect(end.x).toBeCloseTo(hall.x);
    expect(end.z).toBeCloseTo(hall.z + 1.4);
    // Every leg crosses the front wall (z 4) inside the door and the hall wall (z 0.5) inside its gap.
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1]!, points[i]!];
      for (const [wallZ, gap] of [
        [4, [-1, 3]],
        [0.5, [1.5, 6]],
      ] as const) {
        if ((a.z - wallZ) * (b.z - wallZ) >= 0) continue;
        const x = a.x + ((wallZ - a.z) / (b.z - a.z)) * (b.x - a.x);
        expect(x).toBeGreaterThan(gap[0]);
        expect(x).toBeLessThan(gap[1]);
      }
    }
  });

  it('puts the select ring around the footprint', () => {
    const asset = build();
    asset.mesh.setHighlight(false, true);
    const ring = [...asset.object.children].find(
      (o): o is THREE.Mesh => o instanceof THREE.Mesh && o.geometry instanceof THREE.RingGeometry,
    )!;
    expect(ring.visible).toBe(true);
    expect((ring.geometry as THREE.RingGeometry).parameters.innerRadius).toBeGreaterThan(
      Math.hypot(8, 4),
    );
    asset.dispose();
  });

  it('builds no painterly materials', () => {
    const asset = build();
    asset.object.traverse((o) => {
      if (o instanceof THREE.Mesh) expect(o.material).not.toBeInstanceOf(THREE.MeshToonMaterial);
    });
    asset.dispose();
  });

  it('stays within 12,000 triangles per factory, figures and all', () => {
    const asset = build();
    asset.mesh.setHqDistance(40);
    asset.update(undefined, 0);
    expect(triangles(asset.object)).toBeLessThanOrEqual(12000);
    asset.dispose();
  });

  it('draws the static shell and its signs in five calls', () => {
    const asset = build();
    const shell = part(asset.object, 'factory');
    const rooms = new Set(ROOM_NAMES.map((r) => part(asset.object, `factory.room.${r}`)));
    expect(drawCalls(shell, rooms)).toBe(5);
    asset.dispose();
  });

  it('keeps ten busy factories within 160 draw calls', () => {
    // The busy fixture padded to ten, as `?fixture=busy&factories=10` shows it: needs-you and closed looks included.
    const town = withDemoFactories(busySnapshot.factories, 10);
    const assets = town.map((f) => build(f));
    assets.forEach((a, i) => {
      a.mesh.setHqDistance(40 + i * 10);
      a.update(undefined, 0);
    });
    assets[0]!.mesh.setHighlight(true, true);
    // Everything each factory draws, nameplate, halo, ring, road, zones, dock, press and visitors
    // included; only the agent figures are left out, as they come from the figure slot.
    const calls = assets.reduce((sum, a, i) => sum + drawCalls(a.object, figures(a, town[i]!)), 0);
    expect(calls).toBeLessThanOrEqual(160);
    for (const asset of assets) asset.dispose();
  });

  it('redraws the line sign as its ticket moves, on the room signs board', () => {
    const shell = createFactoryShell(busy);
    expect(shell.lineSign()).toMatchObject({ kind: 'idle', text: 'Idle' });
    shell.setLine({ issue: 248, stage: 'Building', round: null, roundWarning: false });
    expect(shell.lineSign()).toMatchObject({ kind: 'working', text: '#248 Building' });
    shell.setLine({ issue: 248, stage: 'Tests', round: null, roundWarning: false });
    expect(shell.lineSign()?.text).toBe('#248 Tests');
    expect(shell.lineSign()?.badge).toBeUndefined();
    expect(shell.lineSignObject.name).toBe('factory.signs');
    shell.dispose();
  });

  it('badges a busy line with its round, warning-styled from round 3', () => {
    const shell = createFactoryShell(busy);
    shell.setLine({ issue: 248, stage: 'Building', round: 2, roundWarning: false });
    expect(shell.lineSign()?.badge).toEqual({ text: 'R2', warn: false });
    shell.setLine({ issue: 248, stage: 'Building', round: 3, roundWarning: true });
    expect(shell.lineSign()?.badge).toEqual({ text: 'R3', warn: true });
    shell.setLine(null);
    expect(shell.lineSign()?.badge).toBeUndefined();
    shell.dispose();
  });

  it('disposes the geometry it built', () => {
    const asset = build();
    const floors = (part(asset.object, 'factory.floors') as THREE.Mesh).geometry;
    let disposed = 0;
    floors.addEventListener('dispose', () => disposed++);
    asset.dispose();
    expect(disposed).toBe(1);
    expect(asset.object.getObjectByName('factory')).toBeUndefined();
  });
});
