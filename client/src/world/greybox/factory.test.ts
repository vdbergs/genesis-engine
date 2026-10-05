import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { busySnapshot } from '@world/fixtures';
import { buildFactory } from '../assets';
import { greyboxMaterials as M } from './palette';
import { activeRooms, ROOM_NAMES } from './factory';

function fakeCanvas(): HTMLCanvasElement {
  const ctx = new Proxy({}, { get: () => () => ({ width: 0 }), set: () => true });
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

const busy = busySnapshot.factories[0];
const build = (factory = busy) => buildFactory('greybox', factory, fakeCanvas);
const part = (root: THREE.Object3D, name: string): THREE.Mesh => {
  const found = root.getObjectByName(name);
  expect(found, name).toBeInstanceOf(THREE.Mesh);
  return found as THREE.Mesh;
};
const bounds = (mesh: THREE.Mesh): THREE.Box3 => new THREE.Box3().setFromObject(mesh);
const quiet = { ...busy, zones: [], dockQueue: [] };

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
    expect(bounds(part(asset.object, 'factory.room.office')).min.y).toBeCloseTo(3);
    for (const r of ['assembly', 'print', 'qa', 'dock'])
      expect(bounds(part(asset.object, `factory.room.${r}`)).min.y).toBeCloseTo(0);
    asset.dispose();
  });

  it('cuts near walls to 1 m and stands far walls 3 m', () => {
    const asset = build();
    expect(bounds(part(asset.object, 'factory.walls.near')).max.y).toBeCloseTo(1);
    expect(bounds(part(asset.object, 'factory.walls.far')).max.y).toBeCloseTo(3);
    asset.dispose();
  });

  it('lights active rooms and dims quiet ones', () => {
    const working = build();
    expect(activeRooms(busy).assembly).toBe(true);
    expect(part(working.object, 'factory.room.assembly').material).toBe(M.floorActive);
    const idle = build(quiet);
    for (const r of ROOM_NAMES)
      expect(part(idle.object, `factory.room.${r}`).material).toBe(M.floorQuiet);
    working.dispose();
    idle.dispose();
  });

  it('dims every room and lowers the door when closed', () => {
    const asset = build();
    const door = part(asset.object, 'factory.roller-door');
    const openBottom = bounds(door).min.y;
    asset.mesh.setFactory({ ...busy, isOpen: false });
    for (const r of ROOM_NAMES)
      expect(part(asset.object, `factory.room.${r}`).material).toBe(M.floorDim);
    expect(bounds(door).min.y).toBeLessThan(openBottom);
    expect(bounds(door).min.y).toBeCloseTo(0);
    asset.mesh.setFactory(busy);
    expect(bounds(door).min.y).toBeCloseTo(openBottom);
    asset.dispose();
  });

  it('stays within the triangle and mesh budgets', () => {
    const asset = build();
    let triangles = 0;
    let meshes = 0;
    asset.object.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || !o.name.startsWith('factory.')) return;
      meshes++;
      const g = o.geometry as THREE.BufferGeometry;
      triangles += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    });
    expect(triangles).toBeLessThanOrEqual(12000);
    expect(meshes).toBeLessThanOrEqual(15);
    asset.dispose();
  });

  it('keeps ten busy factories within 150 draw calls', () => {
    const assets = Array.from({ length: 10 }, (_, i) =>
      build(busySnapshot.factories[i % busySnapshot.factories.length]),
    );
    let calls = 0;
    for (const asset of assets)
      asset.object.traverseVisible((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) calls++;
      });
    console.log('draw calls', calls);
    expect(calls).toBeLessThanOrEqual(150);
    for (const asset of assets) asset.dispose();
  });

  it('disposes the geometry it built', () => {
    const asset = build();
    const geometries = new Set<THREE.BufferGeometry>();
    asset.object.traverse((o) => {
      if (o instanceof THREE.Mesh && o.name.startsWith('factory.')) geometries.add(o.geometry);
    });
    let disposed = 0;
    for (const g of geometries) g.addEventListener('dispose', () => disposed++);
    asset.dispose();
    expect(disposed).toBe(geometries.size);
  });
});
