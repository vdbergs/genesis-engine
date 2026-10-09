/**
 * Tests for the Laya fallback: an unreachable Ollama sends triage to the cloud model through the Headroom
 * proxy and tags the record, a healthy one never calls the cloud, events fire once per transition, and a
 * disabled fallback fails clearly. Ollama, Laya and the cloud are faked through `fetch`.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import type { GenesisConfig } from '../config/types.js';
import { FakeEventLog } from '../events/fake.js';
import type { GitHubIssue } from '../github/types.js';
import {
  DEFAULT_DECISION_TIMEOUT_MS,
  createLayaFallbackFor,
  createOllamaProbe,
  decisionTimeoutMs,
  fallbackCause,
} from './fallback.js';
import { ShadowStore, type ShadowRow } from './shadow.js';
import { createTriage } from './triage.js';
import { layaChatReply } from '../providers/laya-chat-stub.js';

const issue: GitHubIssue = { number: 9, title: 'Fix the parser', body: 'Parser crashes', labels: [], state: 'open' };
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

function liveConfig(fallbackEnabled = true): GenesisConfig {
  const config = testConfig();
  config.local.laya = {
    ...config.local.laya!,
    triage_mode: 'live',
    live_min_agreement: 0.9,
    live_min_samples: 5,
    fallback: { enabled: fallbackEnabled },
    thresholds: { small_below: 0.3, large_at_or_above: 0.7, risk_at_or_above: 0.5 },
  };
  return config;
}

function seededDb(): string {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-fallback-')), 'laya-shadow.db');
  const store = new ShadowStore(dbPath);
  for (let i = 0; i < 10; i += 1) {
    const row: ShadowRow = {
      ticketId: i + 1,
      layaSize: 'small',
      layaRisky: false,
      layaLatencyMs: 10,
      cloudSize: 'small',
      cloudRisky: false,
      cloudLatencyMs: 10,
      cloudStatus: 'answered',
      agreed: true,
    };
    store.save(row);
  }
  store.close();
  return dbPath;
}

function readLive(dbPath: string) {
  const store = new ShadowStore(dbPath);
  try {
    return store.liveDecisions();
  } finally {
    store.close();
  }
}

/** Stubs `fetch`; `ollamaUp` flips the Ollama probe, and `cloudUrls` collects every cloud call. */
function stubFetch(state: { ollamaUp: boolean }) {
  const cloudUrls: string[] = [];
  const probes: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/api/tags')) {
        probes.push(target);
        if (!state.ollamaUp) throw new TypeError('fetch failed');
        return json({ models: [] });
      }
      if (target.endsWith('/api/chat')) return layaChatReply(init, { score: 0.9, scoreProbability: 0.9, noulProbability: 0.8 });
      cloudUrls.push(target);
      return json({ content: [{ type: 'text', text: '{"score": 0.1, "risky": false}' }] });
    }),
  );
  return { cloudUrls, probes };
}

