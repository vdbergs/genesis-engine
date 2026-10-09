/**
 * What the owner does to the board, from `genesis board` or the web view's Board panel:
 * add a ticket, move one between Ideas, Backlog and Parked, or reject it. Plus the board
 * as the web view shows it (`boardView`). One place, so the CLI and the server agree.
 */

import { GitHubNotFoundError, GitHubValidationError } from '../github/types.js';
import { boardColumn, IDEA_LABEL, type BoardColumn, type BoardItem, type Flight, type LocalBoard } from './index.js';
import { isGated, parkedMessage } from '../greybox/index.js';

/** Where the owner can move a ticket. */
export const MOVE_TARGETS = ['ideas', 'backlog', 'parked', 'rejected'] as const;
export type MoveTarget = (typeof MOVE_TARGETS)[number];

export function isMoveTarget(value: unknown): value is MoveTarget {
  return typeof value === 'string' && (MOVE_TARGETS as readonly string[]).includes(value);
}

/** A column the board shows (closed-unmerged and archived tickets are not on it). */
export type ShownColumn = Exclude<BoardColumn, 'closed' | 'archived'>;

/** The columns the board shows, in order. */
export const BOARD_COLUMNS: ShownColumn[] = [
  'ideas',
  'backlog',
  'planning',
  'plan-review',
  'in-progress',
  'review',
  'critic-review',
  'qa',
  'needs-you',
  'parked',
  'shipped',
  'warehouse',
  'github-sync',
];

const COLUMN_TITLES: Record<Exclude<BoardColumn, 'closed'>, string> = {
  archived: 'Archive',
  ideas: 'Ideas',
  backlog: 'Backlog',
  planning: 'Planning',
  'plan-review': 'Planning review',
  'in-progress': 'In progress',
  review: 'Review',
  'critic-review': 'Critic review',
  qa: 'QA',
  'needs-you': 'Needs you',
  parked: 'Parked',
  shipped: 'Shipped',
  warehouse: 'Warehouse',
  'github-sync': 'GitHub sync',
};

/** An open ticket for a model's context: number, title and the column it is in, e.g. `#241 Local models [In progress]`. */
export function ticketLine(issue: Pick<BoardItem, 'number' | 'title' | 'labels' | 'state'>): string {
  const column = boardColumn({ ...issue, shippedFlight: null });
  return `#${issue.number} ${issue.title} [${column === 'closed' ? 'Closed' : COLUMN_TITLES[column]}]`;
}

/** Add a ticket from the owner: to Ideas with `idea`, else to the Backlog. */
export function addOwnerTicket(board: LocalBoard, options: { title: string; body?: string; idea?: boolean }): BoardItem {
  return board.addTicket({
    title: options.title.trim(),
    body: options.body ?? '',
    labels: options.idea ? [IDEA_LABEL] : [],
    source: 'owner',
  });
}

/**
 * Move a ticket to Ideas, Backlog or Parked, or reject it (closed with a note). Returns the
 * column it is in now. Throws GitHubNotFoundError for an unknown ticket (or a pull request)
 * and GitHubValidationError for an unknown target. Without the greybox sign-off, a
 * painterly or final-art ticket stays Parked (GitHubValidationError); it can still be rejected.
 */
export function moveTicket(board: LocalBoard, number: number, to: string, greybox: { signedOff: boolean }): BoardColumn {
  if (!isMoveTarget(to)) throw new GitHubValidationError('move to ideas, backlog, parked or rejected');
  const t = board.get(number);
  if (!t || t.kind !== 'issue') throw new GitHubNotFoundError(`#${number} is not on the board`);
  if (!greybox.signedOff && isGated(t.labels) && boardColumn(t) === 'parked' && (to === 'ideas' || to === 'backlog')) {
    throw new GitHubValidationError(parkedMessage(number));
  }
  const without = (labels: string[]): string[] => t.labels.filter((l) => !labels.includes(l));
  switch (to) {
    case 'ideas':
      board.setLabels(number, [...without(['needs-you', 'genesis:parked', 'genesis:signoff-wait']), IDEA_LABEL]);
      break;
    case 'backlog':
      board.setLabels(number, without([IDEA_LABEL, 'needs-you', 'genesis:parked', 'genesis:signoff-wait']));
      board.setState(number, 'open');
      board.clearCooldown(number);
      break;
    case 'parked':
      board.setLabels(number, [...without([]), 'needs-you', 'genesis:parked']);
      break;
    case 'rejected':
      board.setState(number, 'closed');
      board.addComment(number, 'owner', 'Rejected.');
      break;
  }
  return boardColumn(board.get(number)!);
}

export interface BoardCard {
  number: number;
  title: string;
  labels: string[];
  column: BoardColumn;
  updatedAt: number;
  source: string;
  /** Epoch ms the failure cooldown ends, while the ticket is held back by one. */
  coolingUntil?: number;
}

