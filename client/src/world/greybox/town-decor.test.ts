import { describe, it, expect } from 'vitest';
import { buildTownLayout } from '@world/town-layout';
import * as THREE from 'three';
import { greyboxMaterials } from './palette';
import { buildTownDecor } from './town-decor';
import * as roadsModule from '../roads';

describe('greybox town decor', () => {
  it('labels HQ, warehouse and airstrip, and draws the street strips', () => {
    const layout = buildTownLayout(['a/f1', 'a/f2']);
    const decor = buildTownDecor(layout, new Set(['a/f1', 'a/f2']));
    expect(decor.labels).toEqual(expect.arrayContaining(['HQ', 'Warehouse', 'Airstrip']));
    expect(decor.slots).toBe(0);
    expect(decor.roads).toBeGreaterThan(0);
    decor.dispose();
  });

  it('draws a labelled grey block for each factory without a building', () => {
    const layout = buildTownLayout(['a/f1', 'a/f2', 'a/f3']);
    const decor = buildTownDecor(layout, new Set());
    expect(decor.slots).toBe(3);
    expect(decor.group.getObjectByName('slot.a/f1')).toBeDefined();
    // The streets, every driveway that is not part of the airport road or taxiway, and the footpath.
    const driveways = layout.driveways.filter((d) => d.street !== 'airport' && d.street !== 'taxiway');
    expect(decor.roads).toBe(layout.streets.length + driveways.length + 1);
    decor.dispose();
  });

  it('draws a stop sign on every approach of every crossing', () => {
    const layout = buildTownLayout(['a/f1', 'a/f2', 'a/f3', 'a/f4']);
    const decor = buildTownDecor(layout, new Set());
    const approaches = layout.crossings.flatMap((c) => c.stops.map((s) => `stop-sign.${c.id}.${s.approach}`));
    // Six four-way crossings of the grid, plus the cargo road crossing the north street.
    expect(layout.crossings.length).toBeGreaterThanOrEqual(7);
    for (const c of layout.crossings) expect(c.stops.length).toBeGreaterThanOrEqual(2);
    expect(decor.stops).toBe(approaches.length);
    for (const name of approaches) expect(decor.group.getObjectByName(name), name).toBeDefined();
    decor.dispose();
  });

  it('draws no road from HQ to a factory: HQ has only its own driveway', () => {
    const layout = buildTownLayout(['a/f1', 'a/f2', 'a/f3', 'a/f4']);
    const decor = buildTownDecor(layout, new Set());
    const hq = layout.buildings.find((b) => b.id === 'hq')!;
    const factories = layout.buildings.filter((b) => b.type === 'factory');
    const near = (p: THREE.Vector3, q: { x: number; z: number }, r: number): boolean =>
      Math.hypot(p.x - q.x, p.z - q.z) < r;
    const reach = (b: { size: { width: number; depth: number } }): number => Math.max(b.size.width, b.size.depth) / 2 + 1;
    let atHq = 0;
    const streets: string[] = [];
    decor.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o.name !== 'road.strip') return;
      const street = o.userData.street as string;
      streets.push(street);
      // The strip's two ends, from its centre, length and heading.
      const dir = new THREE.Vector3(Math.sin(o.rotation.y), 0, Math.cos(o.rotation.y));
      const ends = [o.position.clone().addScaledVector(dir, o.scale.z / 2), o.position.clone().addScaledVector(dir, -o.scale.z / 2)];
      if (!ends.some((e) => near(e, hq.position, reach(hq)))) return;
      if (street.startsWith('driveway.')) atHq++;
      for (const f of factories) expect(ends.some((e) => near(e, f.position, reach(f))), street).toBe(false);
    });
    expect(streets).toContain('driveway.hq');
    expect(atHq).toBe(1);
    // The old straight road from HQ to a factory is gone from the code too.
    expect(Object.keys(roadsModule)).not.toContain('RoadMesh');
    decor.dispose();
  });

  it('draws the gate markers, 20 parking bays and the plot blocks with signs, in the greybox palette', () => {
    const layout = buildTownLayout(['a/f1']);
    const decor = buildTownDecor(layout, new Set(['a/f1']));
    const plots = layout.buildings.filter((b) => b.type === 'plot');
    expect(decor.gates).toBe(2);
    expect(decor.bays).toBe(20);
    expect(decor.plots).toBe(plots.length);
    expect(decor.labels).toEqual(expect.arrayContaining(['Gate A', 'Gate B', ...plots.map((p) => p.id)]));
    const palette = new Set<unknown>(Object.values(greyboxMaterials));
    decor.group.traverse((o) => {
      if (o instanceof THREE.Mesh) expect(palette.has(o.material)).toBe(true);
    });
    decor.dispose();
  });
});
