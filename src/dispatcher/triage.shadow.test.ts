/**
 * Tests for Laya shadow mode: the cloud model answers the same question, Laya's decision is
 * the only one used, and a failed or slow shadow never changes or delays the triage outcome.
 * Laya and the cloud are faked through `fetch` or fakes: no network.
 */

import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import type { LayaConfig } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { LayaAnswer, LayaDecider, LayaQuestion } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import { RuleClassifier } from './classify.js';
import { type CloudAnswer, type CloudDecider, type ShadowRow, type ShadowSink, ShadowStore } from './shadow.js';
import { createTriage, triageIssue } from './triage.js';
import { layaChatReply } from '../providers/laya-chat-stub.js';

const config = testConfig();
const rules = config.dispatcher.rules!;
const classifier = new RuleClassifier(rules);
const settings: LayaConfig = {
  ...config.local.laya!,
  authoritative: true,
  thresholds: { small_below: 0.3, large_at_or_above: 0.7, risk_at_or_above: 0.5 },
};

function issue(): GitHubIssue {
  return { number: 7, title: 'Fix the parser', body: 'Parser crashes on empty input', labels: [], state: 'open' };
}

class FakeLaya implements LayaDecider {
  constructor(
    private readonly difficulty: number,
    private readonly riskProbability: number,
    private readonly down: boolean = false,
  ) {}

  async decide(question: LayaQuestion): Promise<LayaAnswer> {
    if (this.down) throw new ProviderError('ProviderError', 'Laya is unreachable');
    if (question.kind === 'score') return { kind: 'score', score: this.difficulty, probability: 0.9 };
    if (question.kind === 'noul') return { kind: 'noul', probability: this.riskProbability };
    throw new Error('unexpected question');
  }
}

class FakeCloud implements CloudDecider {
  constructor(private readonly answer: () => Promise<CloudAnswer>) {}

  decide(): Promise<CloudAnswer> {
    return this.answer();
  }
}

class RecordingSink implements ShadowSink {
  readonly rows: ShadowRow[] = [];

  save(row: ShadowRow): void {
    this.rows.push(row);
  }
}

const cloudSaysLarge = () => Promise.resolve({ score: 0.9, risky: false });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('shadow mode outcome', () => {
  it('uses Laya\'s decision when the cloud decision differs', async () => {
    const sink = new RecordingSink();
    const outcome = await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0.1, 0.1), settings },
      shadow: { cloud: new FakeCloud(() => Promise.resolve({ score: 0.9, risky: true })), sink },
    });

    expect(outcome).toMatchObject({ size: 'small', risky: false, decidedBy: 'laya' });
    await vi.waitFor(() => expect(sink.rows).toHaveLength(1));
    expect(sink.rows[0]).toMatchObject({
      ticketId: 7,
      layaSize: 'small',
      layaRisky: false,
      cloudSize: 'large',
      cloudRisky: true,
      cloudStatus: 'answered',
      agreed: false,
    });
  });

  it('keeps Laya\'s outcome and saves the shadow as missing when the cloud call throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sink = new RecordingSink();
    const outcome = await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0.5, 0.9), settings },
      shadow: { cloud: new FakeCloud(() => Promise.reject(new ProviderError('ProviderError', 'Headroom down'))), sink },
    });

    expect(outcome).toMatchObject({ size: 'normal', risky: true, decidedBy: 'laya' });
    await vi.waitFor(() => expect(sink.rows).toHaveLength(1));
    expect(sink.rows[0]).toMatchObject({ layaSize: 'normal', layaRisky: true, cloudStatus: 'missing', cloudSize: null, agreed: null });
    expect(warn).toHaveBeenCalled();
  });

  it('keeps Laya\'s outcome when the cloud call fails with a plain error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sink = new RecordingSink();
    const outcome = await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0.1, 0.1), settings },
      shadow: { cloud: new FakeCloud(() => Promise.reject(new TypeError('fetch failed'))), sink },
    });

    expect(outcome).toMatchObject({ size: 'small', decidedBy: 'laya' });
    await vi.waitFor(() => expect(sink.rows).toHaveLength(1));
    expect(sink.rows[0]).toMatchObject({ cloudStatus: 'missing', agreed: null });
  });

  it('returns Laya\'s outcome without waiting for a cloud call that never resolves', async () => {
    const sink = new RecordingSink();
    const outcome = await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0.1, 0.1), settings },
      shadow: { cloud: new FakeCloud(() => new Promise<CloudAnswer>(() => {})), sink },
    });

    expect(outcome).toMatchObject({ size: 'small', decidedBy: 'laya' });
    expect(sink.rows).toHaveLength(0);
  });

  it('saves a row with Laya missing and the agreement unset when only the cloud answers', async () => {
    const sink = new RecordingSink();
    const outcome = await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0, 0, true), settings },
      shadow: { cloud: new FakeCloud(cloudSaysLarge), sink },
    });

    expect(outcome.decidedBy).toBe('rules');
    await vi.waitFor(() => expect(sink.rows).toHaveLength(1));
    expect(sink.rows[0]).toMatchObject({ layaSize: null, layaRisky: null, cloudSize: 'large', cloudStatus: 'answered', agreed: null });
  });

  it('keeps triage working when saving the shadow row fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing: ShadowSink = {
      save() {
        throw new Error('disk full');
      },
    };
    const outcome = await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0.1, 0.1), settings },
      shadow: { cloud: new FakeCloud(cloudSaysLarge), sink: failing },
    });

    expect(outcome).toMatchObject({ size: 'small', risky: false, decidedBy: 'laya' });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not save the row')));
  });

  it('records the triage model on the shadow row', async () => {
    const sink = new RecordingSink();
    await triageIssue(issue(), {
      classifier,
      laya: { decider: new FakeLaya(0.1, 0.1), settings: { ...settings, model: 'gemma', models: { triage: 'qwen' } } },
      shadow: { cloud: new FakeCloud(cloudSaysLarge), sink },
    });

    await vi.waitFor(() => expect(sink.rows).toHaveLength(1));
    expect(sink.rows[0]).toMatchObject({ model: 'qwen' });
  });
});

