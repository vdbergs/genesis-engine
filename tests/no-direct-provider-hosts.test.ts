/**
 * Lint-style test (issue #182): known provider hostnames may only appear in the
 * client factory module, so no code can skip the Headroom proxy unnoticed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');
const FACTORY = 'client-factory.ts';

/** Built by concatenation so this file does not trip its own scan. */
const FORBIDDEN = ['api.' + 'anthropic.com', 'api.' + 'openai.com', 'opencode.' + 'ai', ':11' + '434'];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && entry.name !== FACTORY ? [path] : [];
  });
}

/** Offending lines in `text`, ignoring comment-only lines. */
export function findForbidden(text: string, hosts = FORBIDDEN): string[] {
  return text
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .filter((line) => hosts.some((host) => line.includes(host)));
}

describe('no direct provider hostnames', () => {
  it('finds none in src outside the factory module', () => {
    const offenders = sourceFiles(SRC).filter((file) => findForbidden(readFileSync(file, 'utf8')).length > 0);
    expect(offenders).toEqual([]);
  });

  it('would flag a direct provider host', () => {
    expect(findForbidden(`const url = 'https://${FORBIDDEN[0]}/v1';`)).toHaveLength(1);
    expect(findForbidden(`const url = 'http://localhost${FORBIDDEN[3]}';`)).toHaveLength(1);
  });
});
