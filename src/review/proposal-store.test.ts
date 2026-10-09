import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalBoard } from '../board/index.js';
import { ReviewStore } from './index.js';

describe('ReviewStore proposal requests', () => {
  let dir: string;
  let board: LocalBoard;
  let store: ReviewStore;
  const base = { fromRole: 'ceo', fromModel: 'ceo', title: 'Diagram', question: 'Is it clear?' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-review-'));
    board = new LocalBoard({ dbPath: join(dir, 'board.db'), repoRoot: dir });
    store = new ReviewStore({ board, dir: join(dir, 'reviews') });
  });
  afterEach(() => {
    board.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps a proposal request open (even answered) until archiveProposal, and leaves others alone', () => {
    const linked = store.create({ ...base, proposal: 'p1' });
    const other = store.create({ ...base, proposal: 'p2' });
    const loose = store.create(base);
    expect(linked).toMatchObject({ proposal: 'p1', ticket: null, status: 'open' });
    store.answer(loose.id, { decision: 'approve' });
    expect(store.listOpen().map((r) => r.id).sort()).toEqual([linked.id, other.id].sort());
    store.archiveProposal('p1');
    expect(store.get(linked.id)).toMatchObject({ status: 'archived' });
    expect(store.get(other.id)?.status).toBe('open');
  });

  it('adds the proposal column to an older table', () => {
    const old = new LocalBoard({ dbPath: join(dir, 'old.db'), repoRoot: dir });
    old.database.exec(
      "CREATE TABLE review_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket INTEGER, from_role TEXT NOT NULL, from_model TEXT NOT NULL, title TEXT NOT NULL, question TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', answer TEXT, files TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, answered_at INTEGER, archived_at INTEGER)",
    );
    const migrated = new ReviewStore({ board: old, dir: join(dir, 'reviews2') });
    expect(migrated.create({ ...base, proposal: 'p' }).proposal).toBe('p');
    old.close();
  });
});
