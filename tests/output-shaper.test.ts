/** Output shaper config and startup args (issue #186). */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { loadConfig } from '../src/config/load.js';
import { headroomStartArgs, makeStartHeadroomRestart, OUTPUT_SHAPER_ARG } from '../src/providers/headroom.js';

const DEFAULT_PATH = join(process.cwd(), 'genesis.config.yaml');

function loadWithout(): ReturnType<typeof loadConfig> {
  const cfg = parseYaml(readFileSync(DEFAULT_PATH, 'utf8')) as { compression: Record<string, unknown> };
  delete cfg.compression.output_shaper;
  const file = join(mkdtempSync(join(tmpdir(), 'genesis-shaper-')), 'genesis.config.yaml');
  writeFileSync(file, stringifyYaml(cfg));
  return loadConfig(file);
}

describe('output shaper', () => {
  it('defaults to true, in the shipped config and when the key is omitted', () => {
    expect(loadConfig(DEFAULT_PATH).compression.output_shaper).toBe(true);
    expect(loadWithout().compression.output_shaper).toBe(true);
  });

  it('is in the startup args when on and left out when off', () => {
    expect(headroomStartArgs({ output_shaper: true })).toContain(OUTPUT_SHAPER_ARG);
    expect(headroomStartArgs({ output_shaper: false })).not.toContain(OUTPUT_SHAPER_ARG);
  });

  it('reaches the start script through the restart command', async () => {
    const seen: string[][] = [];
    await makeStartHeadroomRestart(async (_c, args) => void seen.push([...args]), { output_shaper: true })();
    await makeStartHeadroomRestart(async (_c, args) => void seen.push([...args]), { output_shaper: false })();
    expect(seen[0]).toContain(OUTPUT_SHAPER_ARG);
    expect(seen[1]).not.toContain(OUTPUT_SHAPER_ARG);
  });
});
