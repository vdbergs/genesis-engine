import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { busySnapshot } from '@world/fixtures';
import type { Agent, Factory } from '@world/types';
import { FactoryMesh } from './meshes';

function fakeCanvas(): HTMLCanvasElement {
  const ctx = new Proxy({}, { get: () => () => ({ width: 0 }), set: () => true });
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

const busy = busySnapshot.factories[0] as Factory;
const agent = (id: string, role: Agent['role'], activity: Agent['activity']): Agent => ({
  id,
  role,
  model: 'sonnet',
  activity,
  currentIssue: 50,
  contextFill: 0.9,
});

/** The busy factory with one zone holding exactly these agents. */
const withAgents = (...agents: Agent[]): Factory => ({
  ...busy,
  zones: [{ id: 'main', agents }],
});

type Resource = THREE.BufferGeometry | THREE.Material | THREE.Texture;

/** Every geometry, material and texture reachable from a mesh's group right now. */
function collect(root: THREE.Object3D, into: Set<Resource>): void {
  root.traverse((o) => {
    const obj = o as THREE.Mesh & THREE.Sprite;
    if (obj.geometry) into.add(obj.geometry);
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const m of mats) {
      into.add(m);
      const map = (m as THREE.MeshBasicMaterial).map;
      if (map) into.add(map);
    }
  });
}

/** One life of a factory: rescues and crew come, work, are sent home, then the factory goes. */
function life(disposed: Set<Resource>): Set<Resource> {
  const seen = new Set<Resource>();
  const watch = (): void => {
    const fresh = new Set<Resource>();
    collect(mesh.group, fresh);
    for (const r of fresh) {
      if (seen.has(r)) continue;
      seen.add(r);
      r.addEventListener('dispose', () => disposed.add(r));
    }
  };
  const mesh = new FactoryMesh(busy, fakeCanvas);
  mesh.setHqDistance(30);
  mesh.setPlateDistance(20);
  const crowd = [
    agent('worker-1', 'worker', 'compacting'),
    agent('senior-1', 'rescue-senior', 'working'),
    agent('chief-1', 'rescue-chief', 'working'),
    agent('crew-1', 'cleaning-crew', 'working'),
  ];
  mesh.setFactory(withAgents(...crowd));
  let t = 0;
  const run = (ms: number): void => {
    for (const end = t + ms; t < end; t += 100) {
      mesh.tick(t);
      watch();
    }
  };
  run(20_000);
  expect(mesh.visitStates.length).toBe(3);
  mesh.setFactory(withAgents(agent('worker-1', 'worker', 'working')));
  run(20_000);
  expect(mesh.visitStates).toEqual([]);
  mesh.dispose();
  return seen;
}

describe('adding and removing rescues and factories', () => {
  it('disposes every geometry, material and texture a factory and its visitors own', () => {
    const disposed = new Set<Resource>();
    // The first life creates the shared resources; later lives must only add owned ones.
    const first = life(disposed);
    const lives = Array.from({ length: 20 }, () => life(disposed));

    const owned = lives.map((seen) => [...seen].filter((r) => !first.has(r)));
    // Shared resources live on past every life: nothing new may accrue there.
    for (const l of lives) for (const r of l) if (first.has(r)) expect(disposed.has(r)).toBe(false);

    const leaked = owned.flat().filter((r) => !disposed.has(r));
    expect(leaked.map((r) => `${r.type}:${r.name}`)).toEqual([]);
    expect(owned.every((o) => o.length === owned[0]?.length)).toBe(true);
  });
});
