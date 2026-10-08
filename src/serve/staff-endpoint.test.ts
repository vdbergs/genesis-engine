/** GET /api/staff: the staff board for the web view, read from the board database. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import { testConfig } from '../config/test-config.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { LocalBoard } from '../board/index.js';
import { StaffLog, type StaffDetail, type StaffView } from '../staff/index.js';
import { GenesisServer } from './server.js';
import type { ServeDependencies } from './types.js';

const ORIGIN = 'http://127.0.0.1:5717';

describe('/api/staff', () => {
  let dir: string;
  let port: number;
  let server: GenesisServer;
  let board: LocalBoard;
  let staff: StaffLog;

  const url = (path = ''): string => `http://127.0.0.1:${port}/api/staff${path}`;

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
      ...(withBoard ? { board } : {}),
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
    dir = mkdtempSync(join(tmpdir(), 'genesis-staff-endpoint-'));
    // A file database, opened twice like `genesis run` and `genesis serve` do.
    board = new LocalBoard({ dbPath: join(dir, 'board.db'), repoRoot: dir });
  });

  afterEach(async () => {
    await server?.stop();
    board.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists working agents and recent sessions written by the run process', async () => {
    const runBoard = new LocalBoard({ dbPath: join(dir, 'board.db'), repoRoot: dir });
    try {
      staff = new StaffLog({ db: runBoard.database });
      const reviewer = staff.start({ issue: 3, title: 'Fix the gauge', role: 'reviewer', model: 'sonnet' });
      reviewer.line('verdict', 'Approved');
      reviewer.end('done', 'approve');
      const worker = staff.start({ issue: 4, title: 'Add a chart', role: 'worker', model: 'sonnet', round: 2 });
      worker.line('tool', 'Bash: npm test');
      worker.progress({ turns: 5, tokens: { input: 1000, output: 200 } });
      await start(true);

      const res = await fetch(url(), { headers: { Origin: ORIGIN } });
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      const view = (await res.json()) as StaffView;
      expect(view.working).toEqual([
        expect.objectContaining({
          id: 's-2',
          role: 'worker',
          issue: 4,
          title: 'Add a chart',
          round: 2,
          status: 'working',
          turns: 5,
          tokens: { input: 1000, output: 200 },
          lastLine: 'Bash: npm test',
          endedAt: null,
          outcome: null,
        }),
      ]);
      expect(view.recent).toEqual([expect.objectContaining({ id: 's-1', role: 'reviewer', status: 'done', outcome: 'approve', round: 1 })]);
    } finally {
      runBoard.close();
    }
  });

  it('shows a session with its lines after the cursor, and 404s for an unknown one', async () => {
    staff = new StaffLog({ db: board.database });
    const worker = staff.start({ issue: 4, title: 'Add a chart', role: 'worker', model: 'sonnet' });
    worker.line('status', 'Started round 1 on sonnet');
    worker.line('say', 'Reading the code.');
    worker.line('tool', 'Read: src/a.ts');
    await start(true);

    const all = (await (await fetch(url('/s-1'))).json()) as StaffDetail;
    expect(all.member).toMatchObject({ id: 's-1', role: 'worker' });
    expect(all.lines.map((l) => [l.kind, l.text])).toEqual([
      ['status', 'Started round 1 on sonnet'],
      ['say', 'Reading the code.'],
      ['tool', 'Read: src/a.ts'],
    ]);
    const after = (await (await fetch(url(`/s-1?after=${all.lines[1]!.id}`))).json()) as StaffDetail;
    expect(after.lines.map((l) => l.text)).toEqual(['Read: src/a.ts']);

    for (const path of ['/s-9', '/9', '/s-1/x']) {
      const res = await fetch(url(path));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: 'Not found' });
    }
  });

  it('answers an empty view before any session was recorded', async () => {
    await start(true);
    expect(await (await fetch(url())).json()).toEqual({ working: [], recent: [] });
  });

  it('follows the origin rules and is GET only', async () => {
    await start(true);
    expect((await fetch(url(), { headers: { Origin: 'http://evil.example' } })).status).toBe(403);
    expect((await fetch(url(), { method: 'POST', headers: { Origin: ORIGIN }, body: '{}' })).status).toBe(405);
  });

  it('answers 404 when the server has no local board', async () => {
    await start(false);
    const res = await fetch(url());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'This server has no local board' });
  });
});
