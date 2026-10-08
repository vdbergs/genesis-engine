/**
 * Asset manifest: the painterly asset and style-guide palette key for each greybox element.
 * The slots (./index.ts) load these through ./loader.ts and keep their greybox shapes while a
 * file is missing, so painterly art can replace the greybox one piece at a time.
 */
import type { RoomName } from '../greybox/factory';
import type { GE } from '../palette';
import type { SlotName } from './index';

export type PaletteKey = keyof typeof GE;

/** A greybox element: every slot, plus the pieces built inside others (factory rooms, road). */
export type ElementId = SlotName | `factory.room.${RoomName}` | 'road.strip';

export interface ManifestEntry {
  /** The asset file, relative to ./painterly/ beside this file, e.g. 'props/tree.glb'. */
  asset: string;
  /** Its colour in the style guide's palette (docs/visual/style-guide.md section 2). */
  paletteKey: PaletteKey;
}

export const MANIFEST: Record<ElementId, ManifestEntry> = {
  hq: { asset: 'hq/hq.glb', paletteKey: 'terracotta' },
  factory: { asset: 'factory/factory.glb', paletteKey: 'slate' },
  'factory.room.assembly': { asset: 'factory/rooms/assembly.glb', paletteKey: 'ochre' },
  'factory.room.print': { asset: 'factory/rooms/print.glb', paletteKey: 'paper' },
  'factory.room.office': { asset: 'factory/rooms/office.glb', paletteKey: 'paperShadow' },
  'factory.room.qa': { asset: 'factory/rooms/qa.glb', paletteKey: 'brass' },
  'factory.room.dock': { asset: 'factory/rooms/dock.glb', paletteKey: 'teal' },
  figure: { asset: 'figures/figure.glb', paletteKey: 'ochre' },
  'vehicle.go-kart': { asset: 'vehicles/go-kart.glb', paletteKey: 'terracotta' },
  'vehicle.truck': { asset: 'vehicles/truck.glb', paletteKey: 'teal' },
  'vehicle.plane': { asset: 'vehicles/plane.glb', paletteKey: 'paper' },
  warehouse: { asset: 'props/warehouse.glb', paletteKey: 'ochre' },
  'prop.tree': { asset: 'props/tree.glb', paletteKey: 'moss' },
  'prop.lamp': { asset: 'props/lamp.glb', paletteKey: 'slate' },
  'road.strip': { asset: 'roads/strip.glb', paletteKey: 'slate' },
};
