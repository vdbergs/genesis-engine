import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boardColumn, LocalBoard } from '../board/index.js';
import { snapshotBoard } from '../board/snapshot.js';
import { acquireRunLock } from '../run/lock.js';
import { BoardCommand, restoreCommand } from './board.js';

const dirs: string[] = [];

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'genesis-board-cmd-'));
  dirs.push(dir);
  const board = new LocalBoard({ dbPath: ':memory:', repoRoot: dir });
  const out: string[] = [];
  const command = new BoardCommand({ board, out: (t) => out.push(t), err: (t) => out.push(t) });
  return { dir, board, out, command };
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('genesis board restore', () => {
  const rows = (file: string) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return {
        items: db.prepare('SELECT * FROM items ORDER BY number').all(),
        comments: db.prepare('SELECT * FROM comments ORDER BY id').all(),
      };
    } finally {
      db.close();
    }
  };

  function fileBoard() {
    const stateDir = mkdtempSync(path.join(tmpdir(), 'genesis-restore-'));
    dirs.push(stateDir);
    const dbPath = path.join(stateDir, 'board.db');
    const board = new LocalBoard({ dbPath, repoRoot: stateDir });
    board.addTicket({ title: 'One', body: 'first' });
    board.addTicket({ title: 'Two' });
    return { stateDir, dbPath, board };
  }

  it('puts back the exact ticket rows from the snapshot', async () => {
    const { stateDir, dbPath, board } = fileBoard();
    const snap = await snapshotBoard(board, path.join(stateDir, 'snapshots'));
    const expected = rows(snap);
    board.addTicket({ title: 'Three' });
    board.close();
    const err: string[] = [];

    expect(await restoreCommand({ stateDir, snapshot: snap, out: () => undefined, err: (t) => err.push(t) })).toBe(0);

    expect(rows(dbPath)).toEqual(expected);
    expect(readdirSync(path.join(stateDir, 'snapshots', 'pre-restore'))).toHaveLength(1);
    rmSync(dbPath); // would fail on Windows if a handle leaked
  });

  it('refuses while a loop holds the board, and leaves board.db untouched', async () => {
    const { stateDir, dbPath, board } = fileBoard();
    const snap = await snapshotBoard(board, path.join(stateDir, 'snapshots'));
    board.addTicket({ title: 'Three' });
    board.close();
    const before = readFileSync(dbPath);
    acquireRunLock({ stateDir, pid: 4242, isAlive: () => true });
    const err: string[] = [];

    expect(await restoreCommand({ stateDir, snapshot: snap, isAlive: () => true, err: (t) => err.push(t) })).toBe(1);

    expect(err.join('')).toContain('already running');
    expect(err.join('')).toContain('4242');
    expect(readFileSync(dbPath).equals(before)).toBe(true);

    // A stale lock does not block it.
    expect(await restoreCommand({ stateDir, snapshot: snap, isAlive: () => false, out: () => undefined })).toBe(0);
  });

  it('refuses a corrupt snapshot', async () => {
    const { stateDir, dbPath, board } = fileBoard();
    board.close();
    const before = readFileSync(dbPath);
    const bad = path.join(stateDir, 'bad.db');
    writeFileSync(bad, 'not a database'.repeat(100));

    expect(await restoreCommand({ stateDir, snapshot: bad, err: () => undefined })).not.toBe(0);
    expect(readFileSync(dbPath).equals(before)).toBe(true);
  });
});

