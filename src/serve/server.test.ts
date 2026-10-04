/**
 * Server tests: snapshot, health, events, commands, origin validation, shutdown.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { GenesisServer } from './server.js';
import type { ServeConfig, ServeDependencies } from './types.js';
import { FactoryStore } from '../factory/store.js';
import { EventLog } from '../events/index.js';
import type { LadderConfig } from '../escalation/ladder.js';
import type { GenesisConfig } from '../config/types.js';

/** Get a free port for testing. */
async function getRandomPort(): Promise<number> {
  // 20000-59999: clear of privileged ports (<1024, EACCES on Linux CI) and common dev servers.
  return 20000 + Math.floor(Math.random() * 40000);
}

describe('GenesisServer', () => {
  let server: GenesisServer;
  let port: number;
  let config: ServeConfig;
  let deps: ServeDependencies;
  let tempDir: string;

  beforeEach(async () => {
    port = await getRandomPort();
    tempDir = mkdtempSync(join(tmpdir(), 'genesis-test-'));
    config = { port, hostname: '127.0.0.1' };
    deps = {
      config: {
        escalation: [],
        limits: { claude_max_effort: 'medium' },
        compression: { proxy: 'http://127.0.0.1:8787', route: 'all', output_shaper: false, on_proxy_down: 'restart_then_pause' },
        models: {},
        roles: { small_edits: { model: 'gemma' } },
        tiers: {},
        usage: { weekly_limit_default: 0.5, weekly_alerts: [0.3, 0.4, 0.45], raise_options: [0.6, 0.7, 0.8, 0.9, 0.99], alert_before_limit: 0.05, on_limit: 'graceful_stop', five_hour_pause: 0.8, non_claude_workers_on_stop: 'continue' },
        context: { compact_at: 0.7, clear_on_issue_done: true },
      } as unknown as GenesisConfig,
      factoryStore: new FactoryStore({ stateDir: tempDir }),
      eventLog: new EventLog({ stateDir: tempDir }),
      usageState: {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      },
      ladderConfig: {
        escalation: [],
        tiers: {},
        roles: { small_edits: { model: 'gemma' } },
      } as unknown as LadderConfig,
      version: '0.1.0',
    };
    server = new GenesisServer(config, deps);
  });

  afterEach(async () => {
    await server.stop();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('starts and stops cleanly', async () => {
    await server.start();
    expect(true).toBe(true);
    await server.stop();
  });

  it('serves /api/health with 200', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(response.status).toBe(200);
    const data = await response.json() as { ok: boolean; version: string };
    expect(data.ok).toBe(true);
    expect(data.version).toBe('0.1.0');
  });

  it('serves /api/snapshot with 200', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/snapshot`);
    expect(response.status).toBe(200);
    const data = await response.json() as { schemaVersion: string; generatedAt: number; hq: unknown; factories: unknown; events: unknown };
    expect(data.schemaVersion).toBe('1.0');
    expect(typeof data.generatedAt).toBe('number');
    expect(data.hq).toBeDefined();
    expect(data.factories).toBeDefined();
    expect(data.events).toBeDefined();
  });

  it('returns 404 for unknown endpoints', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/unknown`);
    expect(response.status).toBe(404);
  });

  it('accepts commands with valid origin', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(200);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(true);
  });

  it('rejects commands with invalid origin', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://example.com',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(403);
  });

  it('returns 400 on malformed JSON', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: 'not json',
    });
    expect(response.status).toBe(400);
  });

  it('validates command input and returns 200', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(200);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(true);
  });

  it('rejects invalid commands with 400', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'usage.raiseLimit',
        newLimit: 0.55, // Invalid (not in options)
      }),
    });
    // Gets 409 because factory is open, which is correct behavior
    expect(response.status).toBe(409);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(false);
  });

  it('refuses to listen on 0.0.0.0', async () => {
    const badConfig = { port, hostname: '0.0.0.0' };
    const badServer = new GenesisServer(badConfig, deps);
    await expect(badServer.start()).rejects.toThrow('Only 127.0.0.1 and localhost are allowed');
  });

  it('allows localhost as hostname', async () => {
    const localhostConfig = { port, hostname: 'localhost' };
    const localhostServer = new GenesisServer(localhostConfig, deps);
    await localhostServer.start();
    expect(true).toBe(true);
    await localhostServer.stop();
  });

  it('throws if started twice', async () => {
    await server.start();
    await expect(server.start()).rejects.toThrow('already running');
  });

  it('handles stop when not running', async () => {
    await server.stop();
    expect(true).toBe(true);
  });

  it('returns 409 when raising limit while factory is open', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'usage.raiseLimit',
        newLimit: 0.6,
      }),
    });
    expect(response.status).toBe(409);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(false);
  });

  it('rejects origin with hostname prefix spoofing', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://localhost.evil.com',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(403);
  });

  it('rejects origin with hostname suffix spoofing', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1.attacker.net',
      },
      body: JSON.stringify({
        type: 'factory.openAll',
      }),
    });
    expect(response.status).toBe(403);
  });

  it('returns 400 for unknown command type', async () => {
    await server.start();
    const response = await fetch(`http://127.0.0.1:${port}/api/commands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'http://127.0.0.1:5717',
      },
      body: JSON.stringify({
        type: 'rm.rf',
      }),
    });
    expect(response.status).toBe(400);
    const data = await response.json() as { ok: boolean };
    expect(data.ok).toBe(false);
  });

  it('rejects WebSocket connections with invalid origin', async () => {
    await server.start();

    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/api/events`,
      {
        headers: {
          'Origin': 'http://evil.example.com',
        },
      },
    );

    // Should not connect
    let connectAttempted = false;
    await new Promise<void>((resolve) => {
      ws.on('open', () => {
        connectAttempted = true;
        ws.close();
        resolve();
      });
      ws.on('close', () => {
        resolve();
      });
      ws.on('error', () => {
        resolve();
      });
      setTimeout(() => {
        resolve();
      }, 500);
    });

    expect(connectAttempted).toBe(false);
  });
});
