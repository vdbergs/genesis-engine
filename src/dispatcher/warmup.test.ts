/**
 * Tests for the Laya warm-up: one call per Ollama model straight to Ollama, never blocking startup, a
 * `cold-start` fallback reason until it finishes, and a switch that turns it off. Ollama is faked.
 */

import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/load.js';
import { testConfig } from '../config/test-config.js';
import type { GenesisConfig } from '../config/types.js';
import { FakeEventLog } from '../events/fake.js';
import { createLayaFallback, LayaTimeoutError, type OllamaProbe } from './fallback.js';
import { startLayaWarmup } from './warmup.js';

const ok = () => new Response('{}', { status: 200 });

function configWith(enabled: boolean): GenesisConfig {
  const config = testConfig();
  config.local.laya = { ...config.local.laya!, warmup: { enabled } };
  return config;
}

describe('startLayaWarmup', () => {
  it('sends one /api/chat call per configured Ollama model', async () => {
    const config = configWith(true);
    const fetchFn = vi.fn(async () => ok());
    const warmup = startLayaWarmup(config, { fetchFn: fetchFn as unknown as typeof fetch, log: () => {} });
    await warmup.done;
    const sent = fetchFn.mock.calls.map((call) => JSON.parse(String((call as unknown[])[1] && ((call as unknown[])[1] as RequestInit).body)));
    expect(sent.map((body) => body.model).sort()).toEqual([config.models.gemma.id, config.models.qwen.id].sort());
    expect(sent[0].options.num_ctx).toBeGreaterThan(0);
  });

  it('sends the configured keep_alive on every call and logs it once', async () => {
    const config = configWith(true);
    config.local.laya = { ...config.local.laya!, ollama_keep_alive: '10m' };
    const fetchFn = vi.fn(async () => ok());
    const log = vi.fn();
    await startLayaWarmup(config, { fetchFn: fetchFn as unknown as typeof fetch, log }).done;
    const sent = fetchFn.mock.calls.map((call) => JSON.parse(String(((call as unknown[])[1] as RequestInit).body)));
    expect(sent).toHaveLength(2);
    for (const body of sent) expect(body.keep_alive).toBe('10m');
    expect(log.mock.calls.filter(([m]) => String(m).includes('keep_alive=10m'))).toHaveLength(1);
  });

  it('uses the 30m default keep_alive when the key is missing', async () => {
    const fetchFn = vi.fn(async () => ok());
    await startLayaWarmup(configWith(true), { fetchFn: fetchFn as unknown as typeof fetch, log: () => {} }).done;
    const body = JSON.parse(String(((fetchFn.mock.calls[0] as unknown[])[1] as RequestInit).body));
    expect(body.keep_alive).toBe('30m');
  });

  it('warms up against local.ollama, not the Headroom proxy URL', async () => {
    const config = configWith(true);
    config.local.ollama = 'http://127.0.0.1:11434';
    config.compression.proxy = 'http://127.0.0.1:8787';
    const fetchFn = vi.fn(async () => ok());
    await startLayaWarmup(config, { fetchFn: fetchFn as unknown as typeof fetch, log: () => {} }).done;
    expect(fetchFn.mock.calls).toHaveLength(2);
    for (const call of fetchFn.mock.calls) expect(String((call as unknown[])[0])).toBe('http://127.0.0.1:11434/api/chat');
  });

  it('returns at once and is cold until the slow call finishes, then logs the time', async () => {
    const releases: (() => void)[] = [];
    const fetchFn = vi.fn(() => new Promise<Response>((resolve) => { releases.push(() => resolve(ok())); }));
    const log = vi.fn();
    const warmup = startLayaWarmup(configWith(true), { fetchFn: fetchFn as unknown as typeof fetch, log });
    // We are back while every fetch is still pending: startup did not wait for the slow calls.
    expect(releases).toHaveLength(2);
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Laya warm-up'));
    expect(warmup.isWarm()).toBe(false);
    for (const release of releases) release();
    await warmup.done;
    expect(warmup.isWarm()).toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/Laya warm-up: .+ \d+\.\ds/));
  });

  it('makes no call when the switch is off', async () => {
    const fetchFn = vi.fn(async () => ok());
    const warmup = startLayaWarmup(configWith(false), { fetchFn: fetchFn as unknown as typeof fetch });
    await warmup.done;
    expect(fetchFn).not.toHaveBeenCalled();
    expect(warmup.isWarm()).toBe(true);
  });

  it('makes no call when Laya is not configured', async () => {
    const fetchFn = vi.fn(async () => ok());
    const config = testConfig();
    delete config.local.laya;
    await startLayaWarmup(config, { fetchFn: fetchFn as unknown as typeof fetch }).done;
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('calls Ollama directly, never the Headroom proxy', async () => {
    const config = configWith(true);
    const fetchFn = vi.fn(async () => ok());
    await startLayaWarmup(config, { fetchFn: fetchFn as unknown as typeof fetch, log: () => {} }).done;
    const urls = fetchFn.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url.startsWith(config.local.ollama.replace(/\/+$/, ''))).toBe(true);
    if (config.compression) for (const url of urls) expect(url.startsWith(config.compression.proxy.replace(/\/+$/, ''))).toBe(false);
  });

  it('does not let a failing call break startup', async () => {
    const fetchFn = vi.fn(async () => { throw new Error('down'); });
    const log = vi.fn();
    const warmup = startLayaWarmup(configWith(true), { fetchFn: fetchFn as unknown as typeof fetch, log });
    await expect(warmup.done).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('failed'));
  });
});

describe('cold-start fallback reason', () => {
  const probe: OllamaProbe = { check: async () => ({ ok: true, reason: '' }), markFailed: () => {} };
  const slow = { decide: async () => { throw new LayaTimeoutError(10, 'triage'); } };
  const question = { kind: 'score' as const, decision: 'triage' as const, question: 'q' };

  async function reasonWith(isWarm: boolean): Promise<string | undefined> {
    const eventLog = new FakeEventLog();
    const guard = createLayaFallback({ probe, settings: {}, eventLog, warmup: { isWarm: () => isWarm } });
    await guard.wrap(slow).decide(question).catch(() => undefined);
    const started = eventLog.getEvents().find((event) => event.kind === 'laya_fallback');
    return started?.kind === 'laya_fallback' ? started.fallbackReason : undefined;
  }

  it('tags a fallback before warm-up finishes as cold-start, and after it as other', async () => {
    expect(await reasonWith(false)).toBe('cold-start');
    expect(await reasonWith(true)).toBe('other');
  });
});

describe('local.laya.warmup config', () => {
  it('is on by default', () => {
    expect(loadConfig('genesis.config.yaml').local.laya?.warmup).toEqual({ enabled: true });
  });
});
