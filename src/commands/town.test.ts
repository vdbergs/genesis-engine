import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { TownCommand, viteNodeScript } from './town.js';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

function setup(exitCode = 0) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: { command: string; args: string[]; cwd: string }[] = [];
  const town = new TownCommand({
    repoRoot,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    run: async (command, args, cwd) => {
      calls.push({ command, args, cwd });
      return exitCode;
    },
  });
  return { town, out, err, calls };
}

describe('genesis town tour', () => {
  it('runs the headless entry through vite-node and passes the exit code through', async () => {
    const { town, calls } = setup(3);
    expect(await town.execute(['tour', '--headless'])).toBe(3);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe(process.execPath);
    expect(calls[0]?.args).toEqual([viteNodeScript(), '--config', 'client/vite.config.ts', 'client/src/tour/headless.ts']);
    expect(existsSync(viteNodeScript())).toBe(true);
    expect(existsSync(path.join(repoRoot, 'client', 'src/tour/headless.ts'))).toBe(true);
  });

  it('starts the client and prints the tour address without --headless', async () => {
    const { town, out, calls } = setup();
    expect(await town.execute(['tour'])).toBe(0);
    expect(calls[0]?.args).toEqual(['run', 'dev', '-w', 'client']);
    expect(out.join('')).toContain('?fixture=tour');
  });

  it('rejects an unknown subcommand or option', async () => {
    const { town, err, calls } = setup();
    expect(await town.execute(['stroll'])).toBe(1);
    expect(await town.execute(['tour', '--fast'])).toBe(1);
    expect(err.join('')).toContain('Usage');
    expect(calls).toEqual([]);
  });

  it('runs the real headless entry: every mechanic reported, exit code 0', () => {
    const result = spawnSync(process.execPath, [viteNodeScript(), '--config', 'client/vite.config.ts', 'client/src/tour/headless.ts'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    for (const m of ['work', 'review', 'rescue', 'cleaning', 'needs-you', 'limits', 'shipped', 'flight'])
      expect(result.stdout).toContain(`ok      ${m}`);
    expect(result.stdout).toContain('tour ok');
  }, 60_000);
});

describe('genesis town watch', () => {
  it('defaults to the live source and starts the client', async () => {
    const { town, out, calls } = setup();
    expect(await town.execute(['watch'])).toBe(0);
    expect(calls[0]?.args).toEqual(['run', 'dev', '-w', 'client']);
    expect(out.join('')).toContain('?source=live');
  });

  it('accepts --source replay and --source=live', async () => {
    const a = setup();
    expect(await a.town.execute(['watch', '--source', 'replay'])).toBe(0);
    expect(a.out.join('')).toContain('?source=replay');
    const b = setup();
    expect(await b.town.execute(['watch', '--source=live'])).toBe(0);
    expect(b.out.join('')).toContain('?source=live');
  });

  it('rejects a bad source or option', async () => {
    const { town, err, calls } = setup();
    expect(await town.execute(['watch', '--source', 'tape'])).toBe(1);
    expect(await town.execute(['watch', '--source'])).toBe(1);
    expect(await town.execute(['watch', '--fast'])).toBe(1);
    expect(err.join('')).toContain('Usage');
    expect(calls).toEqual([]);
  });
});
