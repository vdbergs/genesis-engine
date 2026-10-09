import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/**
 * The review inbox: visuals sent to the owner, kept on the local board database
 * (`review_requests`) with their files under `<dir>/<id>/`. Everything stays on this PC.
 *
 * Archiving reads only the shared database (a request moves to the archive once its ticket's own
 * item is closed), so a close made by another process, such as `genesis run`, is seen too.
 */

export const REVIEW_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const REVIEW_MAX_FILES = 10;
export const REVIEW_MAX_NOTE_LENGTH = 2000;

export const REVIEW_FILE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8',
};

export type ReviewStatus = 'open' | 'approved' | 'changes_requested' | 'dismissed' | 'archived';
export type ReviewDecision = 'approve' | 'changes' | 'dismiss';

export interface ReviewRequest {
  id: number;
  ticket: number | null;
  fromRole: string;
  fromModel: string;
  title: string;
  question: string;
  status: ReviewStatus;
  answer: string | null;
  files: string[];
  /** The asker waits for the answer (its ticket is in Needs you until then). */
  blocking: boolean;
  /** The CEO proposal this request illustrates; it stays open until that proposal is filed or rejected. */
  proposal: string | null;
  /** CEO spec whose plan this request holds; the CEO files the tickets once it is approved. */
  spec: string | null;
  createdAt: number;
  answeredAt: number | null;
  archivedAt: number | null;
}

export class ReviewError extends Error {
  constructor(
    readonly code: 'invalid' | 'conflict' | 'not_found',
    message: string,
  ) {
    super(message);
  }
}

export interface ReviewNewRequest {
  ticket?: number | null;
  fromRole: string;
  fromModel: string;
  title: string;
  question: string;
  files?: { name: string; data: Buffer | Uint8Array }[];
  blocking?: boolean;
  proposal?: string | null;
  spec?: string | null;
}

