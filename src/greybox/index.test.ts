import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardColumn, LocalBoard } from '../board/index.js';
import { moveTicket } from '../board/owner.js';
import { GitHubValidationError } from '../github/types.js';
import { gatedInProgress, GreyboxSignoffStore, greyboxIssueFilter, isGated, mayStart } from './index.js';

const PARKED = ['needs-you', 'genesis:parked'];

let dir: string;
let board: LocalBoard;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'greybox-'));
  board = new LocalBoard({ dbPath: ':memory:', repoRoot: dir });
});
afterEach(() => {
  board.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('GreyboxSignoffStore', () => {
  it('has no sign-off until one is recorded; a later one replaces it', () => {
    const store = new GreyboxSignoffStore({ stateDir: dir });
    expect(store.get()).toBeUndefined();
    expect(store.signedOff()).toBe(false);

    store.record('owner', 'looks right', new Date('2026-10-08T09:00:00.000Z'));
    expect(store.get()).toEqual({ by: 'owner', at: '2026-10-08T09:00:00.000Z', note: 'looks right' });
    store.record('lead', '', new Date('2026-10-09T09:00:00.000Z'));
    expect(new GreyboxSignoffStore({ stateDir: dir }).get()?.by).toBe('lead');
  });
});

describe('isGated', () => {
  it('holds back painterly and final-art, never greybox', () => {
    expect(isGated(['painterly'])).toBe(true);
    expect(isGated([' Final-Art '])).toBe(true);
    expect(isGated(['greybox', 'painterly'])).toBe(false);
    expect(isGated(['greybox'])).toBe(false);
    expect(isGated(['painterly-ish', 'size:small'])).toBe(false);
  });
});

describe('moving a gated ticket out of Parked', () => {
  it('is refused with no sign-off, and allowed after it', () => {
    const t = board.addTicket({ title: 'Paint the HQ', labels: ['painterly', ...PARKED] });
    expect(() => moveTicket(board, t.number, 'backlog', { signedOff: false })).toThrow(GitHubValidationError);
    expect(() => moveTicket(board, t.number, 'ideas', { signedOff: false })).toThrow(
      `painterly/final-art ticket #${t.number} stays Parked until greybox sign-off`,
    );
    expect(boardColumn(board.get(t.number)!)).toBe('parked');

    expect(moveTicket(board, t.number, 'backlog', { signedOff: true })).toBe('backlog');
  });

  it('can still be rejected with no sign-off', () => {
    const t = board.addTicket({ title: 'Paint the HQ', labels: ['final-art', ...PARKED] });
    expect(moveTicket(board, t.number, 'rejected', { signedOff: false })).toBe('closed');
  });

  it('cannot be moved into In progress by the owner at all', () => {
    const t = board.addTicket({ title: 'Paint the HQ', labels: ['painterly'] });
    expect(() => moveTicket(board, t.number, 'in-progress', { signedOff: true })).toThrow(GitHubValidationError);
  });

  it('never blocks a greybox ticket', () => {
    for (const labels of [['greybox'], ['greybox', 'painterly']]) {
      const t = board.addTicket({ title: 'Greybox the plaza', labels: [...labels, ...PARKED] });
      expect(moveTicket(board, t.number, 'backlog', { signedOff: false })).toBe('backlog');
    }
  });
});

describe('one painterly ticket in progress at a time', () => {
  it('a second one cannot start while one is in the In progress column', () => {
    const first = board.addTicket({ title: 'Paint the HQ', labels: ['painterly', 'genesis:working'] });
    const second = board.addTicket({ title: 'Paint the plaza', labels: ['painterly'] });
    const inProgress = gatedInProgress(board, () => []);
    expect([...inProgress]).toEqual([first.number]);
    expect(mayStart(second, inProgress, true)).toBe(false);
    // The one in progress does not count against itself.
    expect(mayStart(board.get(first.number)!, inProgress, true)).toBe(true);
  });

  it('a second one cannot start while one is running in the loop', () => {
    const running = board.addTicket({ title: 'Paint the HQ', labels: ['painterly'] });
    const next = board.addTicket({ title: 'Paint the plaza', labels: ['final-art'] });
    const inProgress = gatedInProgress(board, () => [{ issue: running.number }]);
    expect(mayStart(next, inProgress, true)).toBe(false);
  });

  it('one may start again once the first is done', () => {
    const first = board.addTicket({ title: 'Paint the HQ', labels: ['painterly', 'genesis:working'] });
    const second = board.addTicket({ title: 'Paint the plaza', labels: ['painterly'] });
    board.setState(first.number, 'closed');
    expect(mayStart(second, gatedInProgress(board, () => []), true)).toBe(true);
  });

  it('nothing gated starts without the sign-off; greybox and other work always may', () => {
    const painterly = board.addTicket({ title: 'Paint the HQ', labels: ['painterly'] });
    expect(mayStart(painterly, [], false)).toBe(false);
    for (const labels of [['greybox'], ['greybox', 'painterly'], []]) {
      const t = board.addTicket({ title: 'Other', labels });
      expect(mayStart(t, [painterly.number], false)).toBe(true);
    }
  });
});

describe('greyboxIssueFilter (the run loop gate)', () => {
  it('reads the sign-off on every call and lets one painterly ticket through at a time', () => {
    const store = new GreyboxSignoffStore({ stateDir: dir });
    let inFlight: number[] = [];
    const filter = greyboxIssueFilter(board, () => inFlight.map((issue) => ({ issue })), store);
    const first = board.addTicket({ title: 'Paint the HQ', labels: ['painterly'] });
    const second = board.addTicket({ title: 'Paint the plaza', labels: ['painterly'] });
    const greybox = board.addTicket({ title: 'Greybox the plaza', labels: ['greybox', 'painterly'] });

    expect(filter(first)).toBe(false);
    expect(filter(greybox)).toBe(true);

    store.record('owner', '', new Date('2026-10-08T09:00:00.000Z'));
    expect(filter(first)).toBe(true);

    inFlight = [first.number];
    expect(filter(second)).toBe(false);
    expect(filter(board.get(first.number)!)).toBe(true);
    expect(filter(greybox)).toBe(true);

    inFlight = [];
    expect(filter(second)).toBe(true);
  });
});
