/**
 * Lunch break record: one row per break in the `lunch_breaks` table of the board database, so
 * `genesis check` can show whether restarts succeed or roll back. The store owns its table.
 */
import { DatabaseSync } from 'node:sqlite';

export type LunchTrigger = 'ceo' | 'owner';
export type LunchOutcome = 'restarted' | 'rolled-back' | 'aborted';

export interface LunchBreakRecord {
  id: number;
  startedAt: number;
  endedAt: number | null;
  trigger: LunchTrigger;
  outcome: LunchOutcome | null;
}

export class LunchBreakStore {
  private readonly db: DatabaseSync;

  /** @param dbPath board database file; ':memory:' in tests */
  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS lunch_breaks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        trigger TEXT NOT NULL CHECK (trigger IN ('ceo', 'owner')),
        outcome TEXT CHECK (outcome IN ('restarted', 'rolled-back', 'aborted'))
      )`,
    );
  }

  /** Opens a record for a break that just started; its outcome stays empty while it is in progress. */
  start(at: number, trigger: LunchTrigger): number {
    const result = this.db.prepare('INSERT INTO lunch_breaks (started_at, trigger) VALUES (?, ?)').run(at, trigger);
    return Number(result.lastInsertRowid);
  }

  /** Closes a record. A later call replaces the outcome (a rollback marked after the back notice). */
  finish(id: number, at: number, outcome: LunchOutcome): void {
    this.db.prepare('UPDATE lunch_breaks SET ended_at = ?, outcome = ? WHERE id = ?').run(at, outcome, id);
  }

  list(): LunchBreakRecord[] {
    const rows = this.db.prepare('SELECT id, started_at, ended_at, trigger, outcome FROM lunch_breaks ORDER BY id').all() as Array<{
      id: number;
      started_at: number;
      ended_at: number | null;
      trigger: LunchTrigger;
      outcome: LunchOutcome | null;
    }>;
    return rows.map((r) => ({ id: r.id, startedAt: r.started_at, endedAt: r.ended_at, trigger: r.trigger, outcome: r.outcome }));
  }

  close(): void {
    this.db.close();
  }
}
