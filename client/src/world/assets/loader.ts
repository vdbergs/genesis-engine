/**
 * Asset loader: loads painterly assets with greybox fallback and single-warning logging.
 * Logs exactly one warning per missing asset, not one per frame or load attempt.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MANIFEST } from './manifest';
import { GE } from '../palette';

/** Tracks which assets have already logged warnings to avoid duplicate messages. */
const warnedAssets = new Set<string>();

/** Load or get a cached asset loader for a manifest entry. */
const assetLoaders = new Map<string, Promise<THREE.Object3D | null>>();

/**
 * Load a painterly asset file or return null if it doesn't exist.
 * The asset path is relative to ./painterly/ beside this file.
 */
export type AssetFileLoader = (assetPath: string) => Promise<THREE.Object3D | null>;

/** URLs of the painterly files present at build time, so a missing one costs no request (and no 404). */
const painterlyUrls = import.meta.glob<string>('./painterly/**/*.{gltf,glb}', {
  query: '?url',
  import: 'default',
  eager: true,
});

const defaultFileLoader: AssetFileLoader = async (assetPath) => {
  const url = painterlyUrls[`./painterly/${assetPath}`];
  if (!url) return null;
  try {
    const gltf = await new GLTFLoader().loadAsync(url);
    return gltf.scene;
  } catch {
    return null;
  }
};

let fileLoader: AssetFileLoader = defaultFileLoader;

/** Swap the file loader (for tests); call with no argument to restore the default. */
export function setAssetFileLoader(loader?: AssetFileLoader): void {
  fileLoader = loader ?? defaultFileLoader;
}

/**
 * Get or load the painterly asset for an element ID.
 * Returns the loaded asset, or null if the file doesn't exist (will fall back to greybox).
 */
async function getPainterlyAsset(elementId: string): Promise<THREE.Object3D | null> {
  if (assetLoaders.has(elementId)) {
    return assetLoaders.get(elementId)!;
  }

  const entry = MANIFEST[elementId];
  if (!entry) {
    return null;
  }

  const promise = (async () => {
    const asset = await fileLoader(entry.asset);
    if (asset === null && !warnedAssets.has(elementId)) {
      warnedAssets.add(elementId);
      console.warn(`Missing painterly asset for "${elementId}" (${entry.asset}), falling back to greybox`);
    }
    return asset;
  })();

  assetLoaders.set(elementId, promise);
  return promise;
}

/**
 * Asset loader result: the mesh to use and the palette color to apply.
 */
export interface AssetLoaderResult {
  /** The mesh to render: painterly if available, greybox otherwise. */
  mesh: THREE.Object3D;
  /** The palette color for this element (used for recolouring). */
  paletteColor: number;
}

/**
 * Load an asset: returns the painterly version if available, falls back to greybox.
 * Logs exactly one warning per missing asset.
 * Each call returns a fresh clone of the painterly asset, so one element can appear many times.
 */
export async function loadAsset(
  elementId: string,
  greyboxMesh: THREE.Object3D,
): Promise<AssetLoaderResult> {
  const entry = MANIFEST[elementId];
  if (!entry) {
    return {
      mesh: greyboxMesh,
      paletteColor: GE.slate,
    };
  }

  const painterlyAsset = await getPainterlyAsset(elementId);

  return {
    mesh: painterlyAsset ? painterlyAsset.clone(true) : greyboxMesh,
    paletteColor: GE[entry.paletteKey] ?? GE.slate,
  };
}

/**
 * Synchronous version of asset loading for initial render.
 * Returns the greybox mesh and palette color immediately.
 * Queues asynchronous loading of painterly assets in the background.
 */
export function loadAssetSync(elementId: string, greyboxMesh: THREE.Object3D): AssetLoaderResult {
  const entry = MANIFEST[elementId];
  if (!entry) {
    return {
      mesh: greyboxMesh,
      paletteColor: GE.slate,
    };
  }

  // Queue async load in the background
  getPainterlyAsset(elementId).catch(() => {
    // Ignore errors; we already logged warnings
  });

  return {
    mesh: greyboxMesh,
    paletteColor: GE[entry.paletteKey] ?? GE.slate,
  };
}

/**
 * Reset the loader state (for testing).
 */
export function resetLoader(): void {
  warnedAssets.clear();
  assetLoaders.clear();
  fileLoader = defaultFileLoader;
}
