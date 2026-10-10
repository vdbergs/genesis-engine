/**
 * Regression test for idle-gap Laya timeouts (#543, #560).
 *
 * A loopback fake Ollama unloads its model like the real one: a request without `keep_alive`
 * that arrives after the old 5-minute default unload interval hangs (a cold load). A virtual
 * clock stands in for the idle gap, so the test is instant. The wiring is the production path:
 * LocalSystemOneProvider wrapped by createLayaFallback.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { resolveKeepAlive, type LayaConfig } from '../config/types.js';
import type { Event } from '../events/types.js';
import { LocalSystemOneProvider, type LayaQuestion } from '../providers/local-systemone.js';
import { createLayaFallback, createOllamaProbe, LayaTimeoutError } from './fallback.js';

const OLD_UNLOAD_MS = 5 * 60_000;
const IDLE_GAP_MS = 10 * 60_000;
const DECISION_TIMEOUT_MS = 200;

const question: LayaQuestion = { kind: 'noul', decision: 'triage', question: 'Is this small?' };

let server: Server;
let baseUrl: string;
let fakeNow: number;
let lastServedAt: number | undefined;
let bodies: Array<Record<string, unknown>>;
let events: Event[];

beforeEach(async () => {
  fakeNow = 1_000_000;
  lastServedAt = undefined;
  bodies = [];
  events = [];
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      bodies.push(body);
      const unloaded = lastServedAt !== undefined && fakeNow - lastServedAt > OLD_UNLOAD_MS && body.keep_alive === undefined;
      if (unloaded) return; // cold model load: never answers in time
      lastServedAt = fakeNow;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ probability: 0.7 }) } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function layaConfig(): LayaConfig {
  return {
    ...testConfig().local.laya!,
    timeout_ms: 5_000,
    decision_timeout_ms: { triage: DECISION_TIMEOUT_MS, routing: DECISION_TIMEOUT_MS, pass_fail: DECISION_TIMEOUT_MS },
  };
}

/** The production wiring: the Laya adapter behind the fallback guard, with a probe on the virtual clock. */
function wiring() {
  const laya = layaConfig();
  const provider = new LocalSystemOneProvider({ ollama: baseUrl, laya });
  const probe = createOllamaProbe({ url: baseUrl, now: () => fakeNow, fetchFn: async () => ({ ok: true }) });
  const guard = createLayaFallback({ probe, settings: laya, eventLog: { record: (event) => void events.push(event) } });
  return { laya, decider: guard.wrap(provider) };
}

function fallbackStarts(): Event[] {
  return events.filter((event) => event.kind === 'laya_fallback' && event.phase === 'started');
}

describe('Laya after a long idle gap', () => {
  it('answers a decision after a long idle gap locally', async () => {
    const { laya, decider } = wiring();

    const first = await decider.decide(question);
    fakeNow += IDLE_GAP_MS;
    const second = await decider.decide(question);

    expect(first).toEqual({ kind: 'noul', probability: 0.7 });
    expect(second).toEqual({ kind: 'noul', probability: 0.7 });
    expect(bodies).toHaveLength(2);
    for (const body of bodies) expect(body.keep_alive).toBe(resolveKeepAlive(laya));
    expect(fallbackStarts()).toEqual([]);
    expect(events.filter((event) => event.kind === 'laya_fallback')).toEqual([]);
  });

  it('times out and falls back when keep_alive is missing from the request', async () => {
    const original = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      delete body.keep_alive;
      return original(input, { ...init, body: JSON.stringify(body) });
    });
    const { decider } = wiring();

    await decider.decide(question);
    fakeNow += IDLE_GAP_MS;

    await expect(decider.decide(question)).rejects.toBeInstanceOf(LayaTimeoutError);
    expect(fallbackStarts()).toHaveLength(1);
  });
});