describe('ShadowStore model column', () => {
  it('reads the model back from shadow and live rows', () => {
    const store = new ShadowStore(join(mkdtempSync(join(tmpdir(), 'laya-model-')), 'laya-shadow.db'));
    const base = { ticketId: 1, layaSize: 'small', layaRisky: false, layaLatencyMs: 1, cloudSize: 'small', cloudRisky: false } as const;
    store.save({ ...base, model: 'gemma', cloudLatencyMs: 1, cloudStatus: 'answered', agreed: true, source: 'live-sample' });
    store.save({ ...base, cloudLatencyMs: 1, cloudStatus: 'answered', agreed: true });
    store.saveLive({ ticketId: 1, model: 'qwen', decidedBy: 'laya', fallback: false, reason: null, size: 'small', risky: false });
    expect(store.rows().map((row) => row.model)).toEqual(['gemma', undefined]);
    expect(store.liveDecisions()[0]).toMatchObject({ model: 'qwen' });
    store.close();
  });

  it('adds the model column to a database saved before models were recorded', () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-model-')), 'laya-shadow.db');
    const old = new DatabaseSync(dbPath);
    old.exec(`CREATE TABLE laya_shadow (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL,
      laya_size TEXT, laya_risky INTEGER, laya_latency_ms INTEGER NOT NULL, cloud_size TEXT, cloud_risky INTEGER,
      cloud_latency_ms INTEGER NOT NULL, cloud_status TEXT NOT NULL, agreed INTEGER, created_at TEXT NOT NULL)`);
    old.close();
    const store = new ShadowStore(dbPath);
    store.save({ ticketId: 2, model: 'gemma', layaSize: 'small', layaRisky: false, layaLatencyMs: 1, cloudSize: 'small',
      cloudRisky: false, cloudLatencyMs: 1, cloudStatus: 'answered', agreed: true });
    expect(store.rows()[0]).toMatchObject({ ticketId: 2, model: 'gemma' });
    store.close();
  });
});

describe('createTriage shadow wiring', () => {
  it('makes no cloud call and writes no database when shadow is off', async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-off-')), 'laya-shadow.db');
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith('/api/tags')) return Response.json({ models: [] });
        urls.push(url);
        return layaChatReply(init, { score: 0.1, scoreProbability: 0.9, noulProbability: 0.1 });
      }),
    );
    const off = { ...config, local: { ...config.local, laya: { ...settings, shadow: false } } };

    await createTriage(off, { shadowDbPath: dbPath })(issue());

    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => url.startsWith(config.local.ollama))).toBe(true);
    expect(existsSync(dbPath)).toBe(false);
  });

  it('sends the cloud call to the Headroom proxy and the Laya call to the Laya service', async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-on-')), 'laya-shadow.db');
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith('/api/tags')) return Response.json({ models: [] });
        urls.push(url);
        if (url.includes('/v1/messages')) {
          return Response.json({ content: [{ type: 'text', text: '{"score":0.9,"risky":true}' }] });
        }
        return layaChatReply(init, { score: 0.1, scoreProbability: 0.9, noulProbability: 0.1 });
      }),
    );
    const on = { ...config, local: { ...config.local, laya: { ...settings, shadow: true } } };

    const outcome = await createTriage(on, { shadowDbPath: dbPath })(issue());

    const proxy = config.compression.proxy.replace(/\/+$/, '');
    const cloudUrls = urls.filter((url) => url.includes('/v1/messages'));
    const layaUrls = urls.filter((url) => url.endsWith('/api/chat'));
    expect(cloudUrls).toHaveLength(1);
    expect(cloudUrls[0].startsWith(proxy)).toBe(true);
    expect(cloudUrls[0].endsWith('/v1/messages')).toBe(true);
    expect(layaUrls.length).toBeGreaterThan(0);
    expect(layaUrls.every((url) => url.startsWith(config.local.ollama.replace(/\/+$/, '')) && !url.startsWith(proxy))).toBe(true);
    expect(outcome).toMatchObject({ size: 'small', decidedBy: 'laya' });

    const store = new ShadowStore(dbPath);
    await vi.waitFor(() => expect(store.rows()).toHaveLength(1));
    expect(store.rows()[0]).toMatchObject({ layaSize: 'small', cloudSize: 'large', cloudStatus: 'answered', agreed: false });
    store.close();
  });
});
