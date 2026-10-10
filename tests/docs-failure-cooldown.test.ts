/**
 * Docs test for docs/failure-cooldown.md: the page covers each topic, the workflow page links it,
 * and the relative links in both pages resolve.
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

describe('docs/failure-cooldown.md', () => {
  it('exists and covers each topic', () => {
    expect(existsSync(resolve('docs/failure-cooldown.md'))).toBe(true);
    const headings = read('docs/failure-cooldown.md')
      .split('\n')
      .filter((line) => line.startsWith('## '));
    for (const pattern of [/start|trigger|when/i, /long|last|duration/i, /scheduler/i, /retry/i, /show/i]) {
      expect(headings.some((h) => pattern.test(h)), String(pattern)).toBe(true);
    }
    expect(read('docs/failure-cooldown.md')).toContain('30 minutes');
  });

  it('is linked from the workflow page', () => {
    const base = dirname(resolve('docs/local-first-workflow.md'));
    const targets = relativeLinks('docs/local-first-workflow.md').map((t) => resolve(base, t));
    expect(targets).toContain(resolve('docs/failure-cooldown.md'));
  });

  it.each(['docs/failure-cooldown.md', 'docs/local-first-workflow.md'])('%s: relative links resolve', (file) => {
    for (const target of relativeLinks(file)) {
      expect(existsSync(resolve(dirname(resolve(file)), target)), target).toBe(true);
    }
  });
});