/** Why a ticket is held back: "cooling down after a failure until HH:MM" (local time). */
export function coolingText(until: number): string {
  const d = new Date(until);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `cooling down after a failure until ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface BoardView {
  columns: Array<{ id: ShownColumn; title: string; items: BoardCard[] }>;
  /** Tickets merged locally and not on GitHub yet (Shipped plus Warehouse): the crates waiting for the plane. */
  warehouse: number;
  /** Shipped tickets not yet loaded on a flight: the crates the next plane carries. */
  pendingCrates: number;
  /** Epoch ms of the next flight, or null when none is scheduled. */
  nextDeparture: number | null;
  flightMinutes: number | null;
  /** Every archived ticket: the archive building's count. */
  archived: number;
  /** The last few archive sweeps that archived tickets, oldest first: the boxes a truck delivers. */
  archiveSweeps: Array<{ at: number; tickets: number[] }>;
  /** The last few flights, newest first. */
  flights: Array<({ kind: 'flight' } & Pick<Flight, 'id' | 'status' | 'items' | 'finishedAt' | 'message'>) | { kind: 'skipped'; count: number }>;
}

const ARCHIVE_SWEEPS_SHOWN = 10;

/** The `archived` events grouped by timestamp (one sweep stamps them alike), oldest first, last few only. */
function archiveSweeps(board: LocalBoard): BoardView['archiveSweeps'] {
  const sweeps: BoardView['archiveSweeps'] = [];
  for (const e of board.listEvents()) {
    if (e.kind !== 'archived') continue;
    const last = sweeps[sweeps.length - 1];
    if (last && last.at === e.at) last.tickets.push(e.number);
    else sweeps.push({ at: e.at, tickets: [e.number] });
  }
  return sweeps.slice(-ARCHIVE_SWEEPS_SHOWN);
}

/** The board for the web view: tickets by column (only the latest in GitHub sync), the waiting count and flights. */
export function boardView(board: LocalBoard, options: { flightMinutes?: number | null; shippedLimit?: number; flightLimit?: number; now?: () => number } = {}): BoardView {
  const shippedLimit = options.shippedLimit ?? 20;
  const byColumn = new Map<BoardColumn, BoardCard[]>();
  const nowMs = (options.now ?? Date.now)();
  const cooling = new Map(board.cooldowns().filter((c) => c.until > nowMs).map((c) => [c.number, c.until]));
  for (const t of board.list('issue')) {
    const column = boardColumn(t);
    const cards = byColumn.get(column) ?? [];
    const coolingUntil = t.state === 'open' ? cooling.get(t.number) : undefined;
    cards.push({
      number: t.number,
      title: t.title,
      labels: t.labels,
      column,
      updatedAt: t.updatedAt,
      source: t.source,
      ...(coolingUntil !== undefined ? { coolingUntil } : {}),
    });
    byColumn.set(column, cards);
  }
  const columns = BOARD_COLUMNS.map((id) => {
    let items = byColumn.get(id) ?? [];
    if (id === 'github-sync') items = [...items].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, shippedLimit);
    return { id, title: COLUMN_TITLES[id], items };
  });
  const skipped = board.skippedFlights() + board.legacyEmptyFlights();
  return {
    columns,
    warehouse: (byColumn.get('shipped')?.length ?? 0) + (byColumn.get('warehouse')?.length ?? 0),
    pendingCrates: byColumn.get('shipped')?.length ?? 0,
    nextDeparture: board.nextDeparture(),
    flightMinutes: options.flightMinutes ?? null,
    archived: board.listArchive().length,
    archiveSweeps: archiveSweeps(board),
    flights: [
      ...(skipped > 0 ? [{ kind: 'skipped' as const, count: skipped }] : []),
      ...board.flights(options.flightLimit ?? 5).map((f) => ({
        kind: 'flight' as const,
        id: f.id,
        status: f.status,
        items: f.items,
        finishedAt: f.finishedAt,
        message: f.message,
      })),
    ],
  };
}

/** Archived tickets, most recently archived first; `query` is a ticket number (`#12` or `12`) or part of a title. */
export function archiveView(board: LocalBoard, query = ''): BoardCard[] {
  const q = query.trim().toLowerCase();
  const number = /^#?(\d+)$/.exec(q);
  return board
    .listArchive()
    .filter((t) => q === '' || (number ? t.number === Number(number[1]) : t.title.toLowerCase().includes(q)))
    .map((t) => ({ number: t.number, title: t.title, labels: t.labels, column: 'archived' as const, updatedAt: t.updatedAt, source: t.source }));
}

/** Longest title and details the web view accepts for a new ticket. */
export const MAX_TICKET_TITLE_LENGTH = 200;
export const MAX_TICKET_BODY_LENGTH = 10_000;

export interface TicketDetail extends BoardCard {
  body: string;
  state: 'open' | 'closed';
  createdAt: number;
  /** Reviewer, critic and plan-reviewer notes, oldest first. */
  comments: Array<{ id: number; author: string; body: string; createdAt: number }>;
}

/** One ticket with its comments, or undefined when there is no such ticket (pull requests are not tickets). */
export function ticketDetail(board: LocalBoard, number: number): TicketDetail | undefined {
  const t = board.get(number);
  if (!t || t.kind !== 'issue') return undefined;
  return {
    number: t.number,
    title: t.title,
    labels: t.labels,
    column: boardColumn(t),
    updatedAt: t.updatedAt,
    source: t.source,
    body: t.body,
    state: t.state,
    createdAt: t.createdAt,
    comments: board.comments(number).map((c) => ({ id: c.id, author: c.author, body: c.body, createdAt: c.createdAt })),
  };
}
