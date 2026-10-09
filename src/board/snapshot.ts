/**
 * Snapshots of the local board: consistent copies of `board.db` (SQLite online backup, so
 * writers may carry on), kept newest-N, and the restore that puts one back.
 */

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { findActiveRun } from '../run/lock.js';
import type { LocalBoard } from './index.js';

export const DEFAULT_SNAPSHOT_KEEP = 48;

const SNAPSHOT_NAME = /^board-\d{8}T\d{9}Z\.db$/;

/** `board-<UTC yyyymmddThhmmssSSSZ>.db` */
function snapshotName(at: Date): string {
  const stamp = at.toISOString().replace(/[-:]/g, '').replace('.', '');
  return `board-${stamp}.db`;
}

/** Snapshot files directly in `dir`, oldest first. Subfolders (pre-restore/) and other files are ignored. */
export function listSnapshots(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => SNAPSHOT_NAME.test(name))
    .sort();
}

/** Milliseconds since the newest snapshot in `dir` was taken (from its name), or null when there is none. */
export function latestSnapshotAge(dir: string, now: number = Date.now()): number | null {
  const name = listSnapshots(dir).at(-1);
  const m = name && /^board-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z\.db$/.exec(name);
  if (!m) return null;
  const at = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]);
  return Math.max(0, now - at);
}

/** Deletes all but the newest `keep` snapshots in `dir`; returns the names removed. */
export function pruneSnapshots(dir: string, keep: number = DEFAULT_SNAPSHOT_KEEP): string[] {
  const names = listSnapshots(dir);
  const doomed = names.slice(0, Math.max(0, names.length - Math.max(0, keep)));
  for (const name of doomed) rmSync(join(dir, name), { force: true });
  return doomed;
}

/** Writes a timestamped snapshot of `board` into `dir`, prunes old ones, returns the new path. */
export async function snapshotBoard(
  board: LocalBoard,
  dir: string,
  options: { keep?: number; now?: () => Date } = {},
): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, snapshotName((options.now ?? (() => new Date()))()));
  const tmp = `${target}.tmp`;
  try {
    await board.backupTo(tmp);
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  pruneSnapshots(dir, options.keep ?? DEFAULT_SNAPSHOT_KEEP);
  return target;
}

/**
 * Restore test: copies `snapshot` into a temporary SQLite file, runs `PRAGMA integrity_check` and
 * counts the rows of `items`. Never touches `board.db` or takes the run lock, and never throws.
 */
export function verifySnapshot(
  snapshot: string,
  tmpDir: string = tmpdir(),
): { ok: true; rows: number } | { ok: false; error: string } {
  let dir: string | undefined;
  let db: DatabaseSync | undefined;
  try {
    dir = mkdtempSync(join(tmpDir, 'genesis-restore-'));
    const copy = join(dir, 'restore.db');
    copyFileSync(snapshot, copy);
    db = new DatabaseSync(copy);
    const checks = db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>;
    if (checks.length !== 1 || checks[0].integrity_check !== 'ok') {
      return { ok: false, error: `integrity_check: ${checks.map((r) => r.integrity_check).join('; ')}` };
    }
    const row = db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number | bigint };
    return { ok: true, rows: Number(row.n) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    try {
      db?.close();
    } catch {
      // already unusable; the temp folder is removed below regardless
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

export interface RestoreOptions {
  stateDir: string;
  snapshot: string;
  isAlive?: (pid: number) => boolean;
  now?: () => Date;
}

/**
 * Puts `snapshot` back as `<stateDir>/board.db`. Refuses while a factory loop holds the board
 * and when the snapshot fails `PRAGMA integrity_check`. The current board is first copied to
 * `<stateDir>/snapshots/pre-restore/`. Holds no handle on `board.db` afterwards.
 * (The lock is checked once, then the files are copied: a loop started in between is not stopped.)
 */
export async function restoreBoard(options: RestoreOptions): Promise<{ preRestore: string | null }> {
  const { stateDir, snapshot } = options;
  const holder = findActiveRun(stateDir, options.isAlive);
  if (holder) throw new Error(`genesis is already running (pid ${holder.pid}); stop it before restoring`);
  if (!existsSync(snapshot)) throw new Error(`snapshot not found: ${snapshot}`);

  const check = new DatabaseSync(snapshot, { readOnly: true });
  try {
    const rows = check.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>;
    if (rows.length !== 1 || rows[0].integrity_check !== 'ok') {
      throw new Error(`snapshot failed integrity_check: ${rows.map((r) => r.integrity_check).join('; ')}`);
    }
  } finally {
    check.close();
  }

  const live = join(stateDir, 'board.db');
  let preRestore: string | null = null;
  if (existsSync(live)) {
    const dir = join(stateDir, 'snapshots', 'pre-restore');
    mkdirSync(dir, { recursive: true });
    preRestore = join(dir, snapshotName((options.now ?? (() => new Date()))()));
    const db = new DatabaseSync(live);
    try {
      await backup(db, preRestore);
    } finally {
      db.close();
    }
  }
  rmSync(`${live}-wal`, { force: true });
  rmSync(`${live}-shm`, { force: true });
  copyFileSync(snapshot, live);
  return { preRestore };
}
