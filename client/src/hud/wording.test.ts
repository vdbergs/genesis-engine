import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatEventText } from './format';
import type { WorldEvent } from '@world/types';

// The owner says "lunch break", never "drain". Internal names stay: event kinds, route, files.
const INTERNAL =
  /drain_started|drain_finished|\/api\/drain|drain\.json|\.\/run\/drain\.js|[\w.-]*drain[\w.-]*(?=['"`])|'drained'|'drain'/gi;

const root = new URL('../../../', import.meta.url);

const sources = (dir: string): string[] =>
  readdirSync(new URL(dir, root)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(new URL(path, root)).isDirectory()) return sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });

const literals = (file: string): string[] => {
  const source = readFileSync(new URL(file, root), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1');
  return source.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\\n]|\\.)*`/g) ?? [];
};

describe('owner-facing wording', () => {
  const started = { kind: 'drain_started', factory: 'f', tickets: 2, timestamp: 1 } as WorldEvent;
  const finished = { kind: 'drain_finished', factory: 'f', timestamp: 2 } as WorldEvent;

  it('calls feed entries lunch break', () => {
    expect(formatEventText(started)).toBe('Lunch break: running tickets finish, nothing new starts');
    expect(formatEventText(finished)).toBe('Back from lunch: restarting on the new build');
  });

  it('says a ticket was stopped at the drain limit and its work is saved', () => {
    const stopped = { kind: 'drain_stopped', factory: 'f', ticket: 7, minutes: 45, timestamp: 3 } as WorldEvent;
    expect(formatEventText(stopped)).toBe('Lunch break: stopped #7 after 45 minutes, its work is saved');
  });

  it('has no drain in the text literals of src/ or client/src/', () => {
    const offenders = [...sources('src'), ...sources('client/src')].flatMap((file) =>
      literals(file)
        .filter((text) => /drain/i.test(text.replace(/\$\{[^}]*\}/g, '').replace(INTERNAL, '')))
        .map((text) => `${file}: ${text}`),
    );
    expect(offenders).toEqual([]);
  });

  it('keeps genesis drain as an alias of genesis lunch', () => {
    const cli = readFileSync(new URL('src/cli.ts', root), 'utf8');
    expect(cli).toContain("args[0] === 'lunch' || args[0] === 'drain'");
  });
});
