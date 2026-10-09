/**
 * The staff log: every agent session on a ticket (planner, plan reviewer, worker, reviewer,
 * critic), with a running log of what it says and does, for the web view's staff board.
 *
 * Genesis runs as two processes: `genesis run` writes the sessions while it works and
 * `genesis serve` reads them for HQ. Both already open the local board (`.state/board.db`,
 * WAL), so the log lives in two tables of that same database; see `STAFF_SCHEMA`. The shape
 * of what the server returns is the contract in `.genesis/manual/staff-contract.md`.
 *
 * Writes are best effort: a failing write to the log must never fail the work it describes,
 * so every session method swallows database errors.
 */

import type { DatabaseSync } from 'node:sqlite';

/** `checks`: a test run Genesis does itself (browser tests, the verify after merging main). */
export type StaffRole = 'planner' | 'plan_reviewer' | 'worker' | 'checks' | 'reviewer' | 'critic' | 'qa' | 'artist' | 'auditor' | 'performance_reviewer' | 'foreman';
export type StaffStatus = 'working' | 'done' | 'failed' | 'stopped';
export type StaffLineKind = 'say' | 'tool' | 'output' | 'test' | 'status' | 'verdict';

export interface StaffMember {
  id: string;
  role: StaffRole;
  model: string;
  issue: number;
  title: string;
  round: number;
  status: StaffStatus;
  startedAt: number;
  endedAt: number | null;
  lastActivityAt: number;
  turns: number;
  tokens: { input: number; output: number };
  lastLine: string | null;
  outcome: string | null;
}

export interface StaffView {
  working: StaffMember[];
  recent: StaffMember[];
}

export interface StaffLine {
  id: number;
  at: number;
  kind: StaffLineKind;
  text: string;
}

export interface StaffDetail {
  member: StaffMember;
  lines: StaffLine[];
}

/** What a running agent records into its session. Tests pass a fake. */
export interface StaffRecorder {
  line(kind: StaffLineKind, text: string): void;
  /** Totals so far (not increments). */
  progress(update: { turns?: number; tokens?: { input: number; output: number } }): void;
  /** Close the session; later calls are ignored, so a caller can end it as a fallback. */
  end(status: Exclude<StaffStatus, 'working'>, outcome: string): void;
}

export interface StaffStart {
  issue: number;
  title: string;
  role: StaffRole;
  model: string;
  round?: number;
}

/** Starts sessions; {@link StaffLog} in production, a fake in tests. */
export interface StaffStarter {
  start(info: StaffStart): StaffRecorder;
}

/** Longest line text kept; longer is cut with "…". */
export const MAX_LINE_TEXT = 4000;
/** Lines kept per session (oldest dropped), so a long session cannot grow the board without bound. */
export const MAX_SESSION_LINES = 2000;
/** Lines returned by one detail call; the view pages with the `after` cursor. */
export const MAX_DETAIL_LINES = 500;
/** Ended sessions in the view. */
export const MAX_RECENT = 30;
/** Ended sessions older than this are pruned when the run process starts. */
export const STAFF_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_LAST_LINE = 160;

/**
 * AUTOINCREMENT so line ids never repeat after old lines are dropped: the view's `after`
 * cursor relies on ids only going up.
 */
export const STAFF_SCHEMA = `
CREATE TABLE IF NOT EXISTS staff_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  model TEXT NOT NULL,
  issue INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  round INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'working',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  last_activity_at INTEGER NOT NULL,
  turns INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  last_line TEXT,
  outcome TEXT
);
CREATE INDEX IF NOT EXISTS staff_sessions_status ON staff_sessions (status, ended_at);
CREATE TABLE IF NOT EXISTS staff_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS staff_lines_session ON staff_lines (session, id);
`;

interface SessionRow {
  id: number;
  role: StaffRole;
  model: string;
  issue: number;
  title: string;
  round: number;
  status: StaffStatus;
  started_at: number;
  ended_at: number | null;
  last_activity_at: number;
  turns: number;
  tokens_in: number;
  tokens_out: number;
  last_line: string | null;
  outcome: string | null;
}

