import { describe, expect, it, vi } from 'vitest';
import { FixtureBoardApi, ServerBoardApi } from './board-api';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ServerBoardApi', () => {
  it('reads the board and a ticket', async () => {
    const board = { columns: [], warehouse: 0, nextDeparture: null, flightMinutes: 30, flights: [] };
    const ticket = { number: 4, title: 'T', comments: [] };
    const fetch = vi.fn().mockResolvedValueOnce(json(200, board)).mockResolvedValueOnce(json(200, ticket));
    const api = new ServerBoardApi({ baseUrl: 'http://127.0.0.1:9999/', fetch });
    await expect(api.board()).resolves.toEqual(board);
    await expect(api.ticket(4)).resolves.toEqual(ticket);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(['http://127.0.0.1:9999/api/board', 'http://127.0.0.1:9999/api/board/4']);
  });

  it('reads the archive with the search text', async () => {
    const fetch = vi.fn().mockResolvedValue(json(200, { items: [{ number: 195 }] }));
    const api = new ServerBoardApi({ baseUrl: 'http://127.0.0.1:9999', fetch });
    await expect(api.archive('claim time')).resolves.toEqual([{ number: 195 }]);
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:9999/api/board/archive?q=claim%20time');
  });

  it('says when the server has no board, or the ticket is unknown', async () => {
    const fetch = vi.fn().mockResolvedValue(json(404, { ok: false }));
    const api = new ServerBoardApi({ baseUrl: 'http://127.0.0.1:9999', fetch });
    await expect(api.board()).rejects.toThrow('no local board');
    await expect(api.ticket(9)).rejects.toThrow('#9 is not on the board');
  });

  it('posts add and move, and returns the ticket or the error', async () => {
    const ticket = { number: 5, title: 'Idea', column: 'ideas' };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(200, { ok: true, ticket }))
      .mockResolvedValueOnce(json(404, { ok: false, error: '#9 is not on the board' }))
      .mockResolvedValueOnce(new Response('nope', { status: 500 }));
    const api = new ServerBoardApi({ baseUrl: 'http://127.0.0.1:9999', fetch });
    await expect(api.add({ title: 'Idea', idea: true })).resolves.toEqual({ ok: true, ticket });
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:9999/api/board', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'add', title: 'Idea', idea: true }),
    });
    await expect(api.move(9, 'parked')).resolves.toEqual({ ok: false, error: '#9 is not on the board' });
    expect(JSON.parse(fetch.mock.calls[1]![1].body as string)).toEqual({ action: 'move', number: 9, to: 'parked' });
    await expect(api.move(9, 'backlog')).resolves.toEqual({ ok: false, error: 'The board did not answer (HTTP 500)' });
  });
});

describe('FixtureBoardApi', () => {
  it('has tickets in several columns, a warehouse, a next flight and a last flight', async () => {
    const api = new FixtureBoardApi(1_000_000);
    const board = await api.board();
    const filled = board.columns.filter((c) => c.items.length > 0).map((c) => c.id);
    expect(filled).toEqual([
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
    expect(board.warehouse).toBe(2);
    expect(board.nextDeparture).toBeGreaterThan(1_000_000);
    expect(board.flights[0]).toMatchObject({ status: 'shipped' });
    const review = board.columns.find((c) => c.id === 'review')!.items[0]!;
    expect((await api.ticket(review.number)).comments.length).toBeGreaterThan(0);
  });

  it('lists archived tickets apart from the board, and searches them by number or title', async () => {
    const api = new FixtureBoardApi();
    expect(JSON.stringify(await api.board())).not.toContain('Docs: the greybox palette');
    expect((await api.archive()).map((t) => t.number)).toEqual([196, 195]);
    expect((await api.archive('#195')).map((t) => t.number)).toEqual([195]);
    expect((await api.archive('PALETTE')).map((t) => t.number)).toEqual([196]);
    expect(await api.archive('nothing like this')).toEqual([]);
  });

  it('adds and moves tickets in memory', async () => {
    const api = new FixtureBoardApi();
    const added = await api.add({ title: ' Rooftop garden ', idea: true });
    expect(added).toMatchObject({ ok: true, ticket: { title: 'Rooftop garden', column: 'ideas', source: 'owner' } });
    const n = added.ok ? added.ticket.number : 0;
    expect((await api.board()).columns[0]!.items[0]!.number).toBe(n);
    await expect(api.move(n, 'backlog')).resolves.toMatchObject({ ticket: { column: 'backlog' } });
    await expect(api.move(n, 'parked')).resolves.toMatchObject({ ticket: { column: 'parked' } });
    await expect(api.move(n, 'rejected')).resolves.toMatchObject({ ticket: { column: 'closed', state: 'closed' } });
    expect(JSON.stringify(await api.board())).not.toContain('Rooftop garden');
    await expect(api.add({ title: '  ' })).resolves.toEqual({ ok: false, error: 'title is required' });
  });
});