const phases = (events: FakeEventLog) =>
  events
    .getEvents()
    .filter((e) => e.kind === 'laya_fallback')
    .map((e) => (e as { phase: string }).phase);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Laya fallback', () => {
  it('answers from the cloud through the Headroom proxy, tagged cloud-fallback, when Ollama is unreachable', async () => {
    const config = liveConfig();
    const dbPath = seededDb();
    const { cloudUrls } = stubFetch({ ollamaUp: false });

    const result = await createTriage(config, { shadowDbPath: dbPath })(issue);

    expect(result).toMatchObject({ size: 'small', risky: false, decidedBy: 'cloud' });
    expect(cloudUrls).toHaveLength(1);
    expect(cloudUrls[0]!.startsWith(config.compression.proxy)).toBe(true);
    const live = readLive(dbPath);
    expect(live[0]).toMatchObject({ source: 'cloud-fallback', fallback: true });
    expect(live[0]!.reason).toMatch(/unreachable/i);
  });

  it('makes no cloud call and tags laya when Ollama is healthy', async () => {
    const dbPath = seededDb();
    const { cloudUrls } = stubFetch({ ollamaUp: true });

    const result = await createTriage(liveConfig(), { shadowDbPath: dbPath })(issue);

    expect(result).toMatchObject({ decidedBy: 'laya' });
    expect(cloudUrls).toEqual([]);
    expect(readLive(dbPath)[0]).toMatchObject({ source: 'laya', fallback: false, reason: null });
  });

  it('emits one started event on the first failure and one recovered event when the probe passes again', async () => {
    const config = liveConfig();
    const dbPath = seededDb();
    const state = { ollamaUp: false };
    stubFetch(state);
    let clock = 0;
    const events = new FakeEventLog();
    const probe = createOllamaProbe({ url: config.local.ollama, now: () => clock });
    const fallback = createLayaFallbackFor(config, { eventLog: events, factory: 'f1', probe });
    const triage = createTriage(config, { shadowDbPath: dbPath, fallback });

    await triage(issue);
    await triage(issue);
    await triage(issue);
    expect(phases(events)).toEqual(['started']);
    expect(events.getEvents()[0]).toMatchObject({ factory: 'f1', reason: expect.stringMatching(/unreachable/i) });

    state.ollamaUp = true;
    clock += 31_000;
    await triage(issue);
    await triage(issue);
    expect(phases(events)).toEqual(['started', 'recovered']);
  });

  it('caches the probe for 30 seconds', async () => {
    const { probes } = stubFetch({ ollamaUp: true });
    let clock = 0;
    const probe = createOllamaProbe({ url: 'http://127.0.0.1:11434', now: () => clock });

    await Promise.all([probe.check(), probe.check()]);
    clock += 29_000;
    await probe.check();
    expect(probes).toHaveLength(1);

    clock += 2_000;
    await probe.check();
    expect(probes).toHaveLength(2);
  });

  it('raises a clear error and makes no cloud call when the fallback is disabled', async () => {
    const dbPath = seededDb();
    const { cloudUrls } = stubFetch({ ollamaUp: false });

    await expect(createTriage(liveConfig(false), { shadowDbPath: dbPath })(issue)).rejects.toThrow(
      /fallback\.enabled is false/,
    );
    expect(cloudUrls).toEqual([]);
  });

  it('cancels a Laya call that runs past its limit and decides from the cloud, with reason timeout', async () => {
    const config = liveConfig();
    config.local.laya!.decision_timeout_ms = { triage: 50 };
    const dbPath = seededDb();
    const cloudUrls: string[] = [];
    let aborted = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const target = String(url);
        if (target.endsWith('/api/tags')) return json({ models: [] });
        if (target.endsWith('/api/chat')) {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new DOMException('aborted', 'AbortError'));
            });
          });
        }
        cloudUrls.push(target);
        return json({ content: [{ type: 'text', text: '{"score": 0.1, "risky": false}' }] });
      }),
    );
    const events = new FakeEventLog();
    const fallback = createLayaFallbackFor(config, { eventLog: events });

    const result = await createTriage(config, { shadowDbPath: dbPath, fallback })(issue);

    expect(result).toMatchObject({ decidedBy: 'cloud' });
    expect(cloudUrls).toHaveLength(1);
    expect(aborted).toBe(true);
    const live = readLive(dbPath)[0]!;
    expect(live).toMatchObject({ source: 'cloud-fallback', fallback: true });
    expect(live.reason).toMatch(/^Laya timed out after 50ms/);
    expect(events.getEvents().find((e) => e.kind === 'laya_fallback')).toMatchObject({ phase: 'started', cause: 'timeout' });
  });

  it('uses a Laya answer that arrives within the limit and records no fallback', async () => {
    const config = liveConfig();
    config.local.laya!.decision_timeout_ms = { triage: 5_000 };
    const dbPath = seededDb();
    const { cloudUrls } = stubFetch({ ollamaUp: true });
    const events = new FakeEventLog();
    const fallback = createLayaFallbackFor(config, { eventLog: events });

    const result = await createTriage(config, { shadowDbPath: dbPath, fallback })(issue);

    expect(result).toMatchObject({ decidedBy: 'laya' });
    expect(cloudUrls).toEqual([]);
    expect(events.getEvents().filter((e) => e.kind === 'laya_fallback')).toEqual([]);
    expect(readLive(dbPath)[0]).toMatchObject({ fallback: false, reason: null });
  });

  it('reads per-decision limits from config and applies the defaults when missing', () => {
    const set = { decision_timeout_ms: { triage: 1, routing: 2, pass_fail: 3 } };
    expect(decisionTimeoutMs(set, 'triage')).toBe(1);
    expect(decisionTimeoutMs(set, 'pass_fail')).toBe(3);
    expect(decisionTimeoutMs({ decision_timeout_ms: { routing: 2 } }, 'triage')).toBe(DEFAULT_DECISION_TIMEOUT_MS.triage);
    expect(decisionTimeoutMs({}, 'pass_fail')).toBe(DEFAULT_DECISION_TIMEOUT_MS.pass_fail);
  });

  it('classifies a fallback reason as timeout or unreachable', () => {
    expect(fallbackCause('Laya timed out after 10ms (triage)')).toBe('timeout');
    expect(fallbackCause('Ollama unreachable at http://x (fetch failed)')).toBe('unreachable');
  });
});

describe('Laya fallback reasons', () => {
  it('records unreachable on the fallback event and the live row when the connection is refused', async () => {
    const config = liveConfig();
    const dbPath = seededDb();
    stubFetch({ ollamaUp: false });
    const events = new FakeEventLog();
    const fallback = createLayaFallbackFor(config, { eventLog: events, factory: 'f1' });

    await createTriage(config, { shadowDbPath: dbPath, fallback })(issue);

    const started = events.getEvents().find((e) => e.kind === 'laya_fallback');
    expect(started).toMatchObject({ phase: 'started', fallbackReason: 'unreachable' });
    expect(readLive(dbPath)[0]).toMatchObject({ fallback: true, fallbackReason: 'unreachable' });
  });

  it('records invalid_output, still returns the cloud decision, and keeps the reason while the failure is cached', async () => {
    const config = liveConfig();
    const dbPath = seededDb();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const target = String(url);
        if (target.endsWith('/api/tags')) return json({ models: [] });
        if (target.endsWith('/api/chat')) return json({ message: { content: 'not json at all' } });
        return json({ content: [{ type: 'text', text: '{"score": 0.1, "risky": false}' }] });
      }),
    );
    const events = new FakeEventLog();
    const fallback = createLayaFallbackFor(config, { eventLog: events, factory: 'f1' });
    const triage = createTriage(config, { shadowDbPath: dbPath, fallback });

    const first = await triage(issue);
    const second = await triage(issue);

    expect(first).toMatchObject({ decidedBy: 'cloud', size: 'small' });
    expect(second).toMatchObject({ decidedBy: 'cloud' });
    expect(readLive(dbPath).map((row) => row.fallbackReason)).toEqual(['invalid_output', 'invalid_output']);
    expect(events.getEvents().find((e) => e.kind === 'laya_fallback')).toMatchObject({ fallbackReason: 'invalid_output' });
  });
});
