/** GET/POST /api/board: the local board for the web view, origin rules and owner actions. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import { testConfig } from '../config/test-config.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { LocalBoard } from '../board/index.js';
import { MAX_TICKET_BODY_LENGTH } from '../board/owner.js';
import { GenesisServer } from './server.js';
import type { ServeDependencies } from './types.js';

const ORIGIN = 'http://127.0.0.1:5717';

describe('/api/board', () => {
  let dir: string;
  let port: number;
  let server: GenesisServer;
  let board: LocalBoard;

  const url = (path = ''): string => `http://127.0.0.1:${port}/api/board${path}`;
  const post = (body: unknown, headers: Record<string, string> = { Origin: ORIGIN }): Promise<Response> =>
    fetch(url(), { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  async function start(withBoard: boolean): Promise<void> {
    const config = testConfig();
    const deps: ServeDependencies = {
      config,
      factoryStore: new FactoryStore({ stateDir: dir }),
      eventLog: new EventLog({ stateDir: dir }),
      usageState: {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      },
      ladderConfig: { escalation: config.escalation, tiers: config.tiers, roles: config.roles, limits: config.limits } as LadderConfig,
      version: '0.1.0',
      eventPollMs: 0,
      ...(withBoard ? { board, flightMinutes: 30 } : {}),
    };
    for (let attempt = 0; ; attempt += 1) {
      port = 20000 + Math.floor(Math.random() * 40000);
      server = new GenesisServer({ port, hostname: '127.0.0.1' }, deps);
      try {
        await server.start();
        break;
      } catch (error) {
        if (attempt >= 5) throw error;
      }
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-board-endpoint-'));
    let clock = 1_000;
    board = new LocalBoard({ dbPath: ':memory:', repoRoot: dir, now: () => (clock += 1) });
  });

  afterEach(async () => {
    await server?.stop();
    board.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists archived tickets at /api/board/archive, filtered by q, and keeps them off the board', async () => {
    const ship = (title: string): number => {
      const t = board.addTicket({ title, labels: ['genesis:merged'], state: 'closed' });
      board.finishFlight(board.startFlight().id, { status: 'shipped', items: [t.number] });
      return t.number;
    };
    const first = ship('Config: claim timeout');
    const second = ship('Docs: the greybox palette');
    expect(board.sweepArchive(-1_000_000)).toEqual([first, second]);
    await start(true);

    const all = (await (await fetch(url('/archive'))).json()) as { items: Array<{ number: number; column: string }> };
    expect(all.items.map((i) => i.number).sort()).toEqual([first, second]);
    expect(all.items.every((i) => i.column === 'archived')).toBe(true);
    const found = (await (await fetch(url('/archive?q=palette'))).json()) as { items: Array<{ number: number }> };
    expect(found.items.map((i) => i.number)).toEqual([second]);
    const byNumber = (await (await fetch(url(`/archive?q=${encodeURIComponent(`#${first}`)}`))).json()) as { items: Array<{ number: number }> };
    expect(byNumber.items.map((i) => i.number)).toEqual([first]);

    const view = (await (await fetch(url())).json()) as { columns: Array<{ items: unknown[] }> };
    expect(view.columns.flatMap((c) => c.items)).toEqual([]);
  });

  it('lists tickets by column, with the warehouse, next flight and last flights', async () => {
    board.addTicket({ title: 'An idea', labels: ['idea'], source: 'owner' });
    board.addTicket({ title: 'Next up' });
    board.addTicket({ title: 'Being planned', labels: ['genesis:planning'] });
    board.addTicket({ title: 'Being built', labels: ['genesis:working'] });
    board.addTicket({ title: 'With the critic', labels: ['genesis:critic'] });
    board.addTicket({ title: 'Merged', labels: ['genesis:merged'], state: 'closed' });
    board.addTicket({ title: 'Rejected', state: 'closed' });
    const shipped = board.addTicket({ title: 'Flown', labels: ['genesis:merged'], state: 'closed' });
    const flight = board.startFlight();
    board.finishFlight(flight.id, { status: 'shipped', items: [shipped.number], message: 'Shipped 1 ticket(s)' });
    board.setNextDeparture(123_456);
    await start(true);

    const res = await fetch(url());
    expect(res.status).toBe(200);
    const view = (await res.json()) as {
      columns: Array<{ id: string; title: string; items: Array<{ number: number; title: string; column: string; source: string }> }>;
      warehouse: number;
      nextDeparture: number | null;
      flightMinutes: number | null;
      flights: Array<{ id: number; status: string; items: number[]; message: string }>;
    };
    expect(view.columns.map((c) => c.id)).toEqual([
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
    ]);
    const titles = Object.fromEntries(view.columns.map((c) => [c.id, c.items.map((i) => i.title)]));
    expect(titles).toMatchObject({
      ideas: ['An idea'],
      backlog: ['Next up'],
      planning: ['Being planned'],
      'in-progress': ['Being built'],
      'critic-review': ['With the critic'],
      shipped: ['Merged'],
      'github-sync': ['Flown'],
    });
    expect(JSON.stringify(view)).not.toContain('Rejected');
    expect(view.columns[0]!.items[0]).toMatchObject({ number: 1, column: 'ideas', source: 'owner' });
    expect(view.warehouse).toBe(1);
    expect(view.nextDeparture).toBe(123_456);
    expect(view.flightMinutes).toBe(30);
    expect(view.flights).toEqual([expect.objectContaining({ id: flight.id, status: 'shipped', items: [shipped.number], message: 'Shipped 1 ticket(s)' })]);
  });

  it('puts the persisted next departure and the pending crate count in the live snapshot', async () => {
    const onPlane = board.addTicket({ title: 'On the plane', labels: ['genesis:merged'], state: 'closed' });
    for (const title of ['A', 'B', 'C']) board.addTicket({ title, labels: ['genesis:merged'], state: 'closed' });
    board.loadCargo(board.startFlight().id, [onPlane.number]);
    board.setNextDeparture(1_700_000_000_000);
    await start(true);
    const snapshot = (await (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json()) as {
      hq: { nextDeparture: number | null; pendingCrates: number; warehouse: number };
    };
    expect(snapshot.hq.nextDeparture).toBe(1_700_000_000_000);
    expect(snapshot.hq.pendingCrates).toBe(3);
    expect(snapshot.hq.warehouse).toBe(4);
  });

  it('leaves pull requests off the board and keeps only the latest in GitHub sync', async () => {
    board.addTicket({ title: 'Old', labels: ['genesis:merged'], state: 'closed' });
    for (let i = 0; i < 25; i += 1) board.addTicket({ title: `Shipped ${i}`, labels: ['genesis:merged'], state: 'closed' });
    const all = board.list('issue').map((t) => t.number);
    const flight = board.startFlight();
    board.finishFlight(flight.id, { status: 'shipped', items: all });
    await start(true);
    const view = (await (await fetch(url())).json()) as { columns: Array<{ id: string; items: unknown[] }> };
    expect(view.columns.find((c) => c.id === 'github-sync')!.items).toHaveLength(20);
  });

  it('shows a ticket with its comments in order, and 404s for an unknown one', async () => {
    const t = board.addTicket({ title: 'Fix the gauge', body: 'It reads 110%.' });
    board.addComment(t.number, 'reviewer', 'Looks right.');
    board.addComment(t.number, 'critic', 'Add a test.');
    await start(true);
    const res = await fetch(url(`/${t.number}`));
    expect(res.status).toBe(200);
    const detail = (await res.json()) as { title: string; body: string; column: string; comments: Array<{ author: string; body: string }> };
    expect(detail).toMatchObject({ title: 'Fix the gauge', body: 'It reads 110%.', column: 'backlog' });
    expect(detail.comments.map((c) => `${c.author}: ${c.body}`)).toEqual(['reviewer: Looks right.', 'critic: Add a test.']);
    expect((await fetch(url('/999'))).status).toBe(404);
    expect((await fetch(url('/abc'))).status).toBe(404);
  });

  it('adds an idea or a backlog ticket from the owner', async () => {
    await start(true);
    const idea = await post({ action: 'add', title: '  Night shift  ', body: 'Run overnight', idea: true });
    expect(idea.status).toBe(200);
    expect(idea.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(await idea.json()).toMatchObject({ ok: true, ticket: { title: 'Night shift', body: 'Run overnight', column: 'ideas', source: 'owner' } });
    const backlog = await post({ action: 'add', title: 'Fix it' });
    expect(await backlog.json()).toMatchObject({ ok: true, ticket: { column: 'backlog' } });
    expect(board.list('issue')).toHaveLength(2);
  });

  it('refuses an add without a title, with a non-string body or details too long', async () => {
    await start(true);
    expect((await post({ action: 'add', title: '  ' })).status).toBe(400);
    expect((await post({ action: 'add', title: 'x', body: 3 })).status).toBe(400);
    expect((await post({ action: 'add', title: 'x'.repeat(201) })).status).toBe(400);
    expect((await post({ action: 'add', title: 'x', body: 'y'.repeat(MAX_TICKET_BODY_LENGTH + 1) })).status).toBe(400);
    expect((await post({ action: 'nope' })).status).toBe(400);
    const bad = await fetch(url(), { method: 'POST', headers: { Origin: ORIGIN }, body: '{' });
    expect(bad.status).toBe(400);
    expect(board.list('issue')).toHaveLength(0);
  });

  it('moves a ticket like `genesis board move`', async () => {
    const t = board.addTicket({ title: 'Plan', labels: ['idea'] });
    await start(true);
    expect(await (await post({ action: 'move', number: t.number, to: 'backlog' })).json()).toMatchObject({ ok: true, ticket: { column: 'backlog' } });
    expect(await (await post({ action: 'move', number: t.number, to: 'parked' })).json()).toMatchObject({ ticket: { column: 'parked' } });
    expect(await (await post({ action: 'move', number: t.number, to: 'ideas' })).json()).toMatchObject({ ticket: { column: 'ideas' } });
    const rejected = (await (await post({ action: 'move', number: t.number, to: 'rejected' })).json()) as {
      ticket: { state: string; comments: Array<{ author: string; body: string }> };
    };
    expect(rejected.ticket.state).toBe('closed');
    expect(rejected.ticket.comments).toEqual([expect.objectContaining({ author: 'owner', body: 'Rejected.' })]);
    expect((await post({ action: 'move', number: t.number, to: 'shipped' })).status).toBe(400);
    expect((await post({ action: 'move', number: 999, to: 'backlog' })).status).toBe(404);
  });

  it('refuses to move a painterly ticket out of Parked with no greybox sign-off', async () => {
    const t = board.addTicket({ title: 'Paint HQ', labels: ['painterly', 'needs-you', 'genesis:parked'] });
    await start(true);
    const res = await post({ action: 'move', number: t.number, to: 'backlog' });
    expect(res.status).toBe(400);
    expect(board.get(t.number)?.labels).toContain('genesis:parked');
  });

  it('follows the origin rules: loopback Host, a POST needs a loopback Origin', async () => {
    await start(true);
    expect((await fetch(url(), { headers: { Origin: 'http://evil.example' } })).status).toBe(403);
    expect((await post({ action: 'add', title: 'x' }, {})).status).toBe(403);
    expect((await post({ action: 'add', title: 'x' }, { Origin: 'http://evil.example' })).status).toBe(403);
    const preflight = await fetch(url(), { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(board.list('issue')).toHaveLength(0);
  });

  it('refuses a body over the limit', async () => {
    await start(true);
    const res = await post({ action: 'add', title: 'x', body: 'y'.repeat((200 + MAX_TICKET_BODY_LENGTH) * 4 + 2048) });
    expect(res.status).toBe(413);
  });

  it('answers 404 without a board', async () => {
    await start(false);
    expect((await fetch(url())).status).toBe(404);
    expect((await fetch(url('/1'))).status).toBe(404);
    expect((await post({ action: 'add', title: 'x' })).status).toBe(404);
  });
});
