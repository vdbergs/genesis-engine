/**
 * A production line's stage: pure mapping from the board column and the staff sessions on its
 * ticket to the stage word its sign shows, kept apart from rendering so it can be unit-tested.
 */

import type { BoardData, StaffMember } from '../data';
import type { Factory } from '@world/types';
import { workerSlotId } from '@world/town-layout';

export type LineStage = 'Planning' | 'Plan review' | 'Building' | 'Tests' | 'Review' | 'Critic review' | 'QA' | 'Merging';

/** The ticket's own wording, apart from the board's column titles. Other columns have no stage. */
const COLUMN_STAGE: Record<string, LineStage> = {
  planning: 'Planning',
  'plan-review': 'Plan review',
  'in-progress': 'Building',
  review: 'Review',
  'critic-review': 'Critic review',
  qa: 'QA',
};

/** The stage a board column stands for, or null when a ticket there is not on a line. */
export function stageForColumn(column: string): LineStage | null {
  return COLUMN_STAGE[column] ?? null;
}

/** What one line holds: the ticket, and its stage (null: nothing to show, the line reads Idle). */
export interface LineState {
  issue: number | null;
  stage: LineStage | null;
  /** The worker round the ticket is on (null: not known, or the line is idle). */
  round: number | null;
  /** The ticket is on round {@link ROUND_WARN} or later: a slow one. */
  roundWarning: boolean;
  /** The Foreman found no activity on the ticket: the sign reads Stalled. */
  stalled?: boolean;
}

/** From this round on a line's badge is highlighted. */
export const ROUND_WARN = 3;

export const IDLE_LINE: LineState = { issue: null, stage: null, round: null, roundWarning: false };

/**
 * The stage of `ticket`: a test run (a `checks` session, or the worker saying it runs the full
 * tests) is Tests, a merge status line is Merging, otherwise its board column. A ticket the board
 * does not list (yet) is still being built.
 */
export function lineStage(ticket: number, board: BoardData | null, working: readonly StaffMember[]): LineStage | null {
  const sessions = working.filter((m) => m.issue === ticket && m.status === 'working');
  if (sessions.some((m) => m.role === 'checks' || /^Running the full tests/i.test(m.lastLine ?? ''))) return 'Tests';
  if (sessions.some((m) => /^Merging\b/i.test(m.lastLine ?? ''))) return 'Merging';
  const card = board?.columns.flatMap((c) => c.items).find((i) => i.number === ticket);
  return card ? stageForColumn(card.column) : 'Building';
}

/** The line state of every worker slot of `factories`, by slot id (the first worker's is the factory's own id). */
export function lineStates(
  factories: readonly Factory[],
  board: BoardData | null,
  working: readonly StaffMember[],
  stalled: readonly { factory: string; ticket: number }[] = [],
): Map<string, LineState> {
  const out = new Map<string, LineState>();
  for (const f of factories) {
    const workers = f.zones.flatMap((z) => z.agents).filter((a) => a.role === 'worker');
    workers.forEach((w, i) => {
      const issue = w.currentIssue ?? null;
      const stage = issue === null ? null : lineStage(issue, board, working);
      const round = stage ? (w.round ?? null) : null;
      out.set(
        i === 0 ? f.id : workerSlotId(f.id, w.id),
        stage
          ? {
              issue,
              stage,
              round,
              roundWarning: round !== null && round >= ROUND_WARN,
              ...(stalled.some((s) => s.factory === f.id && s.ticket === issue) && { stalled: true }),
            }
          : IDLE_LINE,
      );
    });
  }
  return out;
}
