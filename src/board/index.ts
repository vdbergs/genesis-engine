/**
 * The local board: Genesis's ticket system and pull requests, in SQLite on this PC.
 *
 * Since 2026-10-08 the factory is local-first (owner's decision, docs/local-first-workflow.md):
 * tickets live here, pull requests are local branches merged into the main checkout, and
 * GitHub is only the backup a flight pushes `main` to every 30 minutes. `LocalBoard`
 * implements the same `GitHubClient` interface the orchestrator already uses, so the run loop,
 * reviewers, CEO, Chief Engineer and web view work unchanged on top of it.
 *
 * Columns (see `boardColumn`): Ideas → Backlog → Planning → Planning review → In progress →
 * Review → Critic review → (Needs you, Parked) → Shipped (merged into the local `main`) →
 * Warehouse (on the plane: the flight in the air is verifying and pushing it) → GitHub sync
 * (pushed to GitHub by a flight) → Archive (on GitHub for a while: off the board, kept as history).
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import {
  GitHubNotFoundError,
  GitHubValidationError,
  type CreateIssueOptions,
  type GitHubClient,
  type GitHubIssue,
  type GitHubPullRequest,
  type OpenPullRequestOptions,
  type PullRequestChecksStatus,
} from '../github/types.js';

/** Runs git and returns stdout; throws with stderr on a non-zero exit. Injectable for tests. */
export type GitRun = (args: string[], cwd: string) => string;

export const defaultGit: GitRun = (args, cwd) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Label that keeps an idea on the board without the run loop picking it up. */
export const IDEA_LABEL = 'idea';

export type BoardColumn =
  | 'ideas'
  | 'backlog'
  | 'planning'
  | 'plan-review'
  | 'in-progress'
  | 'review'
  | 'critic-review'
  | 'qa'
  | 'needs-you'
  | 'parked'
  | 'shipped'
  | 'warehouse'
  | 'github-sync'
  | 'archived'
  | 'closed';

export interface BoardItem {
  number: number;
  kind: 'issue' | 'pull';
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];
  head: string | null;
  base: string | null;
  merged: boolean;
  mergedAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** Where the ticket came from: 'github#123', 'ceo', 'owner', 'genesis'. */
  source: string;
  /** The flight that shipped it to GitHub, once one has. */
  shippedFlight: number | null;
  /** The flight carrying it right now (verifying and pushing); null on the ground. */
  loadedFlight: number | null;
  /** When the sweep archived it (epoch ms); null while it is still on the board. */
  archivedAt: number | null;
  /** 'incident' for tickets raised by an alert (e.g. Headroom down); they are not finished work. */
  ticketKind: 'normal' | 'incident';
}

export interface BoardComment {
  id: number;
  number: number;
  author: string;
  body: string;
  createdAt: number;
}

export interface Flight {
  id: number;
  startedAt: number;
  finishedAt: number | null;
  status: 'boarding' | 'shipped' | 'grounded';
  commit: string | null;
  items: number[];
  message: string;
}

/** Where the board's SQLite file lives in a state directory. */
export function boardDbPath(stateDir: string): string {
  return join(stateDir, 'board.db');
}

export interface LocalBoardOptions {
  /** SQLite file, e.g. `.state/board.db`. ':memory:' in tests. */
  dbPath: string;
  /** The main checkout pull requests merge into. */
  repoRoot: string;
  baseBranch?: string;
  git?: GitRun;
  now?: () => number;
}

