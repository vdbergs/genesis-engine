/**
 * Docs test for docs/owner-waits.md: it has a section for each owner wait, the workflow page links
 * to it, and the relative links in both pages resolve.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string): string => readFileSync(resolve(file), 'utf8');

function relativeLinks(file: string): string[] {
  return [...read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
    .map((m) => m[1])
    .filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target));
}

describe('docs/owner-waits.md', () => {
  it('exists with a section for each wait', () => {
    expect(existsSync(resolve('docs/owner-waits.md'))).toBe(true);
    const headings = read('docs/owner-waits.md').split('\n').filter((line) => line.startsWith('## '));
    for (const pattern of [/review request/i, /sign-?off/i, /needs[- ]you/i]) {
      expect(headings.some((h) => pattern.test(h)), `no section matching ${pattern}`).toBe(true);
    }
  });

  it('is linked from the workflow page', () => {
    const targets = relativeLinks('docs/local-first-workflow.md').map((t) => resolve('docs', t));
    expect(targets).toContain(resolve('docs/owner-waits.md'));
  });

  it.each(['docs/owner-waits.md', 'docs/local-first-workflow.md'])('%s: relative links resolve', (file) => {
    for (const target of relativeLinks(file)) {
      expect(existsSync(resolve(dirname(file), target)), `${file} links to missing ${target}`).toBe(true);
    }
  });
});
