/**
 * POST /api/drain: writes and clears the drain request in the state dir, and the
 * snapshot shows `hq.draining` while it is on.
 */

import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import { loadConfig } from '../config/load.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { clearDrain, isDraining, requestDrain } from '../run/drain.js';
import { GenesisServer } from './server.js';
import type { ServeDependencies } from './types.js';

const SHIPPED = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'genesis.config.yaml');
const ORIGIN = 'http://127.0.0.1:5717';

describe('/api/drain', () => {
  let dir: string;
  let port: number;
  let server: GenesisServer;
  let deps: ServeDependencies;

  const post = (body: unknown, headers: Record<string, string> = { Origin: ORIGIN }): Promise<Response> =>
    fetch(`http://127.0.0.1:${port}/api/drain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const snapshotHq = async (): Promise<{ draining?: { tickets: number } | null }> => {
    const res = await fetch(`http://127.0.0.1:${port}/api/snapshot`);
    return ((await res.json()) as { hq: { draining?: { tickets: number } | null } }).hq;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'genesis-drain-endpoint-'));
    const file = join(dir, 'genesis.config.yaml');
    copyFileSync(SHIPPED, file);
    const config = loadConfig(file);
    deps = {
      config,
      stateDir: dir,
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

  it('requests a drain, shows it on the snapshot, and cancels it', async () => {
    expect((await snapshotHq()).draining).toBeUndefined();

    const res = await post({});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, draining: true });
    expect(isDraining(dir)).toBe(true);
    expect((await snapshotHq()).draining).toEqual({ tickets: 0 });

    const cancel = await post({ cancel: true });
    expect(cancel.status).toBe(200);
    expect(isDraining(dir)).toBe(false);
    expect((await snapshotHq()).draining).toBeUndefined();
  });

  it('starts and cancels a lunch break through the lunch dependency', async () => {
    const calls: string[] = [];
    deps.lunch = {
      start: async (reason) => {
        calls.push(`start: ${reason}`);
        requestDrain(dir);
      },
      cancel: () => {
        calls.push('cancel');
        clearDrain(dir);
      },
    };

    expect(((await post({})).status)).toBe(200);
    expect(calls).toEqual(['start: the owner asked for a restart from the console']);
    expect(isDraining(dir)).toBe(true);

    expect((await post({ cancel: true })).status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe('cancel');
    expect(isDraining(dir)).toBe(false);
  });

  it('refuses a request without a loopback Origin', async () => {
    expect((await post({}, {})).status).toBe(403);
    expect((await post({}, { Origin: 'http://evil.example' })).status).toBe(403);
    expect(isDraining(dir)).toBe(false);
  });
});
