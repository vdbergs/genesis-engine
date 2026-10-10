import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createPainterlyHq } from './hq';

describe('painterly HQ', () => {
  it('is a roofless cutaway with lit rooms and no textures', () => {
    const hq = createPainterlyHq();
    const names: string[] = [];
    const maps: unknown[] = [];
    hq.object.traverse((o) => {
      names.push(o.name);
      const m = (o as THREE.Mesh).material as { map?: unknown } | undefined;
      if (m?.map) maps.push(m.map);
    });
    expect(names.some((n) => /roof/i.test(n))).toBe(false);
    expect(names).toContain('hq.light.ground');
    expect(names).toContain('hq.light.upper');
    expect(maps).toEqual([]);
    hq.dispose();
  });

  it('lights differently at noon and at dusk', () => {
    const hq = createPainterlyHq();
    const pool = hq.object.getObjectByName('hq.light.ground') as THREE.Mesh;
    const color = (m: number) => {
      hq.setMinutes(m);
      return (pool.material as THREE.MeshBasicMaterial).color.getHex();
    };
    expect(color(12 * 60)).not.toBe(color(18 * 60 + 30));
    expect(hq.daylight.phase).toBe('dusk');
    hq.dispose();
  });
});
