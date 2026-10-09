/**
 * Drain request: a file in the state dir that tells `genesis run` to finish what it is
 * doing, take nothing new and exit with DRAIN_RESTART_EXIT_CODE so the start script can
 * rebuild and start it again. `genesis serve` and `genesis run` are separate processes,
 * so the file is the only channel between them.
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Exit code of `genesis run` after a completed drain (BSD sysexits EX_TEMPFAIL). */
export const DRAIN_RESTART_EXIT_CODE = 75;

const DRAIN_FILE = 'drain.json';

export function drainPath(stateDir: string): string {
  return join(stateDir, DRAIN_FILE);
}

/** Ask the running Genesis to drain. Safe to repeat. */
export function requestDrain(stateDir: string, now: () => number = Date.now): void {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(drainPath(stateDir), JSON.stringify({ requestedAt: now() }));
}

/** End draining (cancel, or after the restart exit). Safe when no request exists. */
export function clearDrain(stateDir: string): void {
  rmSync(drainPath(stateDir), { force: true });
}

/** True while a drain request exists; read fresh on every call. */
export function isDraining(stateDir: string): boolean {
  return existsSync(drainPath(stateDir));
}
