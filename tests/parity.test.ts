/** Issue #227: the parity manifest and the report that gates retiring the seed factory. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/parity/cli.js';
import { loadManifest, parseManifest } from '../src/parity/index.js';

const root = resolve(import.meta.dirname, '..');
const fixture = (name: string) => resolve(root, 'tests/fixtures/parity', name);

afterEach(() => vi.restoreAllMocks());

function run(argv: string[]): { code: number; out: string } {
  let out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk);
    return true;
  });
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    out += args.join(' ') + '\n';
  });
  return { code: main(argv), out };
}

describe('parseManifest', () => {
  it('rejects an entry with no duty', () => {
    expect(() => parseManifest('- replacement: src/run/loop.ts\n  status: covered\n')).toThrow(
      /entry 1 needs a duty/,
    );
  });

  it('rejects an entry with no replacement', () => {
    expect(() => parseManifest('- duty: Lights\n  status: covered\n')).toThrow(
      /entry 1 \(Lights\) needs a replacement/,
    );
  });

  it('rejects an entry with no status', () => {
    expect(() => parseManifest('- duty: Lights\n  replacement: src/run/loop.ts\n')).toThrow(
      /needs a status/,
    );
  });

  it('rejects an unknown status', () => {
    expect(() => parseManifest('- duty: Lights\n  replacement: none\n  status: done\n')).toThrow(
      /unknown status/,
    );
  });
});

describe('parity report', () => {
  it('exits non-zero and names the duty that has no replacement', () => {
    const { code, out } = run(['--manifest', fixture('one-gap.yaml')]);
    expect(code).not.toBe(0);
    expect(out).toContain('Water the plants');
  });

  it('exits zero and says ready to retire when every duty is covered', () => {
    const { code, out } = run(['--manifest', fixture('all-covered.yaml')]);
    expect(code).toBe(0);
    expect(out).toContain('ready to retire');
  });

  it('exits non-zero on a rejected manifest', () => {
    expect(run(['--manifest', fixture('missing.yaml')]).code).not.toBe(0);
  });
});

describe('docs/parity-manifest.yaml', () => {
  const entries = loadManifest(resolve(root, 'docs/parity-manifest.yaml'));

  it('names a component that exists for every replacement', () => {
    for (const entry of entries.filter((e) => e.replacement !== 'none')) {
      expect(
        existsSync(resolve(root, entry.replacement)),
        `${entry.duty}: ${entry.replacement}`,
      ).toBe(true);
    }
  });

  it('lists the launcher, usage guard and gateway duties', () => {
    const duties = entries.map((e) => e.duty.toLowerCase()).join('\n');
    for (const needle of [
      'restart',
      'headroom',
      'weekly',
      '5-hour',
      'heartbeat',
      'stop busy',
      'assign',
      'office ui',
      'gateway',
    ]) {
      expect(duties).toContain(needle);
    }
  });
});
