import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { boardColumn, LocalBoard } from '../board/index.js';
import { BoardCommand } from './board.js';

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

describe('genesis board', () => {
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