interface Row {
  id: number;
  ticket: number | null;
  from_role: string;
  from_model: string;
  title: string;
  question: string;
  status: ReviewStatus;
  answer: string | null;
  files: string;
  blocking: number;
  proposal: string | null;
  spec: string | null;
  created_at: number;
  answered_at: number | null;
  archived_at: number | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS review_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket INTEGER,
  from_role TEXT NOT NULL,
  from_model TEXT NOT NULL,
  title TEXT NOT NULL,
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  files TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  answered_at INTEGER,
  archived_at INTEGER
);
`;

/** A file name reduced to a safe basename, or undefined when nothing usable is left. */
export function safeReviewFileName(name: string): string | undefined {
  const base = basename(name.replace(/\\/g, '/'));
  if (!base || base === '.' || base === '..' || !/^\w[\w .()-]*$/.test(base)) return undefined;
  return base;
}

export function reviewFileType(name: string): string | undefined {
  return REVIEW_FILE_TYPES[extname(name).toLowerCase()];
}

export interface ReviewStoreOptions {
  /** The local board: its database holds the requests; answers are commented on the ticket. */
  board: { database: DatabaseSync; addComment(number: number, author: string, body: string): void };
  /** Called once a blocking request is answered, to put its ticket back in the backlog. */
  onBlockingAnswered?: (ticket: number) => void;
  /** Called once a request that holds a CEO spec's plan is answered. */
  onSpecAnswered?: (request: ReviewRequest) => void;
  /** Where the files live, e.g. `.state/reviews`. */
  dir: string;
  now?: () => number;
}

export class ReviewStore {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(private readonly options: ReviewStoreOptions) {
    this.db = options.board.database;
    this.now = options.now ?? Date.now;
    this.db.exec(SCHEMA);
    // Older databases lack these columns; CREATE TABLE IF NOT EXISTS does not add them.
    const columns = (this.db.prepare('PRAGMA table_info(review_requests)').all() as Array<{ name: string }>).map((c) => c.name);
    if (!columns.includes('blocking')) this.db.exec('ALTER TABLE review_requests ADD COLUMN blocking INTEGER NOT NULL DEFAULT 0');
    if (!columns.includes('proposal')) this.db.exec('ALTER TABLE review_requests ADD COLUMN proposal TEXT');
    if (!columns.includes('spec')) this.db.exec('ALTER TABLE review_requests ADD COLUMN spec TEXT');
    if (!columns.includes('delivered')) this.db.exec('ALTER TABLE review_requests ADD COLUMN delivered INTEGER NOT NULL DEFAULT 0');
  }

  create(input: ReviewNewRequest): ReviewRequest {
    const files = input.files ?? [];
    if (!input.title.trim()) throw new ReviewError('invalid', 'title is required');
    if (!input.question.trim()) throw new ReviewError('invalid', 'question is required');
    if (files.length > REVIEW_MAX_FILES) throw new ReviewError('invalid', `at most ${REVIEW_MAX_FILES} files per request`);
    if (input.blocking && input.fromRole === 'qa' && files.length === 0) throw new ReviewError('invalid', 'a sign-off request needs the QA screenshots');
    const names = new Set<string>();
    for (const file of files) {
      const name = safeReviewFileName(file.name);
      if (!name || name !== file.name) throw new ReviewError('invalid', `bad file name: ${file.name}`);
      if (!reviewFileType(name)) throw new ReviewError('invalid', `file type not allowed: ${name} (png, jpg, svg, html)`);
      if (file.data.length > REVIEW_MAX_FILE_BYTES) throw new ReviewError('invalid', `${name} is larger than 5 MB`);
      if (names.has(name)) throw new ReviewError('invalid', `duplicate file name: ${name}`);
      names.add(name);
    }

    this.db.exec('BEGIN');
    let id: number;
    try {
      const result = this.db
        .prepare('INSERT INTO review_requests (ticket, from_role, from_model, title, question, files, blocking, proposal, spec, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.ticket ?? null, input.fromRole, input.fromModel, input.title.trim(), input.question.trim(), JSON.stringify([...names]), input.blocking ? 1 : 0, input.proposal ?? null, input.spec ?? null, this.now());
      id = Number(result.lastInsertRowid);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    try {
      const dir = join(this.options.dir, String(id));
      mkdirSync(dir, { recursive: true });
      for (const file of files) writeFileSync(join(dir, file.name), file.data);
    } catch (error) {
      this.db.prepare('DELETE FROM review_requests WHERE id = ?').run(id);
      rmSync(join(this.options.dir, String(id)), { recursive: true, force: true });
      throw error;
    }
    return this.get(id)!;
  }

  /** Moves requests whose ticket closed (or that have no ticket and are answered) to the archive. */
  sweep(): void {
    this.db
      .prepare(
        `UPDATE review_requests SET status = 'archived', archived_at = ?
         WHERE status != 'archived' AND (
           (ticket IS NOT NULL AND ticket IN (SELECT number FROM items WHERE state = 'closed'))
           OR (ticket IS NULL AND proposal IS NULL AND status IN ('approved', 'changes_requested', 'dismissed')))`,
      )
      .run(this.now());
  }

  /** Archives the requests of a CEO proposal once it is filed or rejected. */
  archiveProposal(id: string): void {
    this.db.prepare("UPDATE review_requests SET status = 'archived', archived_at = ? WHERE proposal = ? AND status != 'archived'").run(this.now(), id);
  }

  listOpen(): ReviewRequest[] {
    this.sweep();
    return this.rows("SELECT * FROM review_requests WHERE status = 'open' ORDER BY created_at DESC, id DESC");
  }

  count(): number {
    this.sweep();
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM review_requests WHERE status = 'open'").get() as { n: number };
    return row.n;
  }

  /** The archive tab: everything no longer open (answered requests, and those archived with their ticket). */
  listArchive(page: { offset?: number; limit?: number } = {}): { items: ReviewRequest[]; total: number } {
    this.sweep();
    const offset = Math.max(0, Math.floor(page.offset ?? 0));
    const limit = Math.min(100, Math.max(1, Math.floor(page.limit ?? 20)));
    const total = (this.db.prepare("SELECT COUNT(*) AS n FROM review_requests WHERE status != 'open'").get() as { n: number }).n;
    const items = this.rows(
      "SELECT * FROM review_requests WHERE status != 'open' ORDER BY COALESCE(archived_at, answered_at) DESC, id DESC LIMIT ? OFFSET ?",
      limit,
      offset,
    );
    return { items, total };
  }

  get(id: number): ReviewRequest | undefined {
    this.sweep();
    return this.rows('SELECT * FROM review_requests WHERE id = ?', id)[0];
  }

  /** The bytes and content type of one file of a request, or undefined. */
  readFile(id: number, name: string): { data: Buffer; contentType: string } | undefined {
    const request = this.get(id);
    const contentType = reviewFileType(name);
    if (!request || !contentType || !request.files.includes(name)) return undefined;
    try {
      return { data: readFileSync(join(this.options.dir, String(id), name)), contentType };
    } catch {
      return undefined;
    }
  }

  /**
   * The latest approved or changes-requested answer on a ticket that no worker round has been told
   * about yet; every answered request of the ticket is marked delivered, so it is handed over once.
   */
  takeAnswered(ticket: number): ReviewRequest | undefined {
    const rows = this.rows(
      'SELECT * FROM review_requests WHERE ticket = ? AND delivered = 0 AND answered_at IS NOT NULL ORDER BY answered_at DESC, id DESC',
      ticket,
    );
    if (rows.length === 0) return undefined;
    this.db.prepare('UPDATE review_requests SET delivered = 1 WHERE ticket = ? AND answered_at IS NOT NULL').run(ticket);
    return rows.find((r) => r.status === 'approved' || r.status === 'changes_requested');
  }

  /** Where a ticket's sign-off stands, from its latest blocking QA request (an approval survives `takeAnswered`). */
  signoffState(ticket: number): 'none' | 'waiting' | 'approved' | 'changes' {
    const latest = this.rows("SELECT * FROM review_requests WHERE ticket = ? AND from_role = 'qa' AND blocking = 1 ORDER BY id DESC LIMIT 1", ticket)[0];
    if (!latest) return 'none';
    if (latest.status === 'open') return 'waiting';
    if (latest.status === 'approved') return 'approved';
    return latest.status === 'changes_requested' ? 'changes' : 'none';
  }

  answer(id: number, input: { decision: ReviewDecision; note?: string }): ReviewRequest {
    const request = this.get(id);
    if (!request) throw new ReviewError('not_found', 'no such review request');
    if (request.status !== 'open') throw new ReviewError('conflict', `this request is already ${request.status}`);
    const note = (input.note ?? '').trim();
    if (note.length > REVIEW_MAX_NOTE_LENGTH) throw new ReviewError('invalid', `note is longer than ${REVIEW_MAX_NOTE_LENGTH} characters`);
    if (input.decision === 'changes' && !note) throw new ReviewError('invalid', 'say what to change');
    const status = input.decision === 'approve' ? 'approved' : input.decision === 'changes' ? 'changes_requested' : 'dismissed';
    const result = this.db
      .prepare("UPDATE review_requests SET status = ?, answer = ?, answered_at = ? WHERE id = ? AND status = 'open'")
      .run(status, note || null, this.now(), id);
    if (Number(result.changes) === 0) throw new ReviewError('conflict', 'this request is already answered');
    if (request.ticket !== null && status !== 'dismissed') {
      const text = status === 'approved' ? 'Owner review: approved' : `Owner review: changes requested: ${note}`;
      this.options.board.addComment(request.ticket, 'owner', text);
    }
    if (request.blocking && request.ticket !== null) this.options.onBlockingAnswered?.(request.ticket);
    this.sweep();
    const answered = this.get(id)!;
    if (answered.spec) this.options.onSpecAnswered?.({ ...answered, status, answer: note || null });
    return answered;
  }

  private rows(sql: string, ...params: number[]): ReviewRequest[] {
    return (this.db.prepare(sql).all(...params) as unknown as Row[]).map((row) => ({
      id: row.id,
      ticket: row.ticket,
      fromRole: row.from_role,
      fromModel: row.from_model,
      title: row.title,
      question: row.question,
      status: row.status,
      answer: row.answer,
      files: JSON.parse(row.files) as string[],
      blocking: row.blocking === 1,
      proposal: row.proposal,
      spec: row.spec ?? null,
      createdAt: row.created_at,
      answeredAt: row.answered_at,
      archivedAt: row.archived_at,
    }));
  }
}
