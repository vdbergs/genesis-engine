import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LocalBoard } from './index.js';
import { DEFAULT_SNAPSHOT_KEEP, listSnapshots, snapshotBoard, verifySnapshot } from './snapshot.js';

const dirs: string[] = [];
const boards: LocalBoard[] = [];

function setup(): { dir: string; board: LocalBoard; dbPath: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-snapshot-'));
  dirs.push(dir);
  const dbPath = path.join(dir, 'board.db');
  const board = new LocalBoard({ dbPath, repoRoot: dir });
  boards.push(board);
  return { dir, board, dbPath };
}

afterEach(() => {
  for (const b of boards.splice(0)) b.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const count = (file: string): number => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number }).n;
  } finally {
    db.close();
  }
};

describe('snapshotBoard', () => {
  it('takes a clean snapshot while another connection keeps writing', { timeout: 30_000 }, async () => {
    const { dir, board, dbPath } = setup();
    const body = 'x'.repeat(4000);
    for (let i = 0; i < 300; i++) board.addTicket({ title: `Ticket ${i}`, body });
    const before = count(dbPath);

    const writer = new DatabaseSync(dbPath);
    writer.exec('PRAGMA busy_timeout = 5000;');
    let steps = 0;
    const target = path.join(dir, 'snap.db');
    try {
      // Writes by another connection restart the backup, so only the first few steps write.
      await board.backupTo(target, {
        rate: 1,
        onStep: () => {
          if (steps++ < 3) {
            writer.exec(`INSERT INTO items (number, kind, title, body, created_at, updated_at) VALUES (${10_000 + steps}, 'issue', 'late', 'late', 0, 0)`);
          }
        },
      });
    } finally {
      writer.close();
    }

    const live = count(dbPath);
    expect(live).toBeGreaterThan(before);
    const snap = new DatabaseSync(target, { readOnly: true });
    try {
      expect(snap.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
    } finally {
      snap.close();
    }
    expect(count(target)).toBeGreaterThanOrEqual(before);
    expect(count(target)).toBeLessThanOrEqual(live);
  });

  it('keeps only the newest N snapshots and leaves other files alone', async () => {
    const { dir, board } = setup();
    const snaps = path.join(dir, 'snapshots');
    mkdirSync(path.join(snaps, 'pre-restore'), { recursive: true });
    writeFileSync(path.join(snaps, 'pre-restore', 'board-20200101T000000000Z.db'), 'keep');
    writeFileSync(path.join(snaps, 'board-notes.db'), 'keep');
    const written: string[] = [];
    for (let i = 0; i < 5; i++) {
      const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, i));
      written.push(path.basename(await snapshotBoard(board, snaps, { keep: 3, now })));
    }
    expect(listSnapshots(snaps)).toEqual(written.slice(2));
    expect(existsSync(path.join(snaps, 'pre-restore', 'board-20200101T000000000Z.db'))).toBe(true);
    expect(existsSync(path.join(snaps, 'board-notes.db'))).toBe(true);
    expect(readdirSync(snaps).some((n) => n.endsWith('.tmp'))).toBe(false);
  });

  it('keeps 48 by default', async () => {
    const { dir, board } = setup();
    const snaps = path.join(dir, 'snapshots');
    for (let i = 0; i < 50; i++) {
      await snapshotBoard(board, snaps, { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
    }
    expect(DEFAULT_SNAPSHOT_KEEP).toBe(48);
    expect(listSnapshots(snaps)).toHaveLength(48);
  });
});

describe('verifySnapshot', () => {
  it('restores a snapshot into a temp folder, counts items and cleans up', async () => {
    const { dir, board } = setup();
    const snap = await snapshotBoard(board, path.join(dir, 'snaps'));
    const tmp = mkdtempSync(path.join(tmpdir(), 'genesis-verify-'));
    dirs.push(tmp);
    expect(verifySnapshot(snap, tmp)).toEqual({ ok: true, rows: count(snap) });
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('reports a corrupt snapshot as failed instead of throwing', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'genesis-verify-'));
    dirs.push(dir);
    const bad = path.join(dir, 'board-20261009T120000000Z.db');
    writeFileSync(bad, 'not a database'.repeat(50));
    const result = verifySnapshot(bad, dir);
    expect(result.ok).toBe(false);
    expect(readdirSync(dir)).toEqual(['board-20261009T120000000Z.db']);
  });
});
