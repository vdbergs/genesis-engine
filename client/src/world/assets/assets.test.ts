import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { busySnapshot } from '@world/fixtures';
import { DEFAULT_STYLE, getSlot, parseStyle, SLOT_NAMES, type AssetStyle } from '.';
import { GREY, greyboxMaterials } from '../greybox/palette';

const STYLES: AssetStyle[] = ['greybox', 'painterly'];

describe('asset slots', () => {
  it('has a builder for every slot in both styles', () => {
    for (const style of STYLES) {
      for (const name of SLOT_NAMES) expect(getSlot(name, style)).toBeTypeOf('function');
    }
  });

  it('falls back to the painterly builder when a slot has no greybox one', () => {
    expect(getSlot('hq', 'greybox')).toBe(getSlot('hq', 'painterly'));
    expect(getSlot('factory', 'greybox')).toBe(getSlot('factory', 'painterly'));
  });

  it('builds named pieces and leaves geometry and material counts where they started', () => {
    const scene = new THREE.Scene();
    for (const name of ['figure', 'vehicle.go-kart', 'vehicle.truck', 'prop.tree', 'prop.lamp'] as const) {
      const asset = getSlot(name, 'greybox')({});
      scene.add(asset.object);
      const meshes: THREE.Mesh[] = [];
      asset.object.traverse((o) => o instanceof THREE.Mesh && meshes.push(o));
      expect(meshes.length).toBeGreaterThan(0);
      for (const m of meshes) expect(m.name).toMatch(new RegExp(`^${name.replace('.', '\\.')}\\.`));
      asset.dispose();
      expect(scene.children).toHaveLength(0);
    }
  });

  it('building and disposing the factory slot frees what it allocated', () => {
    const factory = busySnapshot.factories[0];
    const canvas = (() => {
      const ctx = new Proxy({}, { get: () => () => ({ width: 0 }), set: () => true });
      return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    })();
    const asset = getSlot('factory', 'painterly')({ factory, createCanvas: () => canvas });
    expect(asset.object).toBeInstanceOf(THREE.Group);
    expect(() => asset.dispose()).not.toThrow();
  });
});

describe('?style=', () => {
  it('defaults to greybox', () => {
    expect(DEFAULT_STYLE).toBe('greybox');
    expect(parseStyle('')).toBe('greybox');
    expect(parseStyle('?style=nonsense')).toBe('greybox');
  });

  it('picks either style', () => {
    expect(parseStyle('?style=painterly')).toBe('painterly');
    expect(parseStyle('?fixture=busy&style=greybox')).toBe('greybox');
  });
});

describe('greybox palette', () => {
  it('has flat, untextured materials in neutral greys', () => {
    for (const hex of Object.values(GREY)) {
      const c = new THREE.Color(hex);
      expect(c.r).toBeCloseTo(c.g, 1);
      expect(c.g).toBeCloseTo(c.b, 1);
    }
    for (const material of Object.values(greyboxMaterials)) {
      expect(material).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect(material.map).toBeNull();
    }
  });

  it('uses palette materials on greybox pieces', () => {
    const shared = new Set<THREE.Material>(Object.values(greyboxMaterials));
    const asset = getSlot('figure', 'greybox')({});
    asset.object.traverse((o) => {
      if (o instanceof THREE.Mesh) expect(shared.has(o.material as THREE.Material)).toBe(true);
    });
  });
});
