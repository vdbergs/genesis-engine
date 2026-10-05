/**
 * Asset loader: an element's painterly asset from the manifest when its file exists, its greybox
 * mesh when it does not. Each file is loaded once; a missing one logs one warning, ever.
 */
import type * as THREE from 'three';
import { GE } from '../palette';
import { MANIFEST, type ElementId } from './manifest';

/** Loads the file at `assetPath` (relative to ./painterly/), or null when there is none. */
export type AssetFileLoader = (assetPath: string) => Promise<THREE.Object3D | null>;

/** The painterly files in the build, so a missing one costs no request (and no 404). */
const bundled = import.meta.glob<string>('./painterly/**/*.{gltf,glb}', {
  query: '?url',
  import: 'default',
  eager: true,
});

const loadBundledFile: AssetFileLoader = async (assetPath) => {
  const url = bundled[`./painterly/${assetPath}`];
  if (!url) return null;
  // Only fetched once there is painterly art, so the greybox build does not carry it.
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  return (await new GLTFLoader().loadAsync(url)).scene;
};

let fileLoader = loadBundledFile;
const loads = new Map<ElementId, Promise<THREE.Object3D | null>>();

function painterlyAsset(id: ElementId): Promise<THREE.Object3D | null> {
  let load = loads.get(id);
  if (!load) {
    const { asset } = MANIFEST[id];
    load = fileLoader(asset)
      .catch(() => null)
      .then((object) => {
        if (!object) console.warn(`No painterly asset for ${id} (${asset}); using its greybox`);
        return object;
      });
    loads.set(id, load);
  }
  return load;
}

export interface LoadedAsset {
  /** The painterly asset (a fresh copy per call, so one element can appear many times), or the greybox. */
  mesh: THREE.Object3D;
  /** The element's style-guide colour. */
  paletteColor: number;
}

/** The painterly asset for `id` when its file exists, else `greybox`. */
export async function loadAsset(id: ElementId, greybox: THREE.Object3D): Promise<LoadedAsset> {
  const painterly = await painterlyAsset(id);
  return {
    mesh: painterly ? painterly.clone(true) : greybox,
    paletteColor: GE[MANIFEST[id].paletteKey],
  };
}

/** For tests: load files with `loader` (the bundled files when absent) and forget earlier loads. */
export function resetLoader(loader: AssetFileLoader = loadBundledFile): void {
  fileLoader = loader;
  loads.clear();
}
