/**
 * The tour's board: the fixture board plus two tickets that the tour's events move, so cars drive.
 * The town sends a car for every ticket that changes lanes between two board reads, so the board has to
 * follow the tour; this derives it from the store's events and never keeps state of its own.
 */
import { FixtureBoardApi, type BoardCard, type BoardColumnId, type BoardData } from '../data/board-api';
import type { WorldState, WorldStore } from '../data/store';

/** Waits at HQ until its issue starts, then drives HQ to the factory. */
export const STOP_SIGN_FIRST = 61;
/** Waits in the staff lot until its issue starts, then drives to the factory: its road meets the first car's at a stop sign. */
export const STOP_SIGN_SECOND = 62;

/** Fails and finishes in the tour's cooldown step; the board then shows it cooling in the backlog. */
export const COOLDOWN_ISSUE = 63;
/** The tour's line ticket: its review request leaves it waiting on the owner. */
const REVIEW_ISSUE = 50;
/** How long the failure cooldown lasts. */
export const COOLDOWN_MS = 30 * 60_000;

const START_LANE: Record<number, BoardColumnId> = { [STOP_SIGN_FIRST]: 'backlog', [STOP_SIGN_SECOND]: 'review' };

/** `base` with the tour's tickets in the lane the store's events have brought them to. */
export function tourBoard(state: WorldState, base: BoardData, now: number = Date.now()): BoardData {
  const started = new Set(state.events.flatMap((e) => (e.kind === 'issue_started' ? [e.issue] : [])));
  const cards = Object.keys(START_LANE).map((key): BoardCard & { column: BoardColumnId } => {
    const number = Number(key);
    const column = started.has(number) ? 'in-progress' : START_LANE[number]!;
    return { number, title: `Tour ticket #${number}`, labels: [], column, updatedAt: 0, source: 'genesis' };
  });
  // Events are newest first: the latest one for the cooldown ticket says whether it runs or has failed.
  const latest = state.events.find(
    (e) => (e.kind === 'issue_started' || e.kind === 'issue_finished') && e.issue === COOLDOWN_ISSUE,
  );
  if (latest) {
    const cooling = latest.kind === 'issue_finished';
    cards.push({
      number: COOLDOWN_ISSUE,
      title: `Tour ticket #${COOLDOWN_ISSUE}`,
      labels: [],
      column: cooling ? 'backlog' : 'in-progress',
      updatedAt: 0,
      source: 'genesis',
      ...(cooling && { coolingUntil: now + COOLDOWN_MS }),
    });
  }
  // The newest needs-you or finish for the tour's issue: a review request leaves its card waiting on the owner.
  const waiting = state.events.find((e) => (e.kind === 'needs_you' || e.kind === 'issue_finished') && e.issue === REVIEW_ISSUE);
  if (waiting?.kind === 'needs_you' && waiting.reason === 'owner-review') {
    cards.push({
      number: REVIEW_ISSUE,
      title: `Tour ticket #${REVIEW_ISSUE}`,
      labels: [],
      column: 'needs-you',
      updatedAt: 0,
      source: 'genesis',
    });
  }
  return {
    ...base,
    columns: base.columns.map((c) => ({ ...c, items: [...c.items, ...cards.filter((card) => card.column === c.id)] })),
  };
}

/** The fixture board with the tour's tickets on it; the owner actions stay the fixture's. */
export class TourBoardApi extends FixtureBoardApi {
  constructor(private readonly store: WorldStore) {
    super();
  }

  override async board(): Promise<BoardData> {
    return tourBoard(this.store.getState(), await super.board());
  }
}
