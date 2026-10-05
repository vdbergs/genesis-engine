/** GET/POST /api/references: list, image, add through a PR, origin and input checks. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import { loadConfig } from '../config/load.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { FakeGitHub } from '../github/fake.js';
import { GenesisServer } from './server.js';
import type { ServeDependencies } from './types.js';

const ORIGIN = 'http://127.0.0.1:5717';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('data'),
]);

describe('/api/references', () => {
  let dir: string;
  let port: number;
  let server: GenesisServer;
  let github: FakeGitHub;
  const gitCalls: string[] = [];

  const base = (): string => `http://127.0.0.1:${port}/api/references`;
  const post = (
    body: unknown,
    headers: Record<string, string> = { Origin: ORIGIN },
  ): Promise<Response> =>
    fetch(base(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  async function start(withGithub: boolean): Promise<void> {
    const config = loadConfig();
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
      ladderConfig: {
        escalation: config.escalation,
        tiers: config.tiers,
        roles: config.roles,
        limits: config.limits,
      } as LadderConfig,
      version: '0.1.0',
      references: {
        repoRoot: dir,
        github: withGithub ? github : undefined,
        gitRunner: async (args) => {
          gitCalls.push(args[0]);
          return { stdout: '', stderr: '', exitCode: 0 };
        },
      },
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
    dir = mkdtempSync(join(tmpdir(), 'genesis-refs-endpoint-'));
    github = new FakeGitHub();
    gitCalls.length = 0;
    const refs = join(dir, 'docs', 'visual', 'references');
    mkdirSync(refs, { recursive: true });
    writeFileSync(join(refs, '01-a.png'), PNG);
    writeFileSync(join(refs, '01-a.md'), '# A\n\n**Status:** applied\n**Issues:** #4\n');
  });

  afterEach(async () => {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists references with status and issues, and serves their images', async () => {
    await start(true);
    const body = (await (await fetch(base())).json()) as {
      references: Array<{ number: number; status: string; issueNumbers: number[] }>;
    };
    expect(body.references).toHaveLength(1);
    expect(body.references[0]).toMatchObject({ number: 1, status: 'applied', issueNumbers: [4] });

    const img = await fetch(`${base()}/01-a.png`);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect((await fetch(`${base()}/..%2F..%2Fsecret.png`)).status).toBe(404);
    expect((await fetch(`${base()}/02-missing.png`)).status).toBe(404);
    expect((await fetch(`${base()}/%E0%A4%A.png`)).status).toBe(404);
  });

  it('adds a reference through a PR and files the CEO issue', async () => {
    await start(true);
    const res = await post({ filename: 'dusk.png', data: PNG.toString('base64'), note: 'warm' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      prNumber: number;
      issueNumber: number;
      number: number;
    };
    expect(body).toMatchObject({ ok: true, number: 1 });
    expect(gitCalls).toContain('push');
    const issues = await github.listOpenIssues();
    expect(issues.map((i) => i.number)).toEqual([body.issueNumber]);
  });

  it('refuses bad input, a missing Origin and a server without GitHub', async () => {
    await start(true);
    expect(
      (await post({ filename: 'a.png', data: Buffer.from('nope').toString('base64') })).status,
    ).toBe(400);
    expect((await post({ filename: 'a.gif', data: PNG.toString('base64') })).status).toBe(400);
    expect((await post({ filename: 'a.png' })).status).toBe(400);
    expect((await post({ filename: 'a.png', data: PNG.toString('base64') }, {})).status).toBe(403);
    expect(
      (
        await post(
          { filename: 'a.png', data: PNG.toString('base64') },
          { Origin: 'http://evil.example' },
        )
      ).status,
    ).toBe(403);
    expect(gitCalls).toEqual([]);
    await server.stop();

    await start(false);
    expect((await post({ filename: 'a.png', data: PNG.toString('base64') })).status).toBe(501);
    expect((await fetch(base())).status).toBe(200);
  });
});