function toMember(row: SessionRow): StaffMember {
  return {
    id: `s-${row.id}`,
    role: row.role,
    model: row.model,
    issue: row.issue,
    title: row.title,
    round: row.round,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    lastActivityAt: row.last_activity_at,
    turns: row.turns,
    tokens: { input: row.tokens_in, output: row.tokens_out },
    lastLine: row.last_line,
    outcome: row.outcome,
  };
}

/** Cut text to {@link MAX_LINE_TEXT} characters, marking the cut. */
export function capLineText(text: string): string {
  return text.length > MAX_LINE_TEXT ? `${text.slice(0, MAX_LINE_TEXT - 1)}…` : text;
}

/** The first non-empty line, at most 160 characters: what the staff card shows. */
export function summaryLine(text: string): string {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? '';
  return first.length > MAX_LAST_LINE ? `${first.slice(0, MAX_LAST_LINE - 1)}…` : first;
}

export interface StaffLogOptions {
  /** The board's database (`LocalBoard.database`), already in WAL mode with a busy timeout. */
  db: DatabaseSync;
  now?: () => number;
}

/** The staff tables on the board database. */
export class StaffLog implements StaffStarter {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(options: StaffLogOptions) {
    this.db = options.db;
    this.now = options.now ?? Date.now;
    this.db.exec(STAFF_SCHEMA);
  }

  /**
   * At `genesis run` start: sessions still 'working' were left by a process that died, so
   * mark them stopped (or they would show as working forever), and prune sessions that
   * ended more than three days ago with their lines.
   */
  markAbandoned(): void {
    const now = this.now();
    const abandoned = this.db.prepare("SELECT id FROM staff_sessions WHERE status = 'working'").all() as Array<{ id: number }>;
    for (const { id } of abandoned) {
      this.insertLine(id, 'status', 'Genesis restarted');
      this.db
        .prepare("UPDATE staff_sessions SET status = 'stopped', outcome = 'stopped', ended_at = ? WHERE id = ?")
        .run(now, id);
    }
    const cutoff = now - STAFF_RETENTION_MS;
    this.db
      .prepare('DELETE FROM staff_lines WHERE session IN (SELECT id FROM staff_sessions WHERE ended_at IS NOT NULL AND ended_at < ?)')
      .run(cutoff);
    this.db.prepare('DELETE FROM staff_sessions WHERE ended_at IS NOT NULL AND ended_at < ?').run(cutoff);
  }

