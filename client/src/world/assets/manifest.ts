/**
 * Asset manifest: maps greybox element IDs to painterly asset paths and style-guide palette keys.
 * When a painterly asset file exists, it replaces the greybox mesh. Missing files fall back to greybox.
 */

import { ROOM_NAMES } from '../greybox/factory';
import { GE } from '../palette';

/** Palette key type: keys from the style guide's GE palette. */
export type PaletteKey = keyof typeof GE;

/** An entry in the asset manifest. */
export interface ManifestEntry {
  /** Path to the painterly asset (relative to public/assets/). Example: 'hq/hq.gltf' */
  asset: string;
  /** Palette key to use for this element. */
  paletteKey: PaletteKey;
}

/** Asset manifest: maps greybox element IDs to painterly assets and palette keys. */
export const MANIFEST: Record<string, ManifestEntry> = {
  // HQ building
  hq: {
    asset: 'hq/hq.gltf',
    paletteKey: 'ink',
  },

  // Factory building
  factory: {
    asset: 'factory/factory.gltf',
    paletteKey: 'slate',
  },

  // Factory rooms (individual room assets can override the main factory)
  'factory.room.assembly': {
    asset: 'factory/rooms/assembly.gltf',
    paletteKey: 'paper',
  },
  'factory.room.print': {
    asset: 'factory/rooms/print.gltf',
    paletteKey: 'terracotta',
  },
  'factory.room.office': {
    asset: 'factory/rooms/office.gltf',
    paletteKey: 'ochre',
  },
  'factory.room.qa': {
    asset: 'factory/rooms/qa.gltf',
    paletteKey: 'brass',
  },
  'factory.room.dock': {
    asset: 'factory/rooms/dock.gltf',
    paletteKey: 'teal',
  },

  // Props
  'prop.tree': {
    asset: 'props/tree.gltf',
    paletteKey: 'moss',
  },
  'prop.lamp': {
    asset: 'props/lamp.gltf',
    paletteKey: 'slate',
  },

  // Roads (optional)
  'road.strip': {
    asset: 'roads/strip.gltf',
    paletteKey: 'slate',
  },
};

/**
 * Validate that every palette key in the manifest exists in the style guide.
 * Throws an error if any palette key is not found.
 */
export function validateManifestPaletteKeys(): void {
  const validKeys = Object.keys(GE);
  for (const [id, entry] of Object.entries(MANIFEST)) {
    if (!validKeys.includes(entry.paletteKey)) {
      throw new Error(`Invalid palette key "${entry.paletteKey}" in manifest entry for "${id}"`);
    }
  }
}

/**
 * Validate that every greybox element ID in the scene has a manifest entry.
 * This checks against known greybox element groups.
 * Throws an error if any required element is missing.
 */
export function validateManifestElements(): void {
  const requiredElements: string[] = [
    'hq',
    'factory',
    ...ROOM_NAMES.map((room) => `factory.room.${room}`),
    'prop.tree',
    'prop.lamp',
  ];

  for (const element of requiredElements) {
    if (!(element in MANIFEST)) {
      throw new Error(`Missing manifest entry for greybox element: "${element}"`);
    }
  }
}

/**
 * Validate the entire manifest: check palette keys and required elements.
 */
export function validateManifest(): void {
  validateManifestPaletteKeys();
  validateManifestElements();
}
