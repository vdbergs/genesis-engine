import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { qaPort, startQaApp, stopLeftoverQaApps } from './qaApp.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-qaapp-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('startQaApp', () => {
  const fakeSpawn = () => ({ pid: 4242, unref: vi.fn(), on: vi.fn() }) as never;

  it('records the app, and stop() kills its tree once and removes the record', async () => {
    const stateDir = tempDir();
    const kill = vi.fn();
    const app = await startQaApp({ worktree: stateDir, stateDir, ticket: 457, spawn: fakeSpawn, probe: async () => true, kill });

    expect(app?.url).toBe(`http://localhost:${qaPort(457)}`);
    const record = path.join(stateDir, 'qa', 'app-457.json');
    expect(existsSync(record)).toBe(true);
    app!.stop();
    app!.stop();
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(4242);
    expect(existsSync(record)).toBe(false);
  });

  it('stops a half-started app that never answers', async () => {
    const stateDir = tempDir();
    const kill = vi.fn();
    const app = await startQaApp({ worktree: stateDir, stateDir, ticket: 1, spawn: fakeSpawn, probe: async () => false, kill, timeoutMs: 50 });

    expect(app).toBeUndefined();
    expect(kill).toHaveBeenCalledWith(4242);
    expect(existsSync(path.join(stateDir, 'qa', 'app-1.json'))).toBe(false);
  });
});

describe('stopLeftoverQaApps', () => {
  it('stops a recorded dev server that still answers, drops its record, and ignores a corrupt one', async () => {
    const stateDir = tempDir();
    const qaDir = path.join(stateDir, 'qa');
    mkdirSync(qaDir);
    writeFileSync(path.join(qaDir, 'app-457.json'), JSON.stringify({ pid: 99, port: 5757 }));
    writeFileSync(path.join(qaDir, 'app-8.json'), '{not json');
    const kill = vi.fn();

    const stopped = await stopLeftoverQaApps(stateDir, kill, async () => true);

    expect(stopped).toBe(1);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(99);
    expect(existsSync(path.join(qaDir, 'app-457.json'))).toBe(false);
    expect(existsSync(path.join(qaDir, 'app-8.json'))).toBe(false);
  });

  it('does not kill a pid whose port no longer answers', async () => {
    const stateDir = tempDir();
    mkdirSync(path.join(stateDir, 'qa'));
    writeFileSync(path.join(stateDir, 'qa', 'app-5.json'), JSON.stringify({ pid: 7, port: 5305 }));
    const kill = vi.fn();

    expect(await stopLeftoverQaApps(stateDir, kill, async () => false)).toBe(0);
    expect(kill).not.toHaveBeenCalled();
  });

  it('does nothing without a qa folder', async () => {
    expect(await stopLeftoverQaApps(tempDir(), vi.fn())).toBe(0);
  });
});