  start(info: StaffStart): StaffRecorder {
    const now = this.now();
    let id: number | undefined;
    try {
      const result = this.db
        .prepare(
          'INSERT INTO staff_sessions (role, model, issue, title, round, started_at, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(info.role, info.model, info.issue, info.title, info.round ?? 1, now, now);
      id = Number(result.lastInsertRowid);
    } catch (error) {
      warn(error);
    }
    let lines = 0;
    let ended = false;
    const safely = (fn: (sessionId: number) => void): void => {
      if (id === undefined || ended) return;
      try {
        fn(id);
      } catch (error) {
        warn(error);
      }
    };
    return {
      line: (kind, text) =>
        safely((sessionId) => {
          this.insertLine(sessionId, kind, text);
          lines += 1;
          if (lines > MAX_SESSION_LINES) {
            this.db
              .prepare(
                'DELETE FROM staff_lines WHERE session = ? AND id <= (SELECT id FROM staff_lines WHERE session = ? ORDER BY id DESC LIMIT 1 OFFSET ?)',
              )
              .run(sessionId, sessionId, MAX_SESSION_LINES);
            lines = MAX_SESSION_LINES;
          }
        }),
      progress: (update) =>
        safely((sessionId) => {
          if (update.turns !== undefined) this.db.prepare('UPDATE staff_sessions SET turns = ? WHERE id = ?').run(update.turns, sessionId);
          if (update.tokens) {
            this.db
              .prepare('UPDATE staff_sessions SET tokens_in = ?, tokens_out = ? WHERE id = ?')
              .run(update.tokens.input, update.tokens.output, sessionId);
          }
        }),
      end: (status, outcome) =>
        safely((sessionId) => {
          ended = true;
          this.db
            .prepare('UPDATE staff_sessions SET status = ?, outcome = ?, ended_at = ? WHERE id = ?')
            .run(status, outcome, this.now(), sessionId);
        }),
    };
  }

  /** Working sessions oldest first; ended sessions newest first, at most 30. */
  view(): StaffView {
    const working = this.db
      .prepare("SELECT * FROM staff_sessions WHERE status = 'working' ORDER BY started_at, id")
      .all() as unknown as SessionRow[];
    const recent = this.db
      .prepare("SELECT * FROM staff_sessions WHERE status != 'working' ORDER BY ended_at DESC, id DESC LIMIT ?")
      .all(MAX_RECENT) as unknown as SessionRow[];
    return { working: working.map(toMember), recent: recent.map(toMember) };
  }

  /** Sessions that ended in [since, until), oldest first. */
  endedSince(since: number, until: number): StaffMember[] {
    const rows = this.db
      .prepare('SELECT * FROM staff_sessions WHERE ended_at >= ? AND ended_at < ? ORDER BY ended_at, id')
      .all(since, until) as unknown as SessionRow[];
    return rows.map(toMember);
  }

  /** One session with its lines after the `after` cursor (all when absent), oldest first, at most 500. */
  detail(id: string, after?: number): StaffDetail | undefined {
    const match = /^s-(\d+)$/.exec(id);
    if (!match) return undefined;
    const sessionId = Number(match[1]);
    const row = this.db.prepare('SELECT * FROM staff_sessions WHERE id = ?').get(sessionId) as SessionRow | undefined;
    if (!row) return undefined;
    const lines = this.db
      .prepare('SELECT id, at, kind, text FROM staff_lines WHERE session = ? AND id > ? ORDER BY id LIMIT ?')
      .all(sessionId, after ?? 0, MAX_DETAIL_LINES) as unknown as StaffLine[];
    return { member: toMember(row), lines: lines.map((l) => ({ id: l.id, at: l.at, kind: l.kind, text: l.text })) };
  }

  /** How many times this session's full check failed ("Tests failed" test lines). */
  failedChecks(id: string): number {
    const match = /^s-(\d+)$/.exec(id);
    if (!match) return 0;
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM staff_lines WHERE session = ? AND kind = 'test' AND text LIKE 'Tests failed%'")
      .get(Number(match[1])) as { n: number };
    return row.n;
  }

  /** When the ticket's last agent session ended; undefined when none has. */
  lastEndedAt(issue: number): number | undefined {
    const row = this.db.prepare('SELECT MAX(ended_at) AS at FROM staff_sessions WHERE issue = ?').get(issue) as { at: number | null };
    return row.at ?? undefined;
  }

  private insertLine(sessionId: number, kind: StaffLineKind, text: string): void {
    const now = this.now();
    const capped = capLineText(text);
    this.db.prepare('INSERT INTO staff_lines (session, at, kind, text) VALUES (?, ?, ?, ?)').run(sessionId, now, kind, capped);
    this.db
      .prepare('UPDATE staff_sessions SET last_activity_at = ?, last_line = ? WHERE id = ?')
      .run(now, summaryLine(capped), sessionId);
  }
}

function warn(error: unknown): void {
  console.warn(`Staff log: ${error instanceof Error ? error.message : String(error)}`);
}

/** A recorder that drops everything, for callers that have no staff log. */
export const NO_STAFF: StaffRecorder = { line: () => {}, progress: () => {}, end: () => {} };

/** The verdict line: "Approved", "Rejected" or "Split", then the notes as "- note" lines. */
export function verdictText(verdict: 'approve' | 'reject' | 'split', notes: string[]): string {
  return [verdict === 'approve' ? 'Approved' : verdict === 'split' ? 'Split' : 'Rejected', ...notes.map((n) => `- ${n}`)].join('\n');
}

export { staffLinesFromAgentMessage } from './agentLines.js';
