import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { busySnapshot } from '@world/fixtures';
import { DEFAULT_STYLE, getSlot, parseStyle, SLOT_NAMES, type AssetStyle } from '.';
import { GREY, greyboxMaterials } from '../greybox/palette';

const STYLES: AssetStyle[] = ['greybox', 'painterly'];
const GREYBOX_SLOTS = [
  'figure',
  'vehicle.go-kart',
  'vehicle.truck',
  'vehicle.plane',
  'warehouse',
  'prop.tree',
  'prop.lamp',
] as const;

type Resource = THREE.BufferGeometry | THREE.Material | THREE.Texture;

/** Every geometry, material and material texture under `root`. */
function resources(root: THREE.Object3D): Set<Resource> {
  const found = new Set<Resource>();
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    found.add(o.geometry);
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      found.add(m);
      if ('map' in m && m.map) found.add(m.map as THREE.Texture);
    }
  });
  return found;
}

/** The resources that have dispatched `dispose` so far. */
function trackDisposed(all: Iterable<Resource>): Set<Resource> {
  const disposed = new Set<Resource>();
  for (const r of all) r.addEventListener('dispose', () => disposed.add(r));
  return disposed;
}

function fakeCanvas(): HTMLCanvasElement {
  const ctx = new Proxy({}, { get: () => () => ({ width: 0 }), set: () => true });
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

const slotOptions = { factory: busySnapshot.factories[0], createCanvas: fakeCanvas };

type Kind = 'geometry' | 'material' | 'texture';
// three.js numbers every geometry, material and texture from a per-kind counter.
const idOf = (r: Resource | THREE.Material): number => (r as unknown as { id: number }).id;
const kind = (r: Resource): Kind =>
  r instanceof THREE.BufferGeometry
    ? 'geometry'
    : r instanceof THREE.Material
      ? 'material'
      : 'texture';

/** The next id three.js hands out per resource kind: a running count of everything allocated. */
function allocations(): Record<Kind, number> {
  return {
    geometry: new THREE.BufferGeometry().id + 1,
    material: idOf(new THREE.MeshBasicMaterial()) + 1,
    texture: new THREE.Texture().id + 1,
  };
}

/** How many of each kind were allocated since `start`, not counting the probes. */
function allocated(start: Record<Kind, number>): Record<Kind, number> {
  const now = allocations();
  return {
    geometry: now.geometry - start.geometry - 1,
    material: now.material - start.material - 1,
    texture: now.texture - start.texture - 1,
  };
}

describe('asset slots', () => {
  it('has a builder for every slot in both styles', () => {
    for (const style of STYLES) {
      for (const name of SLOT_NAMES) expect(getSlot(name, style)).toBeTypeOf('function');
    }
  });

  it('falls back to the painterly builder when a slot has no greybox one', () => {
    for (const slot of ['hq', 'factory'] as const)
      expect(getSlot(slot, 'greybox')).not.toBe(getSlot(slot, 'painterly'));
  });

  it('builds named pieces', () => {
    for (const name of GREYBOX_SLOTS) {
      const asset = getSlot(name, 'greybox')({});
      const meshes: THREE.Mesh[] = [];
      asset.object.traverse((o) => {
        if (o instanceof THREE.Mesh) meshes.push(o);
      });
      expect(meshes.length).toBeGreaterThan(0);
      // Wheels are shared by every vehicle: `vehicle.wheel-*`.
      for (const m of meshes) {
        expect(m.name.startsWith(`${name}.`) || m.name.startsWith('vehicle.wheel-')).toBe(true);
      }
      asset.dispose();
    }
  });

  it('greybox slots allocate nothing: the same shared resources every build, none disposed', () => {
    for (const name of GREYBOX_SLOTS) {
      const first = resources(getSlot(name, 'greybox')({}).object);
      const scene = new THREE.Scene();
      const asset = getSlot(name, 'greybox')({});
      scene.add(asset.object);
      const second = resources(asset.object);
      expect(second.size).toBe(first.size);
      for (const r of second) expect(first.has(r)).toBe(true);
      const disposed = trackDisposed(second);
      asset.dispose();
      expect(disposed.size).toBe(0);
      expect(scene.children).toHaveLength(0);
    }
  });

  it('hq and factory slots dispose every geometry, material and texture they allocated', () => {
    const builds = {
      hq: () => getSlot('hq', 'painterly')({}),
      factory: () =>
        getSlot(
          'factory',
          'painterly',
        )({ factory: busySnapshot.factories[0], createCanvas: fakeCanvas }),
    };
    for (const [name, build] of Object.entries(builds)) {
      // A second build shows what is shared module-wide; what only this build holds is its own.
      const reference = build();
      const asset = build();
      const shared = resources(reference.object);
      const owned = [...resources(asset.object)].filter((r) => !shared.has(r));
      expect(owned.length, name).toBeGreaterThan(0);
      const disposed = trackDisposed(owned);
      asset.dispose();
      expect(
        owned.filter((r) => !disposed.has(r)).map((r) => r.type),
        name,
      ).toEqual([]);
      reference.dispose();
    }
  });

  it('slot update accepts a state and a time', () => {
    const hq = getSlot('hq', 'painterly')({});
    const factory = getSlot(
      'factory',
      'painterly',
    )({
      factory: busySnapshot.factories[0],
      createCanvas: fakeCanvas,
    });
    for (const asset of [hq, factory]) {
      expect(asset.update).toBeTypeOf('function');
      expect(() => asset.update?.(busySnapshot, 1000)).not.toThrow();
      asset.dispose();
    }
  });

  it('building and disposing a slot leaves geometry, material and texture counts where they started', () => {
    for (const style of STYLES) {
      for (const name of SLOT_NAMES) {
        const label = `${style} ${name}`;
        const start = allocations();
        const asset = getSlot(name, style)(slotOptions);
        const made = [...resources(asset.object)].filter((r) => idOf(r) >= start[kind(r)]);
        const disposed = trackDisposed(made);
        asset.dispose();
        const live = made.filter((r) => !disposed.has(r)).length;
        expect(live, label).toBe(0);
        // Greybox shapes are all shared: building one allocates nothing at all.
        const isGreybox = GREYBOX_SLOTS.includes(name as (typeof GREYBOX_SLOTS)[number]);
        if (isGreybox) {
          expect(allocated(start), label).toEqual({ geometry: 0, material: 0, texture: 0 });
        } else {
          expect(made.length, label).toBeGreaterThan(0);
        }
      }
    }
  });

  it('painterly shows the greybox shapes for slots without painterly art yet', () => {
    for (const name of GREYBOX_SLOTS) {
      const names = (style: AssetStyle): string[] => {
        const found: string[] = [];
        getSlot(name, style)({}).object.traverse((o) => found.push(o.name));
        return found;
      };
      expect(names('painterly'), name).toEqual(names('greybox'));
    }
  });
});

describe('?style=', () => {
  it('is painterly, with no switch', () => {
    expect(DEFAULT_STYLE).toBe('painterly');
    expect(parseStyle('')).toBe('painterly');
    expect(parseStyle('?style=nonsense')).toBe('painterly');
    expect(parseStyle('?style=painterly')).toBe('painterly');
    expect(parseStyle('?fixture=busy&style=greybox')).toBe('painterly');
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

describe('painterly factory lunch break', () => {
  it('shows the lunch break on the status pill when the mesh is told the break is on', () => {
    const asset = getSlot('factory', 'painterly')({
      factory: { ...busySnapshot.factories[0]!, isOpen: true, nameplate: 'normal' },
      createCanvas: fakeCanvas,
      style: 'painterly',
    }) as unknown as { mesh: { group: THREE.Group; setLunch(on: boolean): void } };
    const pill = asset.mesh.group.getObjectByName('factory.pill') as THREE.Sprite;
    const before = pill.material.color.getHex();
    asset.mesh.setLunch(true);
    expect(pill.material.color.getHex()).not.toBe(before);
    asset.mesh.setLunch(false);
    expect(pill.material.color.getHex()).toBe(before);
  });
});
