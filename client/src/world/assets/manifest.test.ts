import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { busySnapshot } from '@world/fixtures';
import { getSlot, SLOT_NAMES } from '.';
import { loadAsset, resetLoader } from './loader';
import { MANIFEST } from './manifest';
import { ManifestSchema } from './manifest.schema';
import { buildTownLayout } from '@world/town-layout';
import { buildTownDecor } from '../greybox/town-decor';
import { GE } from '../palette';

function fakeCanvas(): HTMLCanvasElement {
  const ctx = new Proxy({}, { get: () => () => ({ width: 0 }), set: () => true });
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

/** The element IDs the greybox scene builds: every slot's root, the factory rooms and the road. */
function greyboxSceneIds(): Set<string> {
  const ids = new Set<string>();
  for (const slot of SLOT_NAMES) {
    const asset = getSlot(
      slot,
      'greybox',
    )({
      factory: busySnapshot.factories[0],
      createCanvas: fakeCanvas,
    });
    // The slot's piece is its root, or for the factory the greybox shell inside the shared mesh.
    ids.add(asset.object.getObjectByName(slot)?.name ?? asset.object.name);
    asset.object.traverse((o) => {
      if (o.name.startsWith('factory.room.')) ids.add(o.name);
    });
    asset.dispose();
  }
  // The streets' surface: every street and driveway strip of the town decor.
  const decor = buildTownDecor(buildTownLayout(['a/f1']), new Set(['a/f1']));
  decor.group.traverse((o) => {
    if (o.name === 'road.strip') ids.add(o.name);
  });
  decor.dispose();
  return ids;
}

/** Wait for the loads started by a slot build to settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('asset manifest', () => {
  it('passes the schema check', () => {
    expect(ManifestSchema.safeParse(MANIFEST).error).toBeUndefined();
  });

  it('schema check rejects unknown palette keys and paths outside painterly/', () => {
    const bad = (entry: object) => ManifestSchema.safeParse({ 'prop.tree': entry }).success;
    expect(bad({ asset: 'props/tree.glb', paletteKey: 'moss' })).toBe(true);
    expect(bad({ asset: 'props/tree.glb', paletteKey: 'chartreuse' })).toBe(false);
    expect(bad({ asset: 'props/tree.glb', paletteKey: 'toString' })).toBe(false);
    expect(bad({ asset: '/props/tree.glb', paletteKey: 'moss' })).toBe(false);
    expect(bad({ asset: '../tree.glb', paletteKey: 'moss' })).toBe(false);
    expect(bad({ asset: 'props/tree.png', paletteKey: 'moss' })).toBe(false);
  });

  it('has an entry for every greybox element ID in the scene, and nothing else', () => {
    const ids = greyboxSceneIds();
    expect(ids).toContain('factory.room.assembly');
    expect(ids).toContain('road.strip');
    expect(Object.keys(MANIFEST).sort()).toEqual([...ids].sort());
  });

  it("uses only palette keys from the style guide's palette", () => {
    const guide = readFileSync(
      new URL('../../../../docs/visual/style-guide.md', import.meta.url),
      'utf8',
    );
    for (const [id, { paletteKey }] of Object.entries(MANIFEST)) {
      expect(Object.hasOwn(GE, paletteKey), id).toBe(true);
      const token = `--ge-${paletteKey.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
      expect(guide, id).toContain(`\`${token}\``);
    }
  });
});

describe('asset loader', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    resetLoader();
    warn.mockRestore();
  });

  it('returns the painterly asset when its file exists', async () => {
    const painterly = new THREE.Group();
    painterly.add(new THREE.Mesh());
    const files: string[] = [];
    resetLoader(async (path) => {
      files.push(path);
      return painterly;
    });
    const greybox = new THREE.Group();
    const first = await loadAsset('prop.tree', greybox);
    const second = await loadAsset('prop.tree', greybox);
    expect(files).toEqual(['props/tree.glb']);
    expect(first.mesh).not.toBe(greybox);
    expect(first.mesh.children).toHaveLength(1);
    // A fresh copy per load, so every tree in the town gets its own.
    expect(first.mesh).not.toBe(second.mesh);
    expect(first.paletteColor).toBe(GE.moss);
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns the greybox mesh when its file is missing', async () => {
    resetLoader(async () => null);
    const greybox = new THREE.Group();
    expect((await loadAsset('prop.lamp', greybox)).mesh).toBe(greybox);
  });

  it('returns the greybox mesh when its file fails to load', async () => {
    resetLoader(() => Promise.reject(new Error('bad glTF')));
    const greybox = new THREE.Group();
    expect((await loadAsset('prop.lamp', greybox)).mesh).toBe(greybox);
  });

  it('logs exactly one warning for a missing asset across repeated loads', async () => {
    resetLoader(async () => null);
    for (let i = 0; i < 5; i++) await loadAsset('prop.tree', new THREE.Group());
    await Promise.all([1, 2, 3].map(() => loadAsset('prop.tree', new THREE.Group())));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('prop.tree');
  });

  it('finds no painterly files in the build yet, so slots keep their greybox', async () => {
    resetLoader();
    const greybox = new THREE.Group();
    expect((await loadAsset('hq', greybox)).mesh).toBe(greybox);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('painterly slots load from the manifest', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    resetLoader();
    warn.mockRestore();
  });

  it('swap the greybox pieces for the painterly asset once it loads', async () => {
    const painterly = new THREE.Mesh();
    painterly.name = 'painterly-tree';
    resetLoader(async () => painterly);
    const asset = getSlot('prop.tree', 'painterly')({});
    expect(asset.object.children.map((c) => c.name)).toEqual([
      'prop.tree.trunk',
      'prop.tree.crown',
    ]);
    await settle();
    expect(asset.object.name).toBe('prop.tree');
    expect(asset.object.children.map((c) => c.name)).toEqual(['painterly-tree']);
  });

  it('keep the greybox pieces when the file is missing', async () => {
    resetLoader(async () => null);
    const asset = getSlot('prop.lamp', 'painterly')({});
    await settle();
    expect(asset.object.children.map((c) => c.name)).toEqual(['prop.lamp.post', 'prop.lamp.head']);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('do not swap into a slot disposed before its asset arrived', async () => {
    resetLoader(async () => new THREE.Mesh());
    const asset = getSlot('prop.tree', 'painterly')({});
    asset.dispose();
    await settle();
    expect(asset.object.children.map((c) => c.name)).toEqual([
      'prop.tree.trunk',
      'prop.tree.crown',
    ]);
  });

  it('leave the greybox style alone', async () => {
    const load = vi.fn(async () => new THREE.Mesh());
    resetLoader(load);
    getSlot('prop.tree', 'greybox')({});
    await settle();
    expect(load).not.toHaveBeenCalled();
  });
});