interface ItemRow {
  number: number;
  kind: 'issue' | 'pull';
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string;
  head: string | null;
  base: string | null;
  merged: number;
  merged_at: number | null;
  created_at: number;
  updated_at: number;
  source: string;
  shipped_flight: number | null;
  loaded_flight: number | null;
  archived_at: number | null;
  ticket_kind: 'normal' | 'incident';
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  number INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('issue', 'pull')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed')),
  labels TEXT NOT NULL DEFAULT '[]',
  head TEXT,
  base TEXT,
  merged INTEGER NOT NULL DEFAULT 0,
  merged_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'genesis',
  shipped_flight INTEGER,
  loaded_flight INTEGER,
  archived_at INTEGER,
  ticket_kind TEXT NOT NULL DEFAULT 'normal'
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number INTEGER NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_by_number ON comments(number);
CREATE TABLE IF NOT EXISTS flights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  commit_sha TEXT,
  items TEXT NOT NULL DEFAULT '[]',
  message TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS claims (
  number INTEGER PRIMARY KEY,
  worker_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  previous_labels TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_releases (number INTEGER PRIMARY KEY, count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS drift_requeues (number INTEGER PRIMARY KEY, count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cooldowns (number INTEGER PRIMARY KEY, failed_at INTEGER NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS board_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  number INTEGER NOT NULL,
  worker_id TEXT,
  detail TEXT NOT NULL DEFAULT ''
);
`;

/** The start of the comment the owner's retry leaves (src/world/commands.ts needsYou.retry). */
export const OWNER_RETRY_PREFIX = '**Owner:** retry from rung';

/** A claimed ticket is sent to Needs you on this many releases instead of being retried. */
export const MAX_CLAIM_RELEASES = 3;

/** The runner's stage labels (src/runner/issueRunner.ts STATE_LABELS); dropped when a ticket is sent to Needs you. */
const STAGE_LABELS = ['genesis:planning', 'genesis:plan-review', 'genesis:working', 'genesis:review', 'genesis:critic', 'genesis:qa', 'genesis:approved'];

/** A row of the board's own event log. */
export interface BoardEvent {
  id: number;
  at: number;
  kind: string;
  number: number;
  workerId: string | null;
  detail: string;
}

function toItem(row: ItemRow): BoardItem {
  return {
    number: row.number,
    kind: row.kind,
    title: row.title,
    body: row.body,
    state: row.state,
    labels: JSON.parse(row.labels) as string[],
    head: row.head,
    base: row.base,
    merged: row.merged === 1,
    mergedAt: row.merged_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    source: row.source,
    shippedFlight: row.shipped_flight,
    loadedFlight: row.loaded_flight ?? null,
    archivedAt: row.archived_at ?? null,
    ticketKind: row.ticket_kind === 'incident' ? 'incident' : 'normal',
  };
}

/** Which board column an issue belongs in, from its state and labels. */
export function boardColumn(item: Pick<BoardItem, 'state' | 'labels' | 'shippedFlight'> & { loadedFlight?: number | null; archivedAt?: number | null }): BoardColumn {
  const has = (label: string): boolean => item.labels.includes(label);
  if (item.state === 'closed') {
    if (!has('genesis:merged')) return 'closed';
    if (item.shippedFlight !== null) return item.archivedAt != null ? 'archived' : 'github-sync';
    return item.loadedFlight != null ? 'warehouse' : 'shipped';
  }
  if (has('genesis:parked')) return 'parked';
  if (has('genesis:signoff-wait')) return 'qa';
  if (has('needs-you')) return 'needs-you';
  // The issue runner's stage labels (src/runner/issueRunner.ts STATE_LABELS).
  if (has('genesis:qa')) return 'qa';
  if (has('genesis:critic') || has('genesis:approved')) return 'critic-review';
  if (has('genesis:review')) return 'review';
  if (has('genesis:working')) return 'in-progress';
  if (has('genesis:plan-review')) return 'plan-review';
  if (has('genesis:planning')) return 'planning';
  if (has(IDEA_LABEL)) return 'ideas';
  return 'backlog';
}

/** Forward slashes, no leading `./`, lower case: the form planned paths are compared in. */
export function normalisePath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase();
}

export class LocalBoard implements GitHubClient {
  private readonly db: DatabaseSync;
  private readonly repoRoot: string;
  private readonly baseBranch: string;
  private readonly git: GitRun;
  private readonly now: () => number;
  /** Merges into the main checkout one at a time (git's index lock is per checkout). */
  private mergeQueue: Promise<unknown> = Promise.resolve();

  constructor(options: LocalBoardOptions) {
    if (options.dbPath !== ':memory:') mkdirSync(dirname(options.dbPath), { recursive: true });
    this.db = new DatabaseSync(options.dbPath);
    // WAL: `genesis run` and `genesis serve` both open the board.
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    const columns = this.db.prepare('PRAGMA table_info(items)').all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === 'loaded_flight')) this.db.exec('ALTER TABLE items ADD COLUMN loaded_flight INTEGER');
    if (!columns.some((c) => c.name === 'archived_at')) this.db.exec('ALTER TABLE items ADD COLUMN archived_at INTEGER');
    if (!columns.some((c) => c.name === 'ticket_kind')) this.db.exec("ALTER TABLE items ADD COLUMN ticket_kind TEXT NOT NULL DEFAULT 'normal'");
    if (!columns.some((c) => c.name === 'planned_files')) this.db.exec('ALTER TABLE items ADD COLUMN planned_files TEXT');
    if (!columns.some((c) => c.name === 'category')) this.db.exec('ALTER TABLE items ADD COLUMN category TEXT');
    if (!columns.some((c) => c.name === 'plan_steps')) this.db.exec('ALTER TABLE items ADD COLUMN plan_steps INTEGER');
    this.repoRoot = options.repoRoot;
    this.baseBranch = options.baseBranch ?? 'main';
    this.git = options.git ?? defaultGit;
    this.now = options.now ?? Date.now;
  }

  /** The board's database, for the staff log (src/staff), which keeps its tables beside the tickets. */
  get database(): DatabaseSync {
    return this.db;
  }

  close(): void {
    this.db.close();
  }

  /** A consistent copy of the database at `dest` (SQLite online backup; writers may carry on). */
  async backupTo(dest: string, options: { rate?: number; onStep?: () => void } = {}): Promise<void> {
    await backup(this.db, dest, {
      rate: options.rate,
      progress: options.onStep ? () => options.onStep?.() : undefined,
    });
  }

  // ---- numbering ----

  private nextNumber(): number {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'next_number'").get() as { value: string } | undefined;
    const max = (this.db.prepare('SELECT MAX(number) AS max FROM items').get() as { max: number | null }).max ?? 0;
    const next = Math.max(Number(row?.value ?? 1), max + 1);
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('next_number', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(next + 1));
    return next;
  }

  /** Numbers continue after this one (used when importing from GitHub). */
  reserveNumbersUpTo(number: number): void {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'next_number'").get() as { value: string } | undefined;
    const next = Math.max(Number(row?.value ?? 1), number + 1);
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('next_number', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(next));
  }

  // ---- claims ----

  /** A worker takes a ticket; remembers its labels so a release can put it back. */
  claim(number: number, workerId: string): void {
    const item = this.require(number);
    const now = this.now();
    this.db
      .prepare(
        'INSERT INTO claims (number, worker_id, claimed_at, heartbeat_at, previous_labels) VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT(number) DO UPDATE SET worker_id = excluded.worker_id, claimed_at = excluded.claimed_at, heartbeat_at = excluded.heartbeat_at, previous_labels = excluded.previous_labels',
      )
      .run(number, workerId, now, now, JSON.stringify(item.labels));
  }

  /** Save the files the approved plan will touch (compared with other claimed tickets before a claim). */
  setPlannedFiles(number: number, paths: string[]): void {
    this.require(number);
    const normalised = [...new Set(paths.map(normalisePath).filter((p) => p !== ''))];
    this.db.prepare('UPDATE items SET planned_files = ? WHERE number = ?').run(JSON.stringify(normalised), number);
  }

  /** The files saved for a ticket (empty when its plan is not approved yet). */
  plannedFiles(number: number): string[] {
    const row = this.db.prepare('SELECT planned_files FROM items WHERE number = ?').get(number) as { planned_files: string | null } | undefined;
    return row?.planned_files ? (JSON.parse(row.planned_files) as string[]) : [];
  }

  /** Save the proposal category and/or the build step count of the approved plan (the rounds check groups by them). */
  setTicketMeta(number: number, meta: { category?: string; planSteps?: number }): void {
    this.require(number);
    if (meta.category !== undefined) this.db.prepare('UPDATE items SET category = ? WHERE number = ?').run(meta.category, number);
    if (meta.planSteps !== undefined) this.db.prepare('UPDATE items SET plan_steps = ? WHERE number = ?').run(meta.planSteps, number);
  }

  /** Issues closed since `sinceMs` with the category and plan steps saved for them (null when unknown). */
  closedTicketsSince(sinceMs: number): Array<{ number: number; category: string | null; planSteps: number | null }> {
    const rows = this.db
      .prepare("SELECT number, category, plan_steps FROM items WHERE kind = 'issue' AND state = 'closed' AND ticket_kind != 'incident' AND updated_at >= ? ORDER BY number")
      .all(sinceMs) as Array<{ number: number; category: string | null; plan_steps: number | null }>;
    return rows.map((r) => ({ number: r.number, category: r.category, planSteps: r.plan_steps }));
  }

  /**
   * The first claimed ticket (other than this one) that shares a planned file with it, with the shared paths.
   * Release is implicit: a claim row goes when its run ends (merged, reverted or failed), see releaseClaimRow.
   * A ticket with no planned files falls back to the files its branch has changed so far (`branchFiles`).
   */
  overlappingClaim(
    number: number,
    branchFiles: (number: number) => string[] = this.branchFiles,
  ): { number: number; paths: string[] } | undefined {
    const filesOf = (n: number): string[] => {
      const planned = this.plannedFiles(n);
      return planned.length > 0 ? planned : branchFiles(n).map((p) => p.toLowerCase());
    };
    const mine = new Set(filesOf(number));
    if (mine.size === 0) return undefined;
    const claimed = this.db.prepare('SELECT number FROM claims WHERE number != ? ORDER BY number').all(number) as Array<{ number: number }>;
    for (const other of claimed) {
      const paths = filesOf(other.number).filter((p) => mine.has(p));
      if (paths.length > 0) return { number: other.number, paths };
    }
    return undefined;
  }

  /** Where the files a ticket's branch changed come from, for tickets with no planned files. */
  branchFiles: (number: number) => string[] = () => [];

  /** Note on the ticket that it waits for `blocker`; not repeated while it is still the latest comment. */
  holdTicket(number: number, blocker: number): void {
    const note = `held: overlaps #${blocker}`;
    const latest = this.db.prepare('SELECT body FROM comments WHERE number = ? ORDER BY id DESC LIMIT 1').get(number) as { body: string } | undefined;
    if (latest?.body === note) return;
    this.addComment(number, 'genesis', note);
  }

  /** Note on the ticket that the lunch break time limit stopped it; its work is saved. */
  noteDrainStopped(number: number, minutes: number): void {
    this.addComment(number, 'genesis', `Lunch break: stopped after ${minutes} minutes, its work is saved`);
  }

  /** The worker is alive: push the claim's deadline out. */
  heartbeat(number: number): void {
    this.db.prepare('UPDATE claims SET heartbeat_at = ? WHERE number = ?').run(this.now(), number);
  }

  /** Drop the claim row only (the run ended); the release count stays. */
  releaseClaimRow(number: number): void {
    this.db.prepare('DELETE FROM claims WHERE number = ?').run(number);
  }

  /** The ticket got through; its release count starts over. */
  resetReleaseCount(number: number): void {
    this.db.prepare('DELETE FROM claim_releases WHERE number = ?').run(number);
  }

  /** How many times this ticket's claim was released as stale. */
  releaseCount(number: number): number {
    const row = this.db.prepare('SELECT count FROM claim_releases WHERE number = ?').get(number) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  /** How many times this ticket was requeued after a drift revert. */
  driftRequeueCount(number: number): number {
    const row = this.db.prepare('SELECT count FROM drift_requeues WHERE number = ?').get(number) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  /** The ticket was requeued after a drift revert; kept for good, so a second revert is not retried. */
  recordDriftRequeue(number: number): void {
    this.db
      .prepare('INSERT INTO drift_requeues (number, count) VALUES (?, 1) ON CONFLICT(number) DO UPDATE SET count = count + 1')
      .run(number);
  }

  /**
   * Release every claim whose heartbeat is older than `timeoutMs`: the ticket goes back to the labels
   * it had when claimed, or to Needs you on the third release. Returns the released ticket numbers.
   */
  sweepStaleClaims(timeoutMs: number): number[] {
    const cutoff = this.now() - timeoutMs;
    const stale = this.db.prepare('SELECT * FROM claims WHERE heartbeat_at < ? ORDER BY number').all(cutoff) as unknown as Array<{
      number: number;
      worker_id: string;
      previous_labels: string;
    }>;
    const released: number[] = [];
    for (const claim of stale) {
      this.db.exec('BEGIN');
      try {
        this.db.prepare('DELETE FROM claims WHERE number = ?').run(claim.number);
        const count = this.releaseCount(claim.number) + 1;
        this.db
          .prepare('INSERT INTO claim_releases (number, count) VALUES (?, ?) ON CONFLICT(number) DO UPDATE SET count = excluded.count')
          .run(claim.number, count);
        const previous = JSON.parse(claim.previous_labels) as string[];
        if (this.get(claim.number)) {
          if (count >= MAX_CLAIM_RELEASES) {
            this.setLabels(claim.number, [...previous.filter((l) => !STAGE_LABELS.includes(l)), 'needs-you']);
            this.addComment(claim.number, 'genesis', `The worker ${claim.worker_id} stopped responding ${count} times in a row; this ticket needs you.`);
            this.db
              .prepare('INSERT INTO board_events (at, kind, number, worker_id, detail) VALUES (?, ?, ?, ?, ?)')
              .run(this.now(), 'needs-you', claim.number, claim.worker_id, 'worker-stalled');
          } else {
            this.setLabels(claim.number, previous);
          }
        }
        this.db
          .prepare('INSERT INTO board_events (at, kind, number, worker_id, detail) VALUES (?, ?, ?, ?, ?)')
          .run(this.now(), 'claim-released', claim.number, claim.worker_id, `release ${count} of ${MAX_CLAIM_RELEASES}`);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      released.push(claim.number);
    }
    return released;
  }

  /**
   * Archive the GitHub sync tickets whose flight finished more than `afterMs` ago (the flight's finish
   * time, else the ticket's last update). Records an 'archived' event for each; `updated_at` is left alone.
   * Returns the archived ticket numbers.
   */
  sweepArchive(afterMs: number): number[] {
    const cutoff = this.now() - afterMs;
    const due = this.db
      .prepare(
        'SELECT i.number AS number FROM items i LEFT JOIN flights f ON f.id = i.shipped_flight ' +
          "WHERE i.kind = 'issue' AND i.state = 'closed' AND i.shipped_flight IS NOT NULL AND i.archived_at IS NULL " +
          'AND COALESCE(f.finished_at, i.updated_at) < ? ORDER BY i.number',
      )
      .all(cutoff) as Array<{ number: number }>;
    const archived: number[] = [];
    // One timestamp for the whole sweep, so its events read back as one batch.
    const at = this.now();
    for (const { number } of due) {
      const item = this.get(number);
      if (!item || boardColumn(item) !== 'github-sync') continue;
      this.db.exec('BEGIN');
      try {
        this.db.prepare('UPDATE items SET archived_at = ? WHERE number = ?').run(at, number);
        this.db.prepare('INSERT INTO board_events (at, kind, number, worker_id, detail) VALUES (?, ?, ?, ?, ?)').run(at, 'archived', number, null, `flight ${item.shippedFlight}`);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      archived.push(number);
    }
    return archived;
  }

  /** Archived tickets, most recently archived first. */
  listArchive(): BoardItem[] {
    return this.list('issue')
      .filter((i) => boardColumn(i) === 'archived')
      .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0) || b.number - a.number);
  }

  /** The board's event log, oldest first; one ticket's when `number` is given. */
  listEvents(number?: number): BoardEvent[] {
    const rows = (number === undefined
      ? this.db.prepare('SELECT * FROM board_events ORDER BY id').all()
      : this.db.prepare('SELECT * FROM board_events WHERE number = ? ORDER BY id').all(number)) as unknown as Array<{
      id: number;
      at: number;
      kind: string;
      number: number;
      worker_id: string | null;
      detail: string;
    }>;
    return rows.map((r) => ({ id: r.id, at: r.at, kind: r.kind, number: r.number, workerId: r.worker_id, detail: r.detail }));
  }

  // ---- reading ----

  get(number: number): BoardItem | undefined {
    const row = this.db.prepare('SELECT * FROM items WHERE number = ?').get(number) as ItemRow | undefined;
    return row ? toItem(row) : undefined;
  }

  private require(number: number): BoardItem {
    const item = this.get(number);
    if (!item) throw new GitHubNotFoundError(`#${number} is not on the board`);
    return item;
  }

  /** Every item, newest first; filter by kind. */
  list(kind?: 'issue' | 'pull'): BoardItem[] {
    const rows = (kind
      ? this.db.prepare('SELECT * FROM items WHERE kind = ? ORDER BY number DESC').all(kind)
      : this.db.prepare('SELECT * FROM items ORDER BY number DESC').all()) as unknown as ItemRow[];
    return rows.map(toItem);
  }

  comments(number: number): BoardComment[] {
    return (this.db.prepare('SELECT * FROM comments WHERE number = ? ORDER BY id').all(number) as unknown as Array<{
      id: number;
      number: number;
      author: string;
      body: string;
      created_at: number;
    }>).map((c) => ({ id: c.id, number: c.number, author: c.author, body: c.body, createdAt: c.created_at }));
  }

  // ---- failure cooldowns (the run loop writes them; serve and the owner read and clear them) ----

  setCooldown(number: number, failedAt: number, until: number): void {
    this.db.prepare('INSERT OR REPLACE INTO cooldowns (number, failed_at, until) VALUES (?, ?, ?)').run(number, failedAt, until);
  }

  clearCooldown(number: number): void {
    this.db.prepare('DELETE FROM cooldowns WHERE number = ?').run(number);
  }

  cooldowns(): Array<{ number: number; failedAt: number; until: number }> {
    return (this.db.prepare('SELECT * FROM cooldowns').all() as unknown as Array<{ number: number; failed_at: number; until: number }>).map((r) => ({
      number: r.number,
      failedAt: r.failed_at,
      until: r.until,
    }));
  }

  /** When the owner last retried this ticket (newest retry comment), if ever. */
  lastOwnerRetryAt(number: number): number | undefined {
    const row = this.db
      .prepare("SELECT created_at FROM comments WHERE number = ? AND body LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 1")
      .get(number, `${OWNER_RETRY_PREFIX.replace(/[%_\\]/g, '\\$&')}%`) as { created_at: number } | undefined;
    return row?.created_at;
  }

  // ---- writing (board-level) ----

  /** Add a ticket; `number` keeps an imported GitHub number. */
  addTicket(options: { title: string; body?: string; labels?: string[]; source?: string; number?: number; state?: 'open' | 'closed'; ticketKind?: 'normal' | 'incident' }): BoardItem {
    if (options.title.trim() === '') throw new GitHubValidationError('A ticket needs a title.');
    const number = options.number ?? this.nextNumber();
    if (options.number !== undefined) {
      if (this.get(number)) throw new GitHubValidationError(`#${number} is already on the board`);
      this.reserveNumbersUpTo(number);
    }
    const now = this.now();
    this.db
      .prepare('INSERT INTO items (number, kind, title, body, state, labels, created_at, updated_at, source, ticket_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(number, 'issue', options.title, options.body ?? '', options.state ?? 'open', JSON.stringify(options.labels ?? []), now, now, options.source ?? 'genesis', options.ticketKind ?? 'normal');
    return this.require(number);
  }

  addComment(number: number, author: string, body: string): void {
    this.require(number);
    this.db.prepare('INSERT INTO comments (number, author, body, created_at) VALUES (?, ?, ?, ?)').run(number, author, body, this.now());
    this.touch(number);
  }

  setLabels(number: number, labels: string[]): void {
    this.require(number);
    this.db.prepare('UPDATE items SET labels = ?, updated_at = ? WHERE number = ?').run(JSON.stringify([...new Set(labels)]), this.now(), number);
  }

  setState(number: number, state: 'open' | 'closed'): void {
    this.require(number);
    this.db.prepare('UPDATE items SET state = ?, updated_at = ? WHERE number = ?').run(state, this.now(), number);
  }

  private touch(number: number): void {
    this.db.prepare('UPDATE items SET updated_at = ? WHERE number = ?').run(this.now(), number);
  }

  // ---- flights ----

  /** When the next flight leaves (epoch ms), as the running schedule last set it; null when none is scheduled. */
  nextDeparture(): number | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'next_departure'").get() as { value: string } | undefined;
    return row ? Number(row.value) : null;
  }

  setNextDeparture(at: number | null): void {
    if (at === null) this.db.prepare("DELETE FROM meta WHERE key = 'next_departure'").run();
    else this.db.prepare("INSERT INTO meta (key, value) VALUES ('next_departure', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(at));
  }

  /** Flight slots that came with nothing to ship: counted, not listed. */
  skippedFlights(): number {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'skipped_flights'").get() as { value: string } | undefined;
    return row ? Number(row.value) : 0;
  }

  recordSkippedFlight(): void {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES ('skipped_flights', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1")
      .run();
  }

  /** Empty flights logged as rows before skipped slots were only counted. */
  legacyEmptyFlights(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM flights WHERE status = 'empty'").get() as { n: number }).n;
  }

  /** Merged issues not on GitHub yet (Shipped, or Warehouse while a flight carries them): a flight's cargo. */
  awaitingSync(): BoardItem[] {
    return this.list('issue').filter((i) => ['shipped', 'warehouse'].includes(boardColumn(i)));
  }

  /** Put the cargo on the plane: the tickets show in Warehouse until the flight finishes. */
  loadCargo(flightId: number, numbers: number[]): void {
    const load = this.db.prepare('UPDATE items SET loaded_flight = ?, updated_at = ? WHERE number = ?');
    for (const n of numbers) load.run(flightId, this.now(), n);
  }

  /**
   * Titles of tickets closed (shipped, warehouse, GitHub sync, archived or closed) in the last `days` days, for
   * the planner. Incident tickets are left out and titles that differ only in case or spacing collapse to one. The board keeps no close time; closing sets `updated_at`, which stands in.
   */
  doneTitles(days = 60): string[] {
    const since = this.now() - days * 86_400_000;
    const titles = new Map<string, string>();
    for (const i of this.list('issue')) {
      if (i.ticketKind === 'incident') continue;
      if (!['shipped', 'warehouse', 'github-sync', 'archived', 'closed'].includes(boardColumn(i)) || (i.mergedAt ?? i.updatedAt) < since) continue;
      const key = i.title.trim().replace(/\s+/g, ' ').toLowerCase();
      if (!titles.has(key)) titles.set(key, i.title);
    }
    return [...titles.values()];
  }

  startFlight(): Flight {
    const result = this.db.prepare("INSERT INTO flights (started_at, status) VALUES (?, 'boarding')").run(this.now());
    return this.flight(Number(result.lastInsertRowid))!;
  }

  finishFlight(id: number, outcome: { status: Flight['status']; commit?: string | null; items?: number[]; message?: string }): Flight {
    this.db
      .prepare('UPDATE flights SET finished_at = ?, status = ?, commit_sha = ?, items = ?, message = ? WHERE id = ?')
      .run(this.now(), outcome.status, outcome.commit ?? null, JSON.stringify(outcome.items ?? []), outcome.message ?? '', id);
    if (outcome.status === 'shipped') {
      const mark = this.db.prepare('UPDATE items SET shipped_flight = ?, updated_at = ? WHERE number = ?');
      for (const n of outcome.items ?? []) mark.run(id, this.now(), n);
    }
    // Shipped or not, the plane is back: a grounded flight's cargo returns to Shipped.
    this.db.prepare('UPDATE items SET loaded_flight = NULL WHERE loaded_flight = ?').run(id);
    return this.flight(id)!;
  }

  flight(id: number): Flight | undefined {
    const row = this.db.prepare('SELECT * FROM flights WHERE id = ?').get(id) as
      | { id: number; started_at: number; finished_at: number | null; status: Flight['status']; commit_sha: string | null; items: string; message: string }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      commit: row.commit_sha,
      items: JSON.parse(row.items) as number[],
      message: row.message,
    };
  }

  flights(limit = 20): Flight[] {
    const ids = this.db.prepare("SELECT id FROM flights WHERE status != 'empty' ORDER BY id DESC LIMIT ?").all(limit) as Array<{ id: number }>;
    return ids.map((r) => this.flight(r.id)!);
  }

  // ---- GitHubClient ----

  async listOpenIssues(labels: string[] = []): Promise<GitHubIssue[]> {
    return this.list('issue')
      .filter((i) => i.state === 'open' && labels.every((l) => i.labels.includes(l)))
      .reverse()
      .map((i) => ({ number: i.number, title: i.title, body: i.body, labels: i.labels, state: i.state }));
  }

  async listOpenPullRequests(): Promise<GitHubPullRequest[]> {
    return this.list('pull')
      .filter((p) => p.state === 'open')
      .reverse()
      .map((p) => this.toPull(p));
  }

  async createIssue(options: CreateIssueOptions): Promise<GitHubIssue> {
    const item = this.addTicket({ title: options.title, body: options.body, labels: options.labels, source: 'ceo', ticketKind: options.incident ? 'incident' : 'normal' });
    return { number: item.number, title: item.title, body: item.body, labels: item.labels, state: item.state };
  }

  async addLabels(number: number, labels: string[]): Promise<void> {
    const item = this.require(number);
    this.setLabels(number, [...item.labels, ...labels]);
  }

  async removeLabel(number: number, label: string): Promise<void> {
    const item = this.require(number);
    this.setLabels(number, item.labels.filter((l) => l !== label));
  }

  async comment(number: number, body: string): Promise<void> {
    this.addComment(number, 'genesis', body);
  }

  async openPullRequest(options: OpenPullRequestOptions): Promise<GitHubPullRequest> {
    if (options.title.trim() === '') throw new GitHubValidationError('Pull request title must not be empty.');
    try {
      this.git(['rev-parse', '--verify', `refs/heads/${options.head}`], this.repoRoot);
    } catch {
      throw new GitHubValidationError(`Branch ${options.head} does not exist locally.`);
    }
    const open = this.list('pull').find((p) => p.state === 'open' && p.head === options.head);
    if (open) throw new GitHubValidationError(`A pull request for ${options.head} is already open (#${open.number}).`);
    const number = this.nextNumber();
    const now = this.now();
    this.db
      .prepare('INSERT INTO items (number, kind, title, body, state, labels, head, base, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(number, 'pull', options.title, options.body ?? '', 'open', '[]', options.head, options.base, now, now, 'genesis');
    return this.toPull(this.require(number));
  }

  /**
   * Local "CI": the work already passed the full verify on its branch; here the PR passes
   * when it merges cleanly into the base. A conflict goes back to the worker to merge main.
   * The flight runs the full verify again on the combined result before anything ships.
   */
  async getPullRequestChecks(number: number): Promise<PullRequestChecksStatus> {
    const pull = this.requirePull(number);
    try {
      this.git(['merge-tree', '--write-tree', pull.base ?? this.baseBranch, pull.head!], this.repoRoot);
      return { state: 'success', total: 1, succeeded: 1, failed: 0, pending: 0 };
    } catch {
      return { state: 'pending', total: 1, succeeded: 0, failed: 0, pending: 1, conflicted: true };
    }
  }

  /** Squash-merge the PR's branch into the main checkout's base branch. */
  async mergePullRequest(number: number): Promise<void> {
    const run = this.mergeQueue.then(() => this.mergeNow(number));
    this.mergeQueue = run.catch(() => undefined);
    return run;
  }

  private mergeNow(number: number): void {
    const pull = this.requirePull(number);
    if (pull.state !== 'open') throw new GitHubValidationError(`#${number} is not open.`);
    const base = pull.base ?? this.baseBranch;
    if (base !== this.baseBranch) {
      // A part of a visual set: squash onto the set branch ref, leaving the main checkout alone.
      try {
        const tree = this.git(['merge-tree', '--write-tree', base, pull.head!], this.repoRoot).trim().split(/\r?\n/)[0];
        const old = this.git(['rev-parse', '--verify', `refs/heads/${base}`], this.repoRoot).trim();
        const commit = this.git(['commit-tree', tree, '-p', old, '-m', `${pull.title} (#${number})`], this.repoRoot).trim();
        this.git(['update-ref', `refs/heads/${base}`, commit, old], this.repoRoot);
      } catch (error) {
        throw new GitHubValidationError(`Merging #${number} (${pull.head}) into ${base} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      const at = this.now();
      this.db.prepare("UPDATE items SET state = 'closed', merged = 1, merged_at = ?, updated_at = ? WHERE number = ?").run(at, at, number);
      return;
    }
    const branch = this.git(['branch', '--show-current'], this.repoRoot).trim();
    if (branch !== this.baseBranch) {
      throw new GitHubValidationError(`The main checkout is on "${branch}", not ${this.baseBranch}; not merging #${number}.`);
    }
    const dirty = this.git(['status', '--porcelain', '--untracked-files=no'], this.repoRoot).trim();
    if (dirty !== '') throw new GitHubValidationError(`The main checkout has local changes; not merging #${number}.`);
    try {
      this.git(['merge', '--squash', pull.head!], this.repoRoot);
      this.git(['commit', '--no-verify', '-m', `${pull.title} (#${number})`], this.repoRoot);
    } catch (error) {
      try {
        this.git(['reset', '--hard', 'HEAD'], this.repoRoot);
      } catch {
        // leave it to the owner; the next merge refuses a dirty checkout
      }
      throw new GitHubValidationError(`Merging #${number} (${pull.head}) failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const now = this.now();
    this.db.prepare("UPDATE items SET state = 'closed', merged = 1, merged_at = ?, updated_at = ? WHERE number = ?").run(now, now, number);
  }

  async closeIssue(number: number): Promise<void> {
    this.setState(number, 'closed');
  }

  async getFailedCheckLog(): Promise<string> {
    return '';
  }

  async getLastMergeTime(): Promise<number | null> {
    return (this.db.prepare('SELECT MAX(merged_at) AS t FROM items WHERE merged = 1').get() as { t: number | null }).t;
  }

  async updatePullRequestBranch(number: number): Promise<void> {
    this.requirePull(number);
    throw new GitHubValidationError('Updating a branch is done by the worker (git merge main) on the local board.');
  }

  private requirePull(number: number): BoardItem {
    const item = this.require(number);
    if (item.kind !== 'pull') throw new GitHubNotFoundError(`#${number} is not a pull request`);
    return item;
  }

  private toPull(p: BoardItem): GitHubPullRequest {
    return { number: p.number, title: p.title, body: p.body, head: p.head ?? '', base: p.base ?? this.baseBranch, state: p.state, merged: p.merged, labels: p.labels };
  }
}
