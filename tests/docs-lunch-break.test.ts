/**
 * Docs test for docs/lunch-break.md: it names every lunch config key with its default, the workflow
 * page links to it, and the relative links in both pages resolve.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LUNCH_DEFAULTS } from '../src/lunch/index.js';

const read = (file: string): string => readFileSync(resolve(file), 'utf8');

function lunchSchemaKeys(): string[] {
  const source = read('src/config/load.ts');
  const start = source.indexOf('const lunchSchema = z.object({');
  expect(start).toBeGreaterThan(-1);
  const body = source.slice(start, source.indexOf('}).strict()', start));
  return [...body.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]);
}

function relativeLinks(file: string): string[] {
  return [...read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
    .map((m) => m[1])
    .filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target));
}

describe('docs/lunch-break.md', () => {
  const page = read('docs/lunch-break.md');

  it('names every lunch config key with its default', () => {
    const keys = lunchSchemaKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const row = page.split('\n').find((line) => line.startsWith('|') && line.includes(`\`lunch.${key}\``));
      expect(row, `lunch.${key} is not in the config table`).toBeDefined();
      const value = LUNCH_DEFAULTS[key as keyof typeof LUNCH_DEFAULTS];
      expect(row, `default of lunch.${key}`).toContain(`| ${value} |`);
    }
  });

  it('is linked from the workflow page', () => {
    const targets = relativeLinks('docs/local-first-workflow.md').map((t) => resolve('docs', t));
    expect(targets).toContain(resolve('docs/lunch-break.md'));
  });

  it.each(['docs/lunch-break.md', 'docs/local-first-workflow.md'])('%s: relative links resolve', (file) => {
    for (const target of relativeLinks(file)) {
      expect(existsSync(resolve(dirname(file), target)), `${file} links to missing ${target}`).toBe(true);
    }
  });
});
