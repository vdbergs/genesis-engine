/**
 * Headroom savings ledger: one SQLite row per cloud model call that Headroom reported counts for
 * (tokens before and after compression), for `genesis headroom savings`.
 */

import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface LedgerRow {
  model: string;
  /** Issue number the call worked on; null when there was none. */
  ticket: number | null;
  /** Who made the call (engineer, reviewer...). */
  stage: string;
  tokensBefore: number;
  tokensAfter: number;
  saved: number;
  /** ISO time; the ledger sets it when left out. */
  createdAt?: string;
}

export interface LedgerSink {
  insert(row: LedgerRow): void;
}

interface LedgerDbRow {
  model: string;
  ticket: number | null;
  stage: string;
  tokens_before: number;
  tokens_after: number;
  saved: number;
  created_at: string;
}

export function defaultLedgerDbPath(): string {
  return join(homedir(), '.genesis', 'state', 'headroom-ledger.db');
}

export class HeadroomLedger implements LedgerSink {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS headroom_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model TEXT NOT NULL,
        ticket INTEGER,
        stage TEXT NOT NULL,
        tokens_before INTEGER NOT NULL,
        tokens_after INTEGER NOT NULL,
        saved INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
  }

  insert(row: LedgerRow): void {
    this.db
      .prepare(
        `INSERT INTO headroom_ledger (model, ticket, stage, tokens_before, tokens_after, saved, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.model,
        row.ticket,
        row.stage,
        row.tokensBefore,
        row.tokensAfter,
        row.saved,
        row.createdAt ?? new Date().toISOString(),
      );
  }

  rows(): LedgerRow[] {
    const found = this.db
      .prepare(
        `SELECT model, ticket, stage, tokens_before, tokens_after, saved, created_at FROM headroom_ledger ORDER BY id`,
      )
      .all() as unknown as LedgerDbRow[];
    return found.map((row) => ({
      model: row.model,
      ticket: row.ticket,
      stage: row.stage,
      tokensBefore: row.tokens_before,
      tokensAfter: row.tokens_after,
      saved: row.saved,
      createdAt: row.created_at,
    }));
  }

  close(): void {
    this.db.close();
  }
}

/** The ledger at `dbPath`, or undefined (with a warning) when it cannot be opened: the factory runs without it. */
export function openLedger(
  dbPath: string = defaultLedgerDbPath(),
  logger: { warn: (message: string) => void } = console,
): HeadroomLedger | undefined {
  try {
    return new HeadroomLedger(dbPath);
  } catch (error) {
    logger.warn(`Could not open the Headroom ledger: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}
