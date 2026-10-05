import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addReference } from '../src/references/index.js';

describe('addReference', () => {
  it('saves the image and a brief stub', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ref-'));
    const img = join(dir, 'My Image.png');
    writeFileSync(img, 'x');
    const refs = join(dir, 'refs');
    await addReference(img, { note: 'moody', referencesDir: refs, stateDir: join(dir, 'state') });
    const files = readdirSync(refs);
    expect(files.some((f) => f.endsWith('.png'))).toBe(true);
    expect(files.some((f) => f.endsWith('.md'))).toBe(true);
  });
});
