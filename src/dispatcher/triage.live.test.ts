/**
 * Tests for live triage: Laya's answer decides and the cloud is not called, any Laya failure falls back
 * to the cloud through the Headroom proxy URL, each decision is logged, and a hand-edited `live` mode
 * is held back when the shadow report no longer clears the gate. Laya and the cloud are faked through `fetch`.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import type { GenesisConfig } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import { ShadowStore, type ShadowRow } from './shadow.js';
import { createTriage } from './triage.js';

const issue: GitHubIssue = { number: 7, title: 'Fix the parser', body: 'Parser crashes', labels: [], state: 'open' };

function liveConfig(timeoutMs = 5000): GenesisConfig {
  const config = testConfig();
  config.local.laya = {
    ...config.local.laya!,
    triage_mode: 'live',
    timeout_ms: timeoutMs,
    live_min_agreement: 0.9,
    live_min_samples: 5,
    thresholds: { small_below: 0.3, large_at_or_above: 0.7, risk_at_or_above: 0.5 },
  };
  return config;
}

function shadowRows(samples: number, agreed: number): ShadowRow[] {
  return Array.from({ length: samples }, (_, i) => ({
    ticketId: i + 1,
    layaSize: 'small' as const,
    layaRisky: false,
    layaLatencyMs: 10,
    cloudSize: 'small' as const,
    cloudRisky: false,
    cloudLatencyMs: 10,
    cloudStatus: 'answered' as const,
    agreed: i < agreed,
  }));
}

function seededDb(samples: number, agreed: number): string {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-live-')), 'laya-shadow.db');
  const store = new ShadowStore(dbPath);
  for (const row of shadowRows(samples, agreed)) store.save(row);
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

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** Stubs `fetch`: Laya's endpoint goes to `laya`, everything else (the cloud) to `cloud`. */
function stubFetch(laya: (init: RequestInit) => Promise<Response>, cloud: (url: string) => Promise<Response>) {
  const cloudUrls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/v1/systemone')) return laya(init ?? {});
      if (target.endsWith('/api/tags')) return json({ models: [] });
      cloudUrls.push(target);
      return cloud(target);
    }),
  );
  return cloudUrls;
}

const layaAnswers = (init: RequestInit): Promise<Response> => {
  const question = JSON.parse(String(init.body)) as { kind: string };
  return Promise.resolve(
    question.kind === 'score' ? json({ kind: 'score', score: 0.9, probability: 0.9 }) : json({ kind: 'noul', probability: 0.8 }),
  );
};
const cloudSaysSmall = () =>
  Promise.resolve(json({ content: [{ type: 'text', text: '{"score": 0.1, "risky": false}' }] }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('live triage', () => {
  it('uses Laya\'s decision, does not call the cloud, and logs one live row', async () => {
    const dbPath = seededDb(10, 10);
    const cloudUrls = stubFetch(layaAnswers, cloudSaysSmall);

    const result = await createTriage(liveConfig(), { shadowDbPath: dbPath })(issue);

    expect(result).toMatchObject({ size: 'large', risky: true, decidedBy: 'laya' });
    expect(cloudUrls).toEqual([]);
    expect(readLive(dbPath)).toEqual([
      expect.objectContaining({ ticketId: 7, decidedBy: 'laya', fallback: false, reason: null, size: 'large', risky: true }),
    ]);
  });

  it('falls back to the cloud through the Headroom proxy URL when Laya times out, and logs the fallback', async () => {
    const config = liveConfig(50);
    const dbPath = seededDb(10, 10);
    const cloudUrls = stubFetch(
      (init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
      cloudSaysSmall,
    );

    const result = await createTriage(config, { shadowDbPath: dbPath })(issue);

    expect(result).toMatchObject({ size: 'small', risky: false, decidedBy: 'cloud' });
    expect(cloudUrls).toHaveLength(1);
    expect(cloudUrls[0]!.startsWith(config.compression.proxy)).toBe(true);
    const live = readLive(dbPath);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ ticketId: 7, decidedBy: 'cloud', fallback: true, size: 'small', risky: false });
    expect(live[0]!.reason).toMatch(/timeout|timed out/i);
  });

  it('falls back to the cloud on any other Laya failure, such as a malformed answer', async () => {
    const dbPath = seededDb(10, 10);
    const cloudUrls = stubFetch(() => Promise.resolve(json({ kind: 'nonsense' })), cloudSaysSmall);

    const result = await createTriage(liveConfig(), { shadowDbPath: dbPath })(issue);

    expect(result.decidedBy).toBe('cloud');
    expect(cloudUrls).toHaveLength(1);
    const live = readLive(dbPath);
    expect(live[0]).toMatchObject({ decidedBy: 'cloud', fallback: true });
    expect(live[0]!.reason).toMatch(/malformed/);
  });

  it('lets the rules decide, and still logs, when Laya and the cloud both fail', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dbPath = seededDb(10, 10);
    stubFetch(
      () => Promise.reject(new Error('connection refused')),
      () => Promise.resolve(new Response('down', { status: 503 })),
    );

    const result = await createTriage(liveConfig(), { shadowDbPath: dbPath })(issue);

    expect(result.decidedBy).toBe('rules');
    expect(readLive(dbPath)[0]).toMatchObject({ decidedBy: 'rules', fallback: true });
  });
});

describe('live mode set by hand', () => {
  it('stays in shadow mode, with a warning, when the shadow report is below the gate', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dbPath = seededDb(10, 5);
    const cloudUrls = stubFetch(layaAnswers, cloudSaysSmall);
    const config = liveConfig();
    config.local.laya!.authoritative = false;

    const result = await createTriage(config, { shadowDbPath: dbPath })(issue);

    expect(result.decidedBy).toBe('rules');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('shadow mode'));
    expect(cloudUrls).toEqual([]);
    expect(readLive(dbPath)).toEqual([]);
  });
});
