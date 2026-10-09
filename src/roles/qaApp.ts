/**
 * The web app QA checks in the browser. QA starts it itself, on a known port, and stops its
 * whole process tree when the check ends, so dev servers do not pile up. Each running app is
 * recorded in `<stateDir>/qa/app-<ticket>.json`, so `genesis run` can stop one a crashed run left.
 */

import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killTree } from '../tools/index.js';

/** Dev server ports run from `QA_PORT_BASE` up, picked from the ticket number. */
const QA_PORT_BASE = 5300;
const QA_PORT_SPAN = 700;
const READY_TIMEOUT_MS = 60_000;

/** The viewport sizes QA takes screenshots at for a UI change: desktop and phone. */
export const QA_VIEWPORTS = { desktop: '1280x720', phone: '390x844' } as const;

export interface QaApp {
  url: string;
  /** Stop the app's whole process tree and remove its record; safe to call twice. */
  stop(): void;
}

export interface StartQaAppParams {
  worktree: string;
  stateDir: string;
  ticket: number;
  spawn?: (command: string, args: string[], options: { cwd: string; detached: boolean; shell: boolean }) => Pick<ChildProcess, 'pid' | 'unref' | 'on'>;
  /** Whether the URL answers. */
  probe?: (url: string) => Promise<boolean>;
  kill?: (pid: number | undefined) => void;
  timeoutMs?: number;
}

export function qaPort(ticket: number): number {
  return QA_PORT_BASE + (Math.abs(Math.trunc(ticket)) % QA_PORT_SPAN);
}

function recordPath(stateDir: string, ticket: number): string {
  return join(stateDir, 'qa', `app-${ticket}.json`);
}

async function defaultProbe(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Start the app on the ticket's port and wait until it answers. Returns undefined when it
 * never does (the half-started server is stopped); QA then goes ahead without an app.
 */
export async function startQaApp(params: StartQaAppParams): Promise<QaApp | undefined> {
  const { worktree, stateDir, ticket } = params;
  const spawn = params.spawn ?? ((command, args, options) => nodeSpawn(command, args, { ...options, stdio: 'ignore', windowsHide: true }));
  const probe = params.probe ?? defaultProbe;
  const kill = params.kill ?? killTree;
  const port = qaPort(ticket);
  const url = `http://localhost:${port}`;
  const win = process.platform === 'win32';
  // On Windows npm is a .cmd file, which only runs through a shell; the arguments are fixed.
  const child = spawn('npm', ['run', 'dev', '-w', 'client', '--', '--port', String(port), '--strictPort'], {
    cwd: worktree,
    detached: !win,
    shell: win,
  });
  child.on('error', () => undefined);
  child.unref();
  const pid = child.pid;
  const file = recordPath(stateDir, ticket);
  mkdirSync(join(stateDir, 'qa'), { recursive: true });
  writeFileSync(file, JSON.stringify({ pid, port, startedAt: new Date().toISOString() }));
  let stopped = false;
  // On Windows taskkill is not awaited, so a failed kill there is not seen; the record is
  // removed anyway and the app dies with the machine's next cleanup of the port.
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    kill(pid);
    rmSync(file, { force: true });
  };
  const deadline = Date.now() + (params.timeoutMs ?? READY_TIMEOUT_MS);
  while (Date.now() < deadline) {
    if (await probe(url)) return { url, stop };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  stop();
  return undefined;
}

/**
 * Stop dev servers an earlier QA run left (records in `<stateDir>/qa/`). A pid is only killed
 * while its port still answers, as Windows reuses pids. Unreadable records are dropped.
 */
export async function stopLeftoverQaApps(
  stateDir: string,
  kill: (pid: number | undefined) => void = killTree,
  probe: (url: string) => Promise<boolean> = defaultProbe,
): Promise<number> {
  const dir = join(stateDir, 'qa');
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => /^app-.*\.json$/.test(name));
  } catch {
    return 0;
  }
  let stopped = 0;
  for (const name of names) {
    const file = join(dir, name);
    try {
      const record = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown; port?: unknown };
      if (typeof record.pid === 'number' && typeof record.port === 'number' && (await probe(`http://localhost:${record.port}`))) {
        kill(record.pid);
        stopped += 1;
      }
    } catch {
      // unreadable record: nothing to stop
    }
    rmSync(file, { force: true });
  }
  return stopped;
}
