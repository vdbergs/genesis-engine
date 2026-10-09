import { describe, it, expect } from 'vitest';
import { buildTownLayout } from '@world/town-layout';
import * as THREE from 'three';
import { greyboxMaterials } from './palette';
import { buildTownDecor } from './town-decor';

describe('greybox town decor', () => {
  it('labels HQ, warehouse and airstrip, and draws a road strip per spoke', () => {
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
    // Every road: the factories have no buildings of their own here.
    expect(decor.roads).toBe(layout.roads.length);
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
