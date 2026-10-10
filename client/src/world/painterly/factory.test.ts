import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { busySnapshot, quietSnapshot } from '@world/fixtures';
import { createPainterlyFactory, PINES } from './factory';
import { ROOM_NAMES, ROOMS, createFactoryShell } from '../greybox/factory';
import { factoryPillState } from '../nameplate';

const quiet = quietSnapshot.factories[0]!;

const meshes = (root: THREE.Object3D): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) out.push(o);
  });
  return out;
};

describe('painterly factory', () => {
  it('is the greybox cutaway underneath: same five rooms and anchors, and roofless', () => {
    const grey = createFactoryShell(quiet);
    const shell = createPainterlyFactory(quiet);
    for (const name of ROOM_NAMES) {
      expect(shell.room(name).position.toArray()).toEqual(grey.room(name).position.toArray());
    }
    // Roofless: nothing in the building sits above the far walls and the nameplate anchor.
    for (const part of ['factory.scene', 'factory.pines']) {
      const box = new THREE.Box3().setFromObject(shell.group.getObjectByName(part)!);
      expect(box.max.y).toBeLessThan(6);
    }
    grey.dispose();
    shell.dispose();
  });

  it('lights all five rooms when open and darkens them when closed', () => {
    const shell = createPainterlyFactory({ ...quiet, isOpen: true });
    const light = (name: string): number =>
      ((shell.group.getObjectByName(`factory.light.${name}`) as THREE.Mesh).material as THREE.MeshBasicMaterial).color.getHex();
    const openColors = ROOM_NAMES.map(light);
    expect(new Set(openColors).size).toBe(1);
    shell.setFactory({ ...quiet, isOpen: false });
    expect(light('assembly')).not.toBe(openColors[0]);
    shell.dispose();
  });

  it('has a fixed decorative scene in every room, drawn from shapes', () => {
    const shell = createPainterlyFactory(quiet);
    const scene = shell.group.getObjectByName('factory.scene') as THREE.Mesh;
    const box = new THREE.Box3().setFromBufferAttribute(scene.geometry.getAttribute('position') as THREE.BufferAttribute);
    for (const name of ROOM_NAMES) {
      const r = ROOMS[name];
      expect(box.min.x).toBeLessThanOrEqual(r.x1);
      expect(box.max.x).toBeGreaterThanOrEqual(r.x0);
    }
    // Same scene whatever the board says.
    const before = scene.geometry.getAttribute('position').count;
    shell.setFactory(busySnapshot.factories[0]!);
    expect(scene.geometry.getAttribute('position').count).toBe(before);
    shell.dispose();
  });

  it('plants four pines on the grass, clear of the driveway', () => {
    const shell = createPainterlyFactory(quiet);
    expect(PINES).toHaveLength(4);
    for (const p of PINES) expect(Math.abs(p.x - 0)).toBeGreaterThan(1.5);
    expect(shell.group.getObjectByName('factory.pines')).toBeDefined();
    shell.dispose();
  });

  it('draws ink outlines and one status pill under the nameplate', () => {
    const shell = createPainterlyFactory(quiet);
    expect(shell.group.getObjectByName('factory.outline')).toBeDefined();
    expect(shell.group.getObjectByName('factory.pill')).toBeDefined();
    shell.dispose();
  });

  it('shows the pill state of the factory, and lunch break when the world says so', () => {
    const shell = createPainterlyFactory({ ...quiet, isOpen: true, nameplate: 'normal' });
    shell.setLunch(true);
    expect(shell.pillState).toBe('lunch-break');
    shell.setFactory({ ...quiet, isOpen: true, nameplate: 'needs-you' });
    expect(shell.pillState).toBe('needs-you');
    expect(factoryPillState({ ...quiet, nameplate: 'paused-awaiting-CEO' })).toBe('stalled');
    shell.dispose();
  });

  it('pulses the needs-you pill at 1 Hz', () => {
    const shell = createPainterlyFactory({ ...quiet, nameplate: 'needs-you' });
    const pill = shell.group.getObjectByName('factory.pill') as THREE.Sprite;
    shell.tick(0);
    const low = pill.material.opacity;
    shell.tick(500);
    expect(pill.material.opacity).toBeGreaterThan(low);
    shell.tick(1000);
    expect(pill.material.opacity).toBeCloseTo(low);
    shell.dispose();
  });

  it('adds no per-factory geometry beyond the shared scene', () => {
    const a = createPainterlyFactory(quiet);
    const b = createPainterlyFactory(quiet);
    const g = (s: THREE.Object3D) => meshes(s).find((m) => m.name === 'factory.scene')!.geometry;
    expect(g(a.group)).toBe(g(b.group));
    a.dispose();
    b.dispose();
  });
});
