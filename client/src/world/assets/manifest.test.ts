import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import {
  MANIFEST,
  validateManifest,
  validateManifestElements,
  validateManifestPaletteKeys,
} from './manifest';
import { validateManifestSchema } from './manifest.schema';
import { loadAsset, loadAssetSync, resetLoader, setAssetFileLoader } from './loader';
import { GE } from '../palette';
import { ROOM_NAMES } from '../greybox/factory';

describe('asset manifest', () => {
  it('passes the schema check', () => {
    expect(() => validateManifest()).not.toThrow();
  });

  it('passes the Zod schema validation', () => {
    expect(() => validateManifestSchema(MANIFEST)).not.toThrow();
  });

  it('has valid palette keys for all entries', () => {
    expect(() => validateManifestPaletteKeys()).not.toThrow();

    const validKeys = Object.keys(GE);
    for (const entry of Object.values(MANIFEST)) {
      expect(validKeys).toContain(entry.paletteKey);
    }
  });

  it('has entries for every greybox element ID', () => {
    expect(() => validateManifestElements()).not.toThrow();

    const requiredElements = [
      'hq',
      'factory',
      ...ROOM_NAMES.map((room) => `factory.room.${room}`),
      'prop.tree',
      'prop.lamp',
    ];

    for (const element of requiredElements) {
      expect(MANIFEST).toHaveProperty(element);
    }
  });

  it('each entry has an asset path and palette key', () => {
    for (const entry of Object.values(MANIFEST)) {
      expect(entry).toHaveProperty('asset');
      expect(entry).toHaveProperty('paletteKey');
      expect(typeof entry.asset).toBe('string');
      expect(entry.asset.length).toBeGreaterThan(0);
      expect(typeof entry.paletteKey).toBe('string');
    }
  });

  it('asset paths are reasonable (not absolute URLs)', () => {
    for (const entry of Object.values(MANIFEST)) {
      expect(entry.asset).not.toMatch(/^https?:\/\//);
      expect(entry.asset).not.toMatch(/^\//);
      expect(entry.asset).toBeTruthy();
    }
  });
});

describe('asset loader', () => {
  beforeEach(() => {
    resetLoader();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetLoader();
  });

  it('returns the greybox mesh when no manifest entry exists', () => {
    const greyboxMesh = new THREE.Group();
    const result = loadAssetSync('unknown.element', greyboxMesh);

    expect(result.mesh).toBe(greyboxMesh);
    expect(typeof result.paletteColor).toBe('number');
  });

  it('returns the greybox mesh and correct palette color for manifest entries', () => {
    const greyboxMesh = new THREE.Group();
    const result = loadAssetSync('hq', greyboxMesh);

    expect(result.mesh).toBe(greyboxMesh);
    expect(result.paletteColor).toBe(GE.ink);
  });

  it('returns the correct palette color for each manifest entry', () => {
    const greyboxMesh = new THREE.Group();

    for (const [id, entry] of Object.entries(MANIFEST)) {
      const result = loadAssetSync(id, greyboxMesh);
      expect(result.paletteColor).toBe(GE[entry.paletteKey]);
    }
  });

  it('returns the painterly asset when its file exists', async () => {
    const painterly = new THREE.Group();
    setAssetFileLoader(async () => painterly);
    const result = await loadAsset('hq', new THREE.Group());
    expect(result.mesh).toBe(painterly);
  });

  it('returns the greybox mesh when its file is missing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setAssetFileLoader(async () => null);
    const greybox = new THREE.Group();
    const result = await loadAsset('hq', greybox);
    expect(result.mesh).toBe(greybox);
    warnSpy.mockRestore();
  });

  it('logs a missing asset warning exactly once across repeated loads', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setAssetFileLoader(async () => null);
    for (let i = 0; i < 5; i++) await loadAsset('prop.tree', new THREE.Group());
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it('works with all factory room entries', () => {
    const greyboxMesh = new THREE.Group();

    for (const roomName of ROOM_NAMES) {
      const id = `factory.room.${roomName}`;
      const result = loadAssetSync(id, greyboxMesh);

      expect(result.mesh).toBe(greyboxMesh);
      expect(result.paletteColor).toBe(GE[MANIFEST[id].paletteKey]);
    }
  });
});
