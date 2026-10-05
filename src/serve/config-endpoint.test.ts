/**
 * GET/PUT /api/config: valid save, field errors, guardrail refusals, atomic
 * write and backup, no secrets, loopback Origin and Host checks.
 */

import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import { loadConfig } from '../config/load.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { GenesisServer } from './server.js';
import type { ServeDependencies } from './types.js';

const SHIPPED = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'genesis.config.yaml');
const ORIGIN = 'http://127.0.0.1:5717';

describe('/api/config', () => {
  let dir: string;
  let file: string;
  let port: number;
  let server: GenesisServer;
  let deps: ServeDependencies;
  let reloads: string[][];

  const url = (): string => `http://127.0.0.1:${port}/api/config`;
  const put = (
    body: unknown,
    headers: Record<string, string> = { Origin: ORIGIN },
  ): Promise<Response> =>
    fetch(url(), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-config-endpoint-'));
    file = join(dir, 'genesis.config.yaml');
    copyFileSync(SHIPPED, file);
    const config = loadConfig(file);
    reloads = [];
    deps = {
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
      configPath: file,
      onConfigReload: (_config, applied) => reloads.push(applied),
    };
    // Random ports can land in a range the OS reserves (EACCES on Windows), so retry.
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
  });

  afterEach(async () => {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('GET returns the config and the plan limits, with no secrets', async () => {
    deps.config = {
      ...deps.config,
      anthropic_api_key: 'sk-ant-abcdefghijkl',
    } as typeof deps.config;
    const res = await fetch(url());
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('sk-ant');
    expect(text).not.toContain('api_key');
    const body = JSON.parse(text) as {
      config: typeof deps.config;
      plan: { weeklyLimit: number };
      hotReload: string[];
    };
    expect(body.config.roles.worker.model).toBe('haiku');
    expect(body.plan.weeklyLimit).toBe(0.5);
    expect(body.hotReload).toContain('tiers');
  });

  it('PUT saves a valid change, reloads it live and shows it in the snapshot', async () => {
    const res = await put({ changes: { factories: { 'owner/busy-repo': { tier: 'gold' } } } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      applied: string[];
      restartRequired: string[];
    };
    expect(body).toMatchObject({ ok: true, applied: ['factories'], restartRequired: [] });
    expect(reloads).toEqual([['factories']]);
    expect(loadConfig(file).factories?.['owner/busy-repo']?.tier).toBe('gold');

    const again = (await (await fetch(url())).json()) as { config: typeof deps.config };
    expect(again.config.factories?.['owner/busy-repo']?.tier).toBe('gold');
  });

  it('PUT with an invalid value answers 400 with field errors and writes nothing', async () => {
    const before = readFileSync(file, 'utf8');
    const res = await put({ changes: { roles: { worker: { model: 'nonesuch' } } } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; errors: { path: string; message: string }[] };
    expect(body.ok).toBe(false);
    expect(body.errors.map((e) => e.path)).toContain('roles.worker.model');
    expect(body.errors.find((e) => e.path === 'roles.worker.model')?.message).toMatch(
      /unknown model/,
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(existsSync(`${file}.bak`)).toBe(false);
    expect(reloads).toEqual([]);
  });

  it.each([
    ['effort above medium', { roles: { worker: { effort: 'high' } } }, 'roles.worker.effort'],
    ['Bronze reaching Opus', { tiers: { bronze: { max_rung: 'opus' } } }, 'tiers.bronze.max_rung'],
    [
      'a model ID outside models',
      { roles: { worker: { model: 'claude-opus-5-5' } } },
      'roles.worker.model',
    ],
    [
      'a weekly limit above the plan',
      { usage: { weekly_limit_default: 0.8 } },
      'usage.weekly_limit_default',
    ],
  ])('PUT refuses %s with the reason', async (_name, changes, path) => {
    const before = readFileSync(file, 'utf8');
    const res = await put({ changes });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      errors: { path: string; message: string; kind: string }[];
    };
    const error = body.errors.find((e) => e.path === path);
    expect(error?.kind).toBe('guardrail');
    expect(error?.message.length).toBeGreaterThan(10);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('PUT allows a weekly limit above the plan only with an explicit raise', async () => {
    const res = await put({
      changes: { usage: { weekly_limit_default: 0.7 } },
      explicitRaise: true,
    });
    expect(res.status).toBe(200);
    expect(deps.usageState.weeklyLimit).toBe(0.7);
  });

  it('PUT writes atomically: a .bak of the old file, no temp files left', async () => {
    const before = readFileSync(file, 'utf8');
    expect((await put({ changes: { roles: { worker: { model: 'qwen' } } } })).status).toBe(200);
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe(before);
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(readFileSync(file, 'utf8')).not.toBe(before);
  });

  it('PUT reports sections that need a restart', async () => {
    const res = await put({ changes: { tools: { command_timeout_ms: 45000 } } });
    expect(await res.json()).toMatchObject({ ok: true, applied: [], restartRequired: ['tools'] });
  });

  it('PUT answers 400 for bad JSON or a body without changes', async () => {
    expect((await put('not json')).status).toBe(400);
    expect((await put({ nope: 1 })).status).toBe(400);
  });

  it('PUT answers 413 for an oversized body', async () => {
    const res = await put({
      changes: { dispatcher: { rules: { risk_keywords: ['x'.repeat(400_000)] } } },
    }).catch(() => null);
    // The server may drop the connection once it has seen enough; either way nothing is written.
    if (res) expect(res.status).toBe(413);
    expect(existsSync(`${file}.bak`)).toBe(false);
  });

  it('rejects a bad Origin on GET and PUT, and PUT without one', async () => {
    expect((await fetch(url(), { headers: { Origin: 'http://example.com' } })).status).toBe(403);
    expect((await put({ changes: {} }, { Origin: 'http://example.com' })).status).toBe(403);
    expect((await put({ changes: {} }, {})).status).toBe(403);
    expect((await put({ changes: {} }, { Origin: 'http://127.0.0.1.evil.com' })).status).toBe(403);
  });

  it('rejects a non-loopback Host (DNS rebinding)', async () => {
    const status = await new Promise<string>((resolveStatus, reject) => {
      const socket = createConnection({ port, host: '127.0.0.1' }, () => {
        socket.write('GET /api/config HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n');
      });
      let data = '';
      socket.on('data', (chunk) => (data += chunk.toString()));
      socket.on('end', () => resolveStatus(data.split('\r\n')[0] ?? ''));
      socket.on('error', reject);
    });
    expect(status).toContain('403');
  });

  it('answers the CORS preflight only for allowed origins', async () => {
    const ok = await fetch(url(), { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(ok.headers.get('access-control-allow-methods')).toContain('PUT');
    const bad = await fetch(url(), {
      method: 'OPTIONS',
      headers: { Origin: 'http://example.com' },
    });
    expect(bad.status).toBe(403);
  });

  it('PUT answers 501 when the server has no config file to edit', async () => {
    delete deps.configPath;
    writeFileSync(join(dir, 'unused'), '');
    expect((await put({ changes: {} })).status).toBe(501);
  });
});
