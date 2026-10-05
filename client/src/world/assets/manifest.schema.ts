/**
 * Zod schema for asset manifest validation.
 * Used to validate the manifest structure and types at build time.
 */

import { z } from 'zod';
import { GE } from '../palette';

/** Palette key validator: must be a key from the GE palette. */
const PaletteKeySchema = z.string().refine((key) => key in GE, 'Palette key must exist in the style guide palette');

/** Manifest entry schema: asset path and palette key. */
export const ManifestEntrySchema = z.object({
  asset: z.string().min(1, 'Asset path must not be empty'),
  paletteKey: PaletteKeySchema,
});

/** Complete manifest schema: a record of element IDs to manifest entries. */
export const ManifestSchema = z.record(z.string(), ManifestEntrySchema);

/** Type inferred from the schema. */
export type ManifestType = z.infer<typeof ManifestSchema>;

/**
 * Validate a manifest object against the schema.
 * Throws a ZodError if the manifest is invalid.
 */
export function validateManifestSchema(manifest: unknown): ManifestType {
  return ManifestSchema.parse(manifest);
}
