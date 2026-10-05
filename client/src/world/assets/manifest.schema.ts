/**
 * The asset manifest's schema check, run by the unit tests (manifest.test.ts) so CI runs it on
 * every change. Kept apart from the manifest so zod stays out of the client bundle.
 */
import { z } from 'zod';
import { GE } from '../palette';

/** The manifest's shape: relative glTF paths and palette keys that exist in the style guide. */
export const ManifestSchema = z.record(
  z.string().min(1),
  z.strictObject({
    asset: z
      .string()
      .regex(/^[\w-]+(\/[\w-]+)*\.(gltf|glb)$/, 'a relative .gltf or .glb path under painterly/'),
    paletteKey: z.string().refine((key) => Object.hasOwn(GE, key), 'not a style-guide palette key'),
  }),
);
