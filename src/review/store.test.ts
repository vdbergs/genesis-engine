import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalBoard } from '../board/index.js';
import { REVIEW_MAX_FILE_BYTES, ReviewError, ReviewStore } from './index.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

describe('ReviewStore', () => {
  let dir: string;
  let board: LocalBoard;
  let store: ReviewStore;
  let clock: number;

  const base = { fromRole: 'worker', fromModel: 'sonnet', title: 'Does this read well?', question: 'Is it clear?' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-review-'));
    clock = 1_000;
    board = new LocalBoard({ dbPath: join(dir, 'board.db'), repoRoot: dir, now: () => (clock += 1) });
    store = new ReviewStore({ board, dir: join(dir, 'reviews'), now: () => (clock += 1) });
  });

  afterEach(() => {
    board.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports a ticket sign-off from its latest blocking qa request, and keeps an approval after takeAnswered', () => {
    const ticket = board.addTicket({ title: 'T' }).number;
    const qa = { ...base, fromRole: 'qa', ticket, blocking: true, files: [{ name: 'home.png', data: PNG }] };
    expect(store.signoffState(ticket)).toBe('none');
    const first = store.create(qa);
    expect(store.signoffState(ticket)).toBe('waiting');
    store.answer(first.id, { decision: 'changes', note: 'Wider' });
    expect(store.signoffState(ticket)).toBe('changes');
    const second = store.create(qa);
    expect(store.signoffState(ticket)).toBe('waiting');
    store.answer(second.id, { decision: 'approve' });
    store.takeAnswered(ticket);
    expect(store.signoffState(ticket)).toBe('approved');
  });

  it('stores a request with files and lists it as open, newest first', () => {
    const ticket = board.addTicket({ title: 'T' });
    const first = store.create({ ...base, ticket: ticket.number, files: [{ name: 'shot.png', data: PNG }, { name: 'mock.html', data: Buffer.from('<p>x</p>') }] });
    const second = store.create({ ...base, title: 'Second' });
    expect(store.listOpen().map((r) => r.id)).toEqual([second.id, first.id]);
    expect(store.count()).toBe(2);
    const got = store.get(first.id)!;
    expect(got).toMatchObject({ ticket: ticket.number, status: 'open', files: ['shot.png', 'mock.html'], fromRole: 'worker', fromModel: 'sonnet' });
    expect(store.readFile(first.id, 'shot.png')).toEqual({ data: PNG, contentType: 'image/png' });
    expect(store.readFile(first.id, 'nope.png')).toBeUndefined();
  });

  it('answering sets the status and comments on the ticket; a second answer is refused', () => {
    const ticket = board.addTicket({ title: 'T' });
    const a = store.create({ ...base, ticket: ticket.number });
    const b = store.create({ ...base, ticket: ticket.number });
    expect(store.answer(a.id, { decision: 'approve' }).status).toBe('approved');
    expect(store.answer(b.id, { decision: 'changes', note: 'Bigger text' })).toMatchObject({ status: 'changes_requested', answer: 'Bigger text' });
    const bodies = board.comments(ticket.number).map((c) => c.body);
    expect(bodies).toEqual(['Owner review: approved', 'Owner review: changes requested: Bigger text']);
    expect(store.listOpen()).toEqual([]);
    expect(() => store.answer(a.id, { decision: 'dismiss' })).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(() => store.answer(999, { decision: 'approve' })).toThrow(expect.objectContaining({ code: 'not_found' }));
  });

  it('refuses a blocking QA request without screenshots, and carries them with the reference when given', () => {
    const ticket = board.addTicket({ title: 'T' }).number;
    const qa = { ...base, fromRole: 'qa', ticket, blocking: true };
    expect(() => store.create(qa)).toThrow(ReviewError);
    const files = [
      { name: 'home.png', data: PNG },
      { name: 'reference-plan.png', data: PNG },
    ];
    expect(store.create({ ...qa, files }).files).toEqual(['home.png', 'reference-plan.png']);
  });

  it('answering a blocking request calls back for its ticket; a plain one does not', () => {
    const moved: number[] = [];
    const watched = new ReviewStore({ board, dir: join(dir, 'reviews'), onBlockingAnswered: (n) => void moved.push(n) });
    const ticket = board.addTicket({ title: 'T' });
    const plain = watched.create({ ...base, ticket: ticket.number });
    const blocking = watched.create({ ...base, ticket: ticket.number, blocking: true });
    expect(blocking.blocking).toBe(true);
    watched.answer(plain.id, { decision: 'approve' });
    expect(moved).toEqual([]);
    watched.answer(blocking.id, { decision: 'approve' });
    expect(moved).toEqual([ticket.number]);
  });

  it('hands an answer to the next round once, and not a dismissed one', () => {
    const ticket = board.addTicket({ title: 'T' });
    const a = store.create({ ...base, ticket: ticket.number });
    expect(store.takeAnswered(ticket.number)).toBeUndefined();
    store.answer(a.id, { decision: 'changes', note: 'Bigger text' });
    expect(store.takeAnswered(ticket.number)).toMatchObject({ id: a.id, answer: 'Bigger text' });
    expect(store.takeAnswered(ticket.number)).toBeUndefined();
    const b = store.create({ ...base, ticket: ticket.number });
    store.answer(b.id, { decision: 'dismiss' });
    expect(store.takeAnswered(ticket.number)).toBeUndefined();
  });

  it('asking for changes needs a note', () => {
    const r = store.create(base);
    expect(() => store.answer(r.id, { decision: 'changes' })).toThrow(ReviewError);
    expect(store.get(r.id)!.status).toBe('open');
  });

  it('closing the ticket archives its requests, answered or not', async () => {
    const ticket = board.addTicket({ title: 'T' });
    const open = store.create({ ...base, ticket: ticket.number });
    const answered = store.create({ ...base, ticket: ticket.number });
    store.answer(answered.id, { decision: 'approve' });
    await board.closeIssue(ticket.number);
    expect(store.listOpen()).toEqual([]);
    expect(store.get(open.id)!.status).toBe('archived');
    expect(store.get(answered.id)!.status).toBe('archived');
    expect(store.listArchive().items.map((r) => r.id).sort()).toEqual([open.id, answered.id].sort());
  });

  it('sees a close made through another board handle on the same database', async () => {
    const ticket = board.addTicket({ title: 'T' });
    const r = store.create({ ...base, ticket: ticket.number });
    const other = new LocalBoard({ dbPath: join(dir, 'board.db'), repoRoot: dir });
    await other.closeIssue(ticket.number);
    other.close();
    expect(store.listOpen()).toEqual([]);
    expect(store.get(r.id)!.status).toBe('archived');
  });

  it('archives a request with no ticket once it is answered', () => {
    const r = store.create(base);
    expect(store.get(r.id)!.status).toBe('open');
    store.answer(r.id, { decision: 'dismiss' });
    expect(store.get(r.id)!.status).toBe('archived');
  });

  it('pages the archive', () => {
    for (let i = 0; i < 3; i += 1) store.answer(store.create(base).id, { decision: 'approve' });
    expect(store.listArchive({ offset: 0, limit: 2 })).toMatchObject({ total: 3 });
    expect(store.listArchive({ offset: 0, limit: 2 }).items).toHaveLength(2);
    expect(store.listArchive({ offset: 2, limit: 2 }).items).toHaveLength(1);
  });

  it('refuses oversized files, other types, too many files and odd names', () => {
    const invalid = expect.objectContaining({ code: 'invalid' });
    expect(() => store.create({ ...base, files: [{ name: 'big.png', data: Buffer.alloc(REVIEW_MAX_FILE_BYTES + 1) }] })).toThrow(invalid);
    expect(() => store.create({ ...base, files: [{ name: 'run.exe', data: PNG }] })).toThrow(invalid);
    expect(() => store.create({ ...base, files: [{ name: 'a.js', data: PNG }] })).toThrow(invalid);
    expect(() => store.create({ ...base, files: [{ name: '../evil.png', data: PNG }] })).toThrow(invalid);
    expect(() => store.create({ ...base, files: [{ name: 'sub\\evil.png', data: PNG }] })).toThrow(invalid);
    const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.png`, data: PNG }));
    expect(() => store.create({ ...base, files: eleven })).toThrow(invalid);
    expect(store.listOpen()).toEqual([]);
    expect(() => store.create({ ...base, files: eleven.slice(0, 10) })).not.toThrow();
  });
});
