/**
 * Tests for the Headroom gate: model calls fail closed while the proxy is unhealthy.
 */

import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventLog } from '../events/index.js';
import type { Event } from '../events/types.js';
import { createFakeResponse, FakeProvider } from './fake.js';
import { checkHealth, DEFAULT_PROXY_URL } from './headroom.js';
import { HeadroomGate, HeadroomGateProvider } from './headroom-gate.js';
import { createProvider } from './registry.js';
import { ProviderError } from './types.js';

const request = { model: 'sonnet', prompt: 'secret prompt', caller: 'engineer' };

function setup(results: boolean[], options: { attempts?: number; maxWaitMs?: number } = {}) {
  const queue = [...results];
  const check = vi.fn(async () => queue.shift() ?? false);
  const sleep = vi.fn(async () => undefined);
  const events: Event[] = [];
  const gate = new HeadroomGate({
    proxyUrl: DEFAULT_PROXY_URL,
    check,
    sleep,
    events: { record: (event) => events.push(event) },
    ...options,
  });
  const inner = new FakeProvider([createFakeResponse({ text: 'ok' })]);
  return { gate, check, sleep, events, inner, provider: new HeadroomGateProvider(inner, gate) };
}

describe('HeadroomGate', () => {
  it('retries the configured number of times, then fails with "Headroom unavailable"', async () => {
    const { provider, check, sleep, inner } = setup([], { attempts: 3 });
    const error = await provider.complete(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('ProxyUnavailable');
    expect((error as ProviderError).message).toMatch(/Headroom unavailable/);
    expect(check).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(inner.requests).toHaveLength(0);
  });

  it('makes no request to a non-proxy URL while the proxy is unhealthy', async () => {
    const globalFetch = vi.spyOn(globalThis, 'fetch');
    const urls: string[] = [];
    const gate = new HeadroomGate({
      proxyUrl: DEFAULT_PROXY_URL,
      check: () =>
        checkHealth(DEFAULT_PROXY_URL, {
          fetchFn: async (url) => {
            urls.push(url);
            return { ok: false, status: 503 };
          },
        }),
      sleep: async () => undefined,
      attempts: 3,
    });
    const inner = new FakeProvider([createFakeResponse()]);
    await expect(new HeadroomGateProvider(inner, gate).complete(request)).rejects.toThrow(/Headroom unavailable/);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url.startsWith(DEFAULT_PROXY_URL)).toBe(true);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(inner.requests).toHaveLength(0);
    globalFetch.mockRestore();
  });

  it('succeeds when the proxy recovers partway through the retries', async () => {
    const { provider, inner, events } = setup([false, false, true], { attempts: 5 });
    await expect(provider.complete(request)).resolves.toMatchObject({ text: 'ok' });
    expect(inner.requests).toHaveLength(1);
    expect(events.map((e) => (e.kind === 'headroom_blocked' ? e.outcome : e.kind))).toEqual([
      'retry',
      'retry',
      'recovered',
    ]);
  });

  it('does not log anything when the proxy is healthy', async () => {
    const { provider, events, sleep } = setup([true]);
    await provider.complete(request);
    expect(events).toEqual([]);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('bounds the backoff by max_wait_ms', async () => {
    const { provider, sleep } = setup([], { attempts: 6, maxWaitMs: 1000 });
    await provider.complete(request).catch(() => undefined);
    const waits = sleep.mock.calls.map((call) => (call as unknown as [number])[0]);
    expect(waits).toHaveLength(5);
    expect(Math.max(...waits)).toBeLessThanOrEqual(1000);
    expect(waits[0]).toBeLessThan(waits[waits.length - 1]!);
  });

  it('treats a throwing health check as unhealthy and records why', async () => {
    const events: Event[] = [];
    const gate = new HeadroomGate({
      proxyUrl: DEFAULT_PROXY_URL,
      check: async () => {
        throw new Error('ECONNREFUSED');
      },
      sleep: async () => undefined,
      events: { record: (event) => events.push(event) },
      attempts: 2,
    });
    await expect(gate.ensureHealthy('ceo')).rejects.toThrow(/ECONNREFUSED/);
    expect(events).toHaveLength(2);
  });

  it('createProvider with a gate blocks calls while unhealthy', async () => {
    const { gate, inner } = setup([], { attempts: 2 });
    const provider = createProvider(
      'sonnet',
      { models: { sonnet: { provider: 'claude', id: 'claude-sonnet' } } },
      { claude: inner },
      { gate },
    );
    await expect(provider.complete(request)).rejects.toThrow(/Headroom unavailable/);
    expect(inner.requests).toHaveLength(0);
  });
});

describe('HeadroomGate run log', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = join(process.cwd(), `.test-gate-${Date.now()}-${Math.random()}`);
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('writes retry and failure events with a reason', async () => {
    const log = new EventLog({ stateDir });
    const gate = new HeadroomGate({
      proxyUrl: DEFAULT_PROXY_URL,
      check: async () => false,
      sleep: async () => undefined,
      events: log,
      attempts: 3,
    });
    await expect(gate.ensureHealthy('reviewer')).rejects.toThrow(/Headroom unavailable/);
    const blocked = log.getAll().filter((e) => e.kind === 'headroom_blocked');
    expect(blocked.map((e) => e.outcome)).toEqual(['retry', 'retry', 'failed']);
    for (const event of blocked) {
      expect(event.reason.length).toBeGreaterThan(0);
      expect(event.caller).toBe('reviewer');
      expect(event.attempt).toBeGreaterThan(0);
    }
    expect(blocked[0]!.waitMs).toBeGreaterThan(0);
  });
});
