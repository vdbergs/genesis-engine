/**
 * Lunch state: what the CEO told the owner before a lunch break, kept in `.state/lunch.json`
 * so the process that starts after the restart can say what went live (or that it rolled back).
 * `genesis run` writes it, the start script's `notice` step marks a rollback, and the new
 * `genesis run` reads it; the file is the only channel between them.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface LunchState {
  /** Epoch ms the break was announced. */
  startedAt: number;
  reason: string;
  /** Tickets whose changes were waiting for the restart. */
  tickets: number[];
  announcement: string;
  /** Set by the start script's notice step when the new build failed and the old one came back. */
  result?: 'rolled-back';
  failure?: string;
  /** Epoch ms the back-from-lunch message was posted. */
  backPostedAt?: number;
  /** Epoch ms the rollback message was posted. */
  rollbackPostedAt?: number;
  /** Row of this break in the lunch_breaks table, so the process after the restart can close it. */
  breakId?: number;
}

export class LunchStateStore {
  private readonly filePath: string;

  constructor(private readonly stateDir: string) {
    this.filePath = join(stateDir, 'lunch.json');
  }

  /** The stored state; a missing or malformed file reads as none. */
  read(): LunchState | null {
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<LunchState> | null;
      if (parsed && typeof parsed.startedAt === 'number' && typeof parsed.reason === 'string') {
        return { announcement: '', tickets: [], ...parsed } as LunchState;
      }
    } catch {
      // missing or unreadable: no lunch on record
    }
    return null;
  }

  write(state: LunchState): void {
    mkdirSync(this.stateDir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, this.filePath);
  }

  /** Forget the lunch (it was cancelled before the restart). */
  clear(): void {
    rmSync(this.filePath, { force: true });
  }

  /** Merge fields into the stored state; does nothing when there is none. */
  update(patch: Partial<LunchState>): void {
    const state = this.read();
    if (state) this.write({ ...state, ...patch });
  }

  /** The new build failed and the old one came back. Does nothing when no lunch is on record. */
  markRolledBack(failure: string): void {
    this.update({ result: 'rolled-back', failure });
  }
}
