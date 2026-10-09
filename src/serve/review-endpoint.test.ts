/** /api/reviews: the review inbox for the web view, origin rules, answers and sandboxed files. */

import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import { testConfig } from '../config/test-config.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { LocalBoard } from '../board/index.js';
import { ReviewStore } from '../review/index.js';
import { GenesisServer } from './server.js';
import type { ServeDependencies } from './types.js';

const ORIGIN = 'http://127.0.0.1:5717';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

describe('/api/reviews', () => {
  let dir: string;
  let port: number;
  let server: GenesisServer;
  let board: LocalBoard;
  let store: ReviewStore;

  const url = (path = ''): string => `http://127.0.0.1:${port}/api/reviews${path}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = { Origin: ORIGIN }): Promise<Response> =>
    fetch(url(path), { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const make = (extra: Partial<Parameters<ReviewStore['create']>[0]> = {}): number =>
    store.create({ fromRole: 'worker', fromModel: 'sonnet', title: 'A visual', question: 'Fine?', ...extra }).id;

  async function start(withStore: boolean): Promise<void> {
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
      ...(withStore ? { board, reviews: store } : {}),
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
    dir = mkdtempSync(join(tmpdir(), 'genesis-review-endpoint-'));
    board = new LocalBoard({ dbPath: ':memory:', repoRoot: dir });
    store = new ReviewStore({ board, dir: join(dir, 'reviews') });
  });

  afterEach(async () => {
    await server?.stop();
    board.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists the open requests with a count', async () => {
    await start(true);
    const id = make({ files: [{ name: 'a.png', data: PNG }] });
    const body = (await (await fetch(url())).json()) as { open: Array<{ id: number; files: string[] }>; count: number };
    expect(body.count).toBe(1);
    expect(body.open[0]).toMatchObject({ id, files: ['a.png'] });
  });

  it('pages the archive', async () => {
    await start(true);
    for (let i = 0; i < 3; i += 1) store.answer(make(), { decision: 'approve' });
    const page = (await (await fetch(url('/archive?offset=1&limit=1'))).json()) as { items: unknown[]; total: number };
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(1);
  });

  it('gets one request with its files, and serves a file sandboxed', async () => {
    await start(true);
    const id = make({ files: [{ name: 'a.png', data: PNG }, { name: 'm.html', data: Buffer.from('<script>1</script>') }] });
    const one = (await (await fetch(url(`/${id}`))).json()) as { files: string[] };
    expect(one.files).toEqual(['a.png', 'm.html']);
    const png = await fetch(url(`/${id}/files/a.png`));
    expect(png.status).toBe(200);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await png.arrayBuffer())).toEqual(PNG);
    const html = await fetch(url(`/${id}/files/m.html`));
    expect(html.headers.get('content-type')).toContain('text/html');
    expect(html.headers.get('x-content-type-options')).toBe('nosniff');
    expect(html.headers.get('content-security-policy')).toContain('sandbox');
    expect(html.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect((await fetch(url(`/${id}/files/missing.png`))).status).toBe(404);
    expect((await fetch(url(`/${id}/files/..%2F..%2Fboard.db`))).status).toBe(404);
    expect((await fetch(url('/999'))).status).toBe(404);
  });

  it('answers: approve, changes, dismiss; commenting on the ticket', async () => {
    await start(true);
    const ticket = board.addTicket({ title: 'T' });
    const a = make({ ticket: ticket.number });
    const b = make({ ticket: ticket.number });
    const c = make({ ticket: ticket.number });
    expect(((await (await post(`/${a}`, { decision: 'approve' })).json()) as { request: { status: string } }).request.status).toBe('approved');
    expect((await post(`/${b}`, { decision: 'changes', note: 'Darker' })).status).toBe(200);
    expect((await post(`/${c}`, { decision: 'dismiss' })).status).toBe(200);
    expect(board.comments(ticket.number).map((x) => x.body)).toEqual(['Owner review: approved', 'Owner review: changes requested: Darker']);
    expect(((await (await fetch(url())).json()) as { count: number }).count).toBe(0);
  });

  it('refuses a second answer (409), bad input (400) and an unknown id (404)', async () => {
    await start(true);
    const id = make();
    expect((await post(`/${id}`, { decision: 'approve' })).status).toBe(200);
    expect((await post(`/${id}`, { decision: 'approve' })).status).toBe(409);
    const open = make();
    expect((await post(`/${open}`, { decision: 'maybe' })).status).toBe(400);
    expect((await post(`/${open}`, { decision: 'changes' })).status).toBe(400);
    expect((await post(`/${open}`, { decision: 'changes', note: 'x'.repeat(2001) })).status).toBe(400);
    expect((await post(`/${open}`, { decision: 'approve', note: 5 })).status).toBe(400);
    expect((await fetch(url(`/${open}`), { method: 'POST', headers: { Origin: ORIGIN }, body: 'nope' })).status).toBe(400);
    expect((await post('/999', { decision: 'approve' })).status).toBe(404);
  });

  it('applies the /api/board host and origin rules', async () => {
    await start(true);
    const id = make();
    const hostStatus = await new Promise<number | undefined>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/reviews', headers: { Host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    expect(hostStatus).toBe(403);
    expect((await fetch(url(), { headers: { Origin: 'http://evil.example' } })).status).toBe(403);
    expect((await post(`/${id}`, { decision: 'approve' }, { Origin: 'http://evil.example' })).status).toBe(403);
    expect((await post(`/${id}`, { decision: 'approve' }, {})).status).toBe(403);
    expect(store.get(id)!.status).toBe('open');
    expect((await fetch(url(), { method: 'OPTIONS', headers: { Origin: ORIGIN } })).status).toBe(204);
  });

  it('answers 404 without a review store', async () => {
    await start(false);
    expect((await fetch(url())).status).toBe(404);
  });
});
