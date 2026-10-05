import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { busySnapshot, limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import { buildHq, getSlot } from '../assets';
import { GreyboxHq } from './hq';
import { greyboxMaterials as M } from './palette';

const named = (hq: GreyboxHq, name: string): THREE.Object3D => {
  const found = hq.object.getObjectByName(name);
  if (!found) throw new Error(`no ${name}`);
  return found;
};

const triangles = (root: THREE.Object3D): number => {
  let count = 0;
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    count += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return count;
};

describe('greybox HQ', () => {
  it('is the hq slot in greybox style', () => {
    const asset = getSlot('hq', 'greybox')({});
    expect(asset.object.name).toBe('hq');
    asset.dispose();
  });

  it('has the named parts, with the upper floor 3 m above the ground floor', () => {
    const hq = new GreyboxHq();
    for (const name of [
      'hq.floor-0',
      'hq.floor-1',
      'hq.stairs',
      'hq.ceo-office',
      'hq.garage',
      'hq.baler',
      'hq.fuel-gauge',
      'hq.board',
    ]) {
      expect(hq.object.getObjectByName(name), name).toBeDefined();
    }
    expect(named(hq, 'hq.floor-1').position.y - named(hq, 'hq.floor-0').position.y).toBe(3);
  });

  it('fills the gauge in proportion to weekly usage and colours it by level', () => {
    const hq = new GreyboxHq();
    const fill = named(hq, 'hq.fuel-gauge.fill') as THREE.Mesh;
    hq.setUsage(quietSnapshot.hq.usage);
    const quiet = fill.scale.y;
    expect(fill.material).toBe(M.gaugeGreen);
    hq.setUsage({
      ...quietSnapshot.hq.usage,
      weeklyFraction: quietSnapshot.hq.usage.weeklyFraction * 2,
    });
    expect(fill.scale.y / quiet).toBeCloseTo(2);
    hq.setUsage(busySnapshot.hq.usage);
    expect(fill.material).toBe(M.gaugeAmber);
    hq.setUsage(limitReachedSnapshot.hq.usage);
    expect(fill.material).toBe(M.gaugeRed);
    const marker = named(hq, 'hq.fuel-gauge.limit');
    expect(marker.visible).toBe(true);
    expect(marker.position.y).toBeCloseTo(limitReachedSnapshot.hq.usage.currentLimit * 4);
  });

  it('moves the baler plate only while compression is active', () => {
    const asset = buildHq('greybox');
    const plate = asset.object.getObjectByName('hq.baler.plate')!;
    asset.mesh.setUsage(busySnapshot.hq.usage);
    const rest = plate.position.y;
    asset.update(null, 0);
    asset.update(null, 50);
    asset.update(null, 150);
    expect(plate.position.y).not.toBe(rest);
    asset.mesh.setProxyHealthy(false);
    const held = plate.position.y;
    asset.update(null, 250);
    asset.update(null, 350);
    expect(plate.position.y).toBe(held);
    asset.dispose();
  });

  it('dims the floors when the limit is reached', () => {
    const hq = new GreyboxHq();
    const floors = ['hq.floor-0', 'hq.floor-1'].map((n) => named(hq, n) as THREE.Mesh);
    hq.setUsage(busySnapshot.hq.usage);
    for (const f of floors) expect(f.material).toBe(M.floor);
    hq.setUsage(limitReachedSnapshot.hq.usage);
    for (const f of floors) expect(f.material).toBe(M.dim);
  });

  it('stays within the triangle budget', () => {
    expect(triangles(new GreyboxHq().object)).toBeLessThanOrEqual(15000);
  });
});
