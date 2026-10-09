import { DEFAULT_SERVER, type ApiOptions } from './api';

/** The board's columns, in order (see `boardColumn` in src/board/index.ts). */
export type BoardColumnId =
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
  | 'github-sync';

/** A ticket card, as `GET /api/board` lists it. */
export interface BoardCard {
  number: number;
  title: string;
  labels: string[];
  column: BoardColumnId | 'archived' | 'closed';
  /** Epoch ms. */
  updatedAt: number;
  /** 'owner', 'ceo', 'genesis' or 'github#123'. */
  source: string;
  /** Epoch ms the failure cooldown ends, while the ticket is held back by one. */
  coolingUntil?: number;
}

export type BoardFlight =
  | {
      kind: 'flight';
      id: number;
      status: 'boarding' | 'shipped' | 'grounded';
      items: number[];
      finishedAt: number | null;
      message: string;
    }
  // The slots that had nothing to ship, as one count.
  | { kind: 'skipped'; count: number };

export interface BoardData {
  columns: Array<{ id: BoardColumnId; title: string; items: BoardCard[] }>;
  /** Tickets merged locally and not on GitHub yet (Shipped plus Warehouse). */
  warehouse: number;
  /** Epoch ms of the next flight, or null when none is scheduled. */
  nextDeparture: number | null;
  flightMinutes: number | null;
  /** Every archived ticket: the archive building's count. */
  archived?: number;
  /** The last few archive sweeps that archived tickets, oldest first. */
  archiveSweeps?: Array<{ at: number; tickets: number[] }>;
  /** Newest first. */
  flights: BoardFlight[];
}

export interface BoardComment {
  id: number;
  author: string;
  body: string;
  createdAt: number;
}

/** One ticket with its comments (the reviewer, critic and plan-reviewer notes). */
export interface BoardTicket extends BoardCard {
  body: string;
  state: 'open' | 'closed';
  createdAt: number;
  comments: BoardComment[];
}

export type BoardMoveTarget = 'ideas' | 'backlog' | 'parked' | 'rejected';

export interface AddTicketRequest {
  title: string;
  body?: string;
  /** True adds it to Ideas (the run loop leaves it alone), else to the Backlog. */
  idea?: boolean;
}

/** The server's verdict on an add or a move. */
export type BoardOutcome = { ok: true; ticket: BoardTicket } | { ok: false; error: string };

/** What the Board panel needs from a backend: the real server or the fixture. */
export interface BoardApi {
  board(): Promise<BoardData>;
  ticket(number: number): Promise<BoardTicket>;
  /** Resolve with the server's verdict, including a refusal; reject only if it cannot be reached. */
  add(request: AddTicketRequest): Promise<BoardOutcome>;
  move(number: number, to: BoardMoveTarget): Promise<BoardOutcome>;
  /** Archived tickets, newest first; `query` is a ticket number or part of a title. Read-only. */
  archive(query?: string): Promise<BoardCard[]>;
}

/** Typed client for `/api/board` on `genesis serve`. */
export class ServerBoardApi implements BoardApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_SERVER).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
  }

  async board(): Promise<BoardData> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/board`);
    if (res.status === 404) throw new Error('This server has no local board (tracker: local)');
    if (!res.ok) throw new Error(`board failed: HTTP ${res.status}`);
    return (await res.json()) as BoardData;
  }

  async ticket(number: number): Promise<BoardTicket> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/board/${number}`);
    if (!res.ok) throw new Error(res.status === 404 ? `#${number} is not on the board` : `ticket failed: HTTP ${res.status}`);
    return (await res.json()) as BoardTicket;
  }

  async archive(query = ''): Promise<BoardCard[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/board/archive?q=${encodeURIComponent(query)}`);
    if (!res.ok) throw new Error(`archive failed: HTTP ${res.status}`);
    return ((await res.json()) as { items: BoardCard[] }).items;
  }

  add(request: AddTicketRequest): Promise<BoardOutcome> {
    return this.post({ action: 'add', ...request });
  }

  move(number: number, to: BoardMoveTarget): Promise<BoardOutcome> {
    return this.post({ action: 'move', number, to });
  }

  private async post(payload: unknown): Promise<BoardOutcome> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/board`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; ticket?: BoardTicket; error?: unknown } | null;
    if (!res.ok || !body?.ok || !body.ticket) {
      return { ok: false, error: typeof body?.error === 'string' ? body.error : `The board did not answer (HTTP ${res.status})` };
    }
    return { ok: true, ticket: body.ticket };
  }
}

