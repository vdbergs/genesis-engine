/** `genesis serve --replay`: the fixture drives the town state through the server, and the board file stays untouched. */

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { LocalBoard, boardDbPath } from '../board/index.js';
import { testConfig } from '../config/test-config.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { FactoryStore } from '../factory/store.js';
import { GenesisServer } from '../serve/server.js';
import type { ServeDependencies } from '../serve/types.js';
import type { WorldSnapshot } from '../world/types.js';
import { buildReplayDeps, type ReplayDeps } from './serve.js';

const FIXTURE = join(process.cwd(), 'tests', 'fixtures', 'replay', 'greybox-session.jsonl');
const ORIGIN = 'http://127.0.0.1:5717';

type Raw = { event: { kind: string; stage?: string; status?: string; issue?: number; items?: number[] } };

/**
 * What the fixture says, read straight from the file (not through the replay code). The same rule
 * as the client's store (client/src/data/replay-fixture.test.ts): every merge adds a crate and a
 * shipped flight takes away `items.length`.
 */
function expectedFromFixture(): { merges: number[]; shipped: number; warehouse: number; lowest: number } {
  const raw = readFileSync(FIXTURE, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as Raw).event);
  let warehouse = 0;
  let lowest = 0;
  for (const e of raw) {
    if (e.kind === 'run_progress' && e.stage === 'merged') warehouse += 1;
    if (e.kind === 'flight' && e.status === 'shipped') warehouse -= e.items!.length;
    lowest = Math.min(lowest, warehouse);
  }
  return {
    merges: raw.filter((e) => e.kind === 'run_progress' && e.stage === 'merged').map((e) => e.issue!),
    shipped: raw.filter((e) => e.kind === 'flight' && e.status === 'shipped').length,
    warehouse,
    lowest,
  };
}

const hashOf = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

describe('replay mode', () => {
  let dir: string;
  let port: number;
  let server: GenesisServer;
  let replay: ReplayDeps;
  const sockets: WebSocket[] = [];

  async function start(): Promise<void> {
    const config = testConfig();
    replay = buildReplayDeps({ stateDir: dir, file: FIXTURE, speed: 60 });
    const deps: ServeDependencies = {
      config,
      factoryStore: new FactoryStore({ stateDir: dir }),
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
      ...replay.deps,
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

  /** A websocket client that keeps every message it receives. */
  function connect(): { ws: WebSocket; messages: Array<{ type: string; snapshot?: WorldSnapshot; event?: { kind: string; status?: string } }> } {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/events`, { headers: { Origin: ORIGIN } });
    sockets.push(ws);
    const messages: ReturnType<typeof connect>['messages'] = [];
    ws.on('message', (data) => messages.push(JSON.parse(String(data))));
    return { ws, messages };
  }

  async function until(condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 3000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  const snapshot = async (): Promise<WorldSnapshot> =>
    (await (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json()) as WorldSnapshot;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-replay-it-'));
  });

  afterEach(async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    await server?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves the warehouse and the departure count matching the fixture', async () => {
    const expected = expectedFromFixture();
    await start();
    const { messages } = connect();
    await until(() => messages.length > 0, 'hello');

    await replay.play(server, { sleep: async () => {} });

    const shippedSeen = (): number => messages.filter((m) => m.event?.kind === 'flight' && m.event.status === 'shipped').length;
    await until(() => shippedSeen() === expected.shipped, 'the shipped flight');
    expect(shippedSeen()).toBe(expected.shipped);
    expect(replay.departures()).toBe(expected.shipped);

    const after = await snapshot();
    // Each issue merges once and no flight carries more than the warehouse holds, so counting
    // distinct issues (the server) and counting merge events (the client) agree, with no clamp.
    expect(new Set(expected.merges).size).toBe(expected.merges.length);
    expect(expected.lowest).toBe(0);
    expect(after.hq.warehouse).toBe(expected.warehouse);
    expect(after.hq.warehouse).toBeGreaterThan(0);
  });

  it('tells the HQ panel it is replaying, and at what speed', async () => {
    await start();
    const { messages } = connect();
    await until(() => messages.length > 0, 'hello');
    expect(messages[0].type).toBe('hello');
    expect(messages[0].snapshot!.hq.replay).toEqual({ speed: 60 });
  });

  it('shows the rescue worker and the owner queue partway through', async () => {
    await start();
    // Stop after the escalation of issue 102 (fixture event 11) and before its merge.
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const played = replay.play(server, {
      sleep: async () => {
        calls += 1;
        if (calls === 12) await gate;
      },
    });
    await until(() => calls === 12, 'the pause');

    const { messages } = connect();
    await until(() => messages.length > 0, 'hello');
    expect(messages[0].type).toBe('hello');
    const agents = messages[0].snapshot!.factories[0].zones[0].agents;
    expect(agents.find((a) => a.role === 'rescue-senior')?.currentIssue).toBe(102);

    release();
    await played;
    const end = await snapshot();
    expect(end.factories[0].zones[0].agents.some((a) => a.role === 'rescue-senior')).toBe(false);
    expect(end.factories[0].needsYou).toEqual([105]);
  });

  it('never writes to the board database file', async () => {
    const dbPath = boardDbPath(dir);
    const board = new LocalBoard({ dbPath, repoRoot: dir });
    board.addTicket({ title: 'Already on the board' });
    board.close();
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);
    const before = hashOf(dbPath);

    await start();
    expect(replay.boardPath).toBe(dbPath);
    await replay.play(server, { sleep: async () => {} });
    await snapshot();

    expect(hashOf(dbPath)).toBe(before);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);
  });

  it('answers the board routes with 404 and no board is created', async () => {
    await start();
    expect((await fetch(`http://127.0.0.1:${port}/api/board`)).status).toBe(404);
    const post = await fetch(`http://127.0.0.1:${port}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({ action: 'add', title: 'nope' }),
    });
    expect(post.status).toBe(404);
    expect(existsSync(boardDbPath(dir))).toBe(false);
  });
});