describe('genesis board', () => {
  it('leaves archived tickets out of `list` and shows them with `list archive`', async () => {
    const { board, out, command } = setup();
    const t = board.addTicket({ title: 'Archived work', labels: ['genesis:merged'], state: 'closed' });
    board.finishFlight(board.startFlight().id, { status: 'shipped', items: [t.number] });
    expect(board.sweepArchive(-1)).toEqual([t.number]);
    board.addTicket({ title: 'Open work' });

    expect(await command.execute(['list'])).toBe(0);
    expect(out.join('')).toContain('Open work');
    expect(out.join('')).not.toContain('Archived work');
    out.length = 0;
    expect(await command.execute(['list', 'archive'])).toBe(0);
    expect(out.join('')).toContain(`#${t.number}  Archived work`);
  });

  it('shows a merged part of a visual set as waiting for the rest of the set', async () => {
    const { board, out } = setup();
    const part = board.addTicket({ title: 'Layout data', labels: ['genesis:merged'], state: 'closed' });
    const command = new BoardCommand({ board, waitingParts: () => ({ [part.number]: 9 }), out: (t) => out.push(t), err: (t) => out.push(t) });

    expect(await command.execute(['list'])).toBe(0);

    expect(out.join('')).toContain(`#${part.number}  Layout data  (done, waiting for the rest of #9)`);
  });

  it('imports GitHub issues keeping their numbers and labels, and continues numbering after --reserve', async () => {
    const { dir, board, command } = setup();
    const file = path.join(dir, 'issues.json');
    writeFileSync(
      file,
      JSON.stringify([
        { number: 219, title: 'Painterly HQ', body: 'b', labels: [{ name: 'needs-you' }, { name: 'genesis:parked' }], state: 'OPEN' },
        { number: 227, title: 'Parity report', body: '', labels: [], state: 'OPEN' },
      ]),
    );

    expect(await command.execute(['import', file, '--reserve', '231'])).toBe(0);
    expect(await command.execute(['import', file])).toBe(0); // idempotent

    expect(boardColumn(board.get(219)!)).toBe('parked');
    expect(board.get(227)!.source).toBe('github#227');
    expect(board.addTicket({ title: 'Next' }).number).toBe(232);
  });

  it('moves tickets between ideas, backlog, parked and rejected', async () => {
    const { board, command } = setup();
    await command.execute(['add', 'Warehouse', 'and', 'plane', '--idea']);
    const t = board.list('issue')[0]!;
    expect(t.title).toBe('Warehouse and plane');
    expect(boardColumn(t)).toBe('ideas');

    await command.execute(['move', String(t.number), 'backlog']);
    expect(boardColumn(board.get(t.number)!)).toBe('backlog');
    await command.execute(['move', String(t.number), 'parked']);
    expect(boardColumn(board.get(t.number)!)).toBe('parked');
    await command.execute(['move', String(t.number), 'rejected']);
    expect(board.get(t.number)!.state).toBe('closed');
    expect(await command.execute(['move', String(t.number), 'nowhere'])).toBe(2);
  });

  it('snapshots the board to a file, validates --keep and needs a snapshot folder', async () => {
    const { dir, board } = setup();
    board.addTicket({ title: 'Saved' });
    const snapshotDir = path.join(dir, 'snapshots');
    const out: string[] = [];
    const err: string[] = [];
    const command = new BoardCommand({ board, snapshotDir, out: (t) => out.push(t), err: (t) => err.push(t) });

    expect(await command.execute(['snapshot'])).toBe(0);
    const files = readdirSync(snapshotDir);
    expect(files).toHaveLength(1);
    expect(out.join('')).toContain(files[0]!);
    expect(await command.execute(['snapshot', '--keep', '0'])).toBe(2);
    expect(readdirSync(snapshotDir)).toHaveLength(1);

    const bare = new BoardCommand({ board, out: () => undefined, err: (t) => err.push(t) });
    expect(await bare.execute(['snapshot'])).toBe(1);
    expect(err.join('')).toContain('no snapshot folder');
  });

  it('keeps a painterly ticket Parked until the greybox is signed off', async () => {
    const { board, out, command } = setup();
    const t = board.addTicket({ title: 'Paint the HQ', labels: ['painterly', 'needs-you', 'genesis:parked'] });

    expect(await command.execute(['move', String(t.number), 'backlog'])).toBe(1);
    expect(out.join('')).toContain(`painterly/final-art ticket #${t.number} stays Parked until greybox sign-off`);
    expect(boardColumn(board.get(t.number)!)).toBe('parked');

    const signedOff = new BoardCommand({ board, greyboxSignedOff: () => true, out: () => {}, err: () => {} });
    expect(await signedOff.execute(['move', String(t.number), 'backlog'])).toBe(0);
    expect(boardColumn(board.get(t.number)!)).toBe('backlog');
  });
});