const COLUMN_TITLES: Record<BoardColumnId, string> = {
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

export const BOARD_COLUMN_IDS = Object.keys(COLUMN_TITLES) as BoardColumnId[];

/** Where a ticket sits, from its state and labels (mirrors `boardColumn` on the server). */
function columnOf(t: Pick<BoardTicket, 'state' | 'labels'>, flight: 'ground' | 'loaded' | 'synced'): BoardCard['column'] {
  const has = (l: string): boolean => t.labels.includes(l);
  if (t.state === 'closed') {
    if (!has('genesis:merged')) return 'closed';
    return flight === 'synced' ? 'github-sync' : flight === 'loaded' ? 'warehouse' : 'shipped';
  }
  if (has('genesis:parked')) return 'parked';
  if (has('genesis:signoff-wait')) return 'qa';
  if (has('needs-you')) return 'needs-you';
  if (has('genesis:qa')) return 'qa';
  if (has('genesis:critic') || has('genesis:approved')) return 'critic-review';
  if (has('genesis:review')) return 'review';
  if (has('genesis:working')) return 'in-progress';
  if (has('genesis:plan-review')) return 'plan-review';
  if (has('genesis:planning')) return 'planning';
  if (has('idea')) return 'ideas';
  return 'backlog';
}

/** Fixture mode: a board kept in memory, so the panel can be tried with no server. */
export class FixtureBoardApi implements BoardApi {
  private readonly tickets: BoardTicket[];
  /** Pushed to GitHub by a flight (GitHub sync), and on the plane right now (Warehouse). */
  private readonly synced = new Set<number>([201, 202]);
  private readonly loaded = new Set<number>([220]);
  /** On GitHub long enough to be archived. */
  private readonly archived = new Set<number>([195, 196]);
  private readonly nextDeparture: number;
  private readonly flights: BoardFlight[];

  constructor(now: number = Date.now()) {
    const min = 60_000;
    const t = (number: number, title: string, labels: string[], extra: Partial<BoardTicket> = {}): BoardTicket => ({
      number,
      title,
      labels,
      column: 'backlog',
      updatedAt: now - number * min,
      source: 'genesis',
      body: '',
      state: 'open',
      createdAt: now - number * 10 * min,
      comments: [],
      ...extra,
    });
    this.tickets = [
      t(240, 'Night shift: run overnight when the weekly budget allows', ['idea'], { source: 'owner', body: 'Only when the weekly limit has room.' }),
      t(239, 'Ollama routing for chores', ['idea', 'ceo'], { source: 'ceo' }),
      t(236, 'Gauge reads 110% after a raise', ['bug'], { body: 'The weekly gauge overflows after the owner raises the limit.' }),
      t(235, 'Docs: the local-first workflow', ['docs']),
      t(234, 'Laya: quick decisions for triage', ['genesis:planning', 'local-models']),
      t(232, 'Planner: room to finish the plan', ['genesis:plan-review']),
      t(233, 'Board panel in the web view', ['genesis:working', 'client'], {
        body: 'Columns as lanes, a detail view with the critic notes, owner actions.',
        comments: [
          { id: 1, author: 'plan-reviewer', body: '**Plan approved.** Keep the server routes behind the same origin rules.', createdAt: now - 50 * min },
        ],
      }),
      t(231, 'CI: time the test step out', ['genesis:review'], {
        body: 'A hung test keeps CI busy for six hours.',
        comments: [
          { id: 2, author: 'reviewer', body: 'Looks right. The timeout matches the slowest run.', createdAt: now - 30 * min },
          { id: 3, author: 'critic', body: '- Add a test for the timeout\n- Log what kept the run alive', createdAt: now - 20 * min },
        ],
      }),
      t(229, 'Headroom: fail closed when the proxy is down', ['genesis:critic', 'headroom'], {
        comments: [{ id: 5, author: 'reviewer', body: 'Approved. The pause path is covered.', createdAt: now - 10 * min }],
      }),
      t(226, 'Staff: a QA card', ['genesis:qa', 'client']),
      t(227, 'CEO: skip work already done', ['genesis:approved', 'ceo']),
      t(228, 'Headroom shaper trial', ['needs-you'], {
        comments: [{ id: 4, author: 'genesis', body: 'Three attempts failed; the owner decides.', createdAt: now - 90 * min }],
      }),
      t(225, 'Painterly pass on the factory', ['needs-you', 'genesis:parked']),
      t(196, 'Docs: the greybox palette', ['genesis:merged'], { state: 'closed' }),
      t(195, 'Config: claim timeout', ['genesis:merged'], { state: 'closed' }),
      t(222, 'Asset manifest and loader', ['genesis:merged'], { state: 'closed' }),
      t(220, 'Switch-over: the factory runs itself', ['genesis:merged'], { state: 'closed' }),
      t(202, 'Roadmap: greybox first', ['genesis:merged'], { state: 'closed' }),
      t(201, 'Config: shaper off', ['genesis:merged'], { state: 'closed' }),
    ];
    this.nextDeparture = now + 12 * min + 34_000;
    this.flights = [{ kind: 'flight', id: 7, status: 'shipped', items: [201, 202], finishedAt: now - 18 * min, message: 'Shipped 2 ticket(s) to origin/main' }];
    for (const ticket of this.tickets) ticket.column = this.archived.has(ticket.number) ? 'archived' : columnOf(ticket, this.flightOf(ticket.number));
  }

  private flightOf(number: number): 'ground' | 'loaded' | 'synced' {
    return this.synced.has(number) ? 'synced' : this.loaded.has(number) ? 'loaded' : 'ground';
  }

  board(): Promise<BoardData> {
    const columns = BOARD_COLUMN_IDS.map((id) => ({
      id,
      title: COLUMN_TITLES[id],
      items: this.tickets
        .filter((t) => t.column === id)
        .map(({ number, title, labels, column, updatedAt, source }) => ({ number, title, labels: [...labels], column, updatedAt, source })),
    }));
    return Promise.resolve({
      columns,
      warehouse: columns.filter((c) => c.id === 'shipped' || c.id === 'warehouse').reduce((n, c) => n + c.items.length, 0),
      nextDeparture: this.nextDeparture,
      flightMinutes: 30,
      archived: this.archived.size,
      archiveSweeps: [],
      flights: structuredClone(this.flights),
    });
  }

  ticket(number: number): Promise<BoardTicket> {
    const t = this.tickets.find((x) => x.number === number);
    return t ? Promise.resolve(structuredClone(t)) : Promise.reject(new Error(`#${number} is not on the board`));
  }

  add(request: AddTicketRequest): Promise<BoardOutcome> {
    const title = request.title.trim();
    if (!title) return Promise.resolve({ ok: false, error: 'title is required' });
    const now = Date.now();
    const ticket: BoardTicket = {
      number: Math.max(...this.tickets.map((t) => t.number)) + 1,
      title,
      labels: request.idea ? ['idea'] : [],
      column: request.idea ? 'ideas' : 'backlog',
      updatedAt: now,
      source: 'owner',
      body: request.body?.trim() ?? '',
      state: 'open',
      createdAt: now,
      comments: [],
    };
    this.tickets.unshift(ticket);
    return Promise.resolve({ ok: true, ticket: structuredClone(ticket) });
  }

  archive(query = ''): Promise<BoardCard[]> {
    const q = query.trim().toLowerCase();
    const wanted = /^#?(\d+)$/.exec(q);
    return Promise.resolve(
      this.tickets
        .filter((t) => t.column === 'archived')
        .filter((t) => q === '' || (wanted ? t.number === Number(wanted[1]) : t.title.toLowerCase().includes(q)))
        .map(({ number, title, labels, column, updatedAt, source }) => ({ number, title, labels: [...labels], column, updatedAt, source })),
    );
  }

  move(number: number, to: BoardMoveTarget): Promise<BoardOutcome> {
    const t = this.tickets.find((x) => x.number === number);
    if (!t) return Promise.resolve({ ok: false, error: `#${number} is not on the board` });
    const without = (labels: string[]): string[] => t.labels.filter((l) => !labels.includes(l));
    if (to === 'ideas') t.labels = [...without(['needs-you', 'genesis:parked', 'idea']), 'idea'];
    else if (to === 'backlog') {
      t.labels = without(['idea', 'needs-you', 'genesis:parked']);
      t.state = 'open';
    } else if (to === 'parked') t.labels = [...without(['needs-you', 'genesis:parked']), 'needs-you', 'genesis:parked'];
    else {
      t.state = 'closed';
      t.comments.push({ id: Date.now(), author: 'owner', body: 'Rejected.', createdAt: Date.now() });
    }
    t.updatedAt = Date.now();
    t.column = columnOf(t, this.flightOf(t.number));
    return Promise.resolve({ ok: true, ticket: structuredClone(t) });
  }
}
