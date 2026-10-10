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

  it('shows the striped barrier only while the gate is closed', () => {
    const hq = new GreyboxHq();
    const barrier = named(hq, 'hq.drain-gate');
    expect(barrier.userData.entityType).toBe('marker.drain-gate');
    expect(barrier.visible).toBe(false);
    hq.setGateClosed(true);
    expect(barrier.visible).toBe(true);
    hq.setGateClosed(false);
    expect(barrier.visible).toBe(false);
  });

  it('shows the Headroom-down beacon with the running downtime only during an outage', () => {
    const hq = new GreyboxHq();
    const beacon = named(hq, 'hq.headroom-down');
    expect(beacon.userData.entityType).toBe('marker.headroom-down');
    expect(beacon.visible).toBe(false);
    hq.setHeadroomDown(1_000, 66_000);
    expect(beacon.visible).toBe(true);
    expect(hq.headroomText).toBe('Headroom down 1m 05s');
    hq.setHeadroomDown(1_000, 71_000);
    expect(hq.headroomText).toBe('Headroom down 1m 10s');
    hq.setHeadroomDown(null, 80_000);
    expect(beacon.visible).toBe(false);
    expect(hq.headroomText).toBe('');
  });

  it('shows the restart-due sign with the commit count only while a restart is due', () => {
    const hq = new GreyboxHq();
    const sign = named(hq, 'hq.restart-due');
    expect(sign.userData.entityType).toBe('marker.restart-due');
    expect(sign.visible).toBe(false);
    hq.setRestartDue(3);
    expect(sign.visible).toBe(true);
    expect(hq.restartDueText).toBe('3 commits');
    hq.setRestartDue(1);
    expect(hq.restartDueText).toBe('1 commit');
    hq.setRestartDue(null);
    expect(sign.visible).toBe(false);
    expect(hq.restartDueText).toBe('');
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

  it('colours the gauge green, amber and red by alert level', () => {
    const hq = new GreyboxHq();
    const fill = named(hq, 'hq.fuel-gauge.fill') as THREE.Mesh;
    const base = quietSnapshot.hq.usage;
    const expected = { green: M.gaugeGreen, amber: M.gaugeAmber, red: M.gaugeRed } as const;
    for (const level of ['green', 'amber', 'red'] as const) {
      hq.setUsage({ ...base, alertLevel: level });
      expect(fill.material, level).toBe(expected[level]);
    }
  });

  it('cuts near walls to 1 m and keeps far walls full height, with darker tops', () => {
    const hq = new GreyboxHq();
    const top = (n: string): number => {
      const box = new THREE.Box3().setFromObject(named(hq, n));
      return box.max.y - box.min.y;
    };
    for (const storey of [0, 1]) {
      expect(top(`hq.wall-${storey}.south`) + top(`hq.wall-${storey}.south.top`)).toBeCloseTo(1);
      expect(top(`hq.wall-${storey}.east`) + top(`hq.wall-${storey}.east.top`)).toBeCloseTo(1);
      expect(top(`hq.wall-${storey}.north`) + top(`hq.wall-${storey}.north.top`)).toBeCloseTo(3);
    }
    expect((named(hq, 'hq.wall-0.north.top') as THREE.Mesh).material).toBe(M.wallCutTop);
    expect(top('hq.wall-0.west') + top('hq.wall-0.west.top')).toBeCloseTo(3);
  });

  it('leaves the ground floor visible from above', () => {
    const hq = new GreyboxHq();
    const slab = new THREE.Box3().setFromObject(named(hq, 'hq.floor-1'));
    const ground = new THREE.Box3().setFromObject(named(hq, 'hq.floor-0'));
    const area = (b: THREE.Box3): number => (b.max.x - b.min.x) * (b.max.z - b.min.z);
    expect(area(slab)).toBeLessThan(area(ground) / 2);
    for (const name of ['hq.board', 'hq.garage', 'hq.baler']) {
      const box = new THREE.Box3().setFromObject(named(hq, name));
      const overlaps =
        box.min.x < slab.max.x &&
        box.max.x > slab.min.x &&
        box.min.z < slab.max.z &&
        box.max.z > slab.min.z;
      expect(overlaps, name).toBe(false);
    }
  });

  it('has stairs that reach the slab top without entering the slab', () => {
    const hq = new GreyboxHq();
    const stairs = new THREE.Box3().setFromObject(named(hq, 'hq.stairs'));
    const slab = new THREE.Box3().setFromObject(named(hq, 'hq.floor-1'));
    expect(stairs.max.y).toBeCloseTo(slab.max.y);
    expect(stairs.max.x).toBeLessThanOrEqual(slab.min.x + 1e-6);
  });

  it('stays within the triangle budget', () => {
    expect(triangles(new GreyboxHq().object)).toBeLessThanOrEqual(15000);
  });
});
