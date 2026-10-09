/**
 * Tests for the Laya drift watch in live triage: a share of Laya's live decisions is also asked of the cloud
 * and saved as shadow rows, and when agreement over the last N live samples falls below the threshold the
 * config goes back to shadow with exactly one needs-you event. Laya is faked through `fetch`, the cloud by a
 * fake `CloudDecider`, and the config is a temp copy of the shipped file.
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildLayaReport, runLayaReport } from '../commands/laya.js';
import { loadConfig } from '../config/load.js';
import { testConfig } from '../config/test-config.js';
import type { GenesisConfig } from '../config/types.js';
import { FakeEventLog } from '../events/fake.js';
import type { GitHubIssue } from '../github/types.js';
import { ShadowStore, type CloudAnswer, type CloudDecider, type ShadowRow } from './shadow.js';
import { createTriage, type Triage } from './triage.js';
import { layaChatReply } from '../providers/laya-chat-stub.js';

const SHIPPED_CONFIG = fileURLToPath(new URL('../../genesis.config.yaml', import.meta.url));

const issue = (number: number): GitHubIssue => ({ number, title: 'Fix the parser', body: 'Parser crashes', labels: [], state: 'open' });

/** Laya says large and risky, so the cloud agrees with `AGREE` and disagrees with `DISAGREE`. */
const AGREE: CloudAnswer = { score: 0.9, risky: true };
const DISAGREE: CloudAnswer = { score: 0.1, risky: false };

function stubLaya(): void {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/api/tags')) return json({ models: [] });
      if (!target.endsWith('/api/chat')) throw new Error(`unexpected fetch to ${target}`);
      return layaChatReply(init, { score: 0.9, scoreProbability: 0.9, noulProbability: 0.8 });
    }),
  );
}

/** A cloud that gives the queued answers in order, then `rest`. */
function fakeCloud(answers: (CloudAnswer | Error)[], rest: CloudAnswer | Error = AGREE): CloudDecider & { calls: number } {
  const cloud = {
    calls: 0,
    decide: () => {
      cloud.calls += 1;
      const next = answers.shift() ?? rest;
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
  return cloud;
}

function shadowRows(samples: number): ShadowRow[] {
  return Array.from({ length: samples }, (_, i) => ({
    kind: 'triage' as const,
    ticketId: 1000 + i,
    layaSize: 'small' as const,
    layaRisky: false,
    layaLatencyMs: 10,
    cloudSize: 'small' as const,
    cloudRisky: false,
    cloudLatencyMs: 10,
    cloudStatus: 'answered' as const,
    agreed: true,
  }));
}

interface Setup {
  dir: string;
  dbPath: string;
  configPath: string;
  config: GenesisConfig;
}

function setup(options: { rate?: number; window?: number; minAgreement?: number; seeded?: number } = {}): Setup {
  const dir = mkdtempSync(join(tmpdir(), 'laya-drift-'));
  const dbPath = join(dir, 'laya-shadow.db');
  const store = new ShadowStore(dbPath);
  for (const row of shadowRows(options.seeded ?? 10)) store.save(row);
  store.close();

  const configPath = join(dir, 'genesis.config.yaml');
  writeFileSync(configPath, readFileSync(SHIPPED_CONFIG, 'utf8').replace(/triage_mode: shadow/, 'triage_mode: live'));
  expect(loadConfig(configPath).local.laya?.triage_mode).toBe('live');

  const config = testConfig();
  config.local.laya = {
    ...config.local.laya!,
    triage_mode: 'live',
    authoritative: false,
    shadow: false,
    live_min_agreement: 0.9,
    live_min_samples: 5,
    live_sample_rate: options.rate ?? 1,
    live_drift_window: options.window ?? 4,
    live_drift_min_agreement: options.minAgreement ?? 0.75,
    thresholds: { small_below: 0.3, large_at_or_above: 0.7, risk_at_or_above: 0.5 },
  };
  return { dir, dbPath, configPath, config };
}

function readStore<T>(dbPath: string, read: (store: ShadowStore) => T): T {
  const store = new ShadowStore(dbPath);
  try {
    return read(store);
  } finally {
    store.close();
  }
}

/** Shadow rows written by live sampling. */
const sampledRows = (dbPath: string) => readStore(dbPath, (store) => store.rows().filter((row) => row.source === 'live-sample'));

async function runTriages(triage: Triage, from: number, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    expect(await triage(issue(from + i))).toMatchObject({ decidedBy: 'laya', size: 'large', risky: true });
  }
  await triage.drift!.idle();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('live sampling', () => {
  it('at a rate of 1, every live Laya decision writes a paired triage row', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ rate: 1, window: 50 });
    const cloud = fakeCloud([]);
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud, notify: vi.fn() });

    await runTriages(triage, 1, 5);

    expect(cloud.calls).toBe(5);
    const rows = sampledRows(dbPath);
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.ticketId)).toEqual([1, 2, 3, 4, 5]);
    expect(rows[0]).toMatchObject({ kind: 'triage', layaSize: 'large', layaRisky: true, cloudStatus: 'answered', agreed: true });
    expect(readStore(dbPath, (store) => store.liveDecisions())).toHaveLength(5);
  });

  it('at a rate of 0, no row is written and the cloud is never called', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ rate: 0 });
    const cloud = fakeCloud([]);
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud, notify: vi.fn() });

    await runTriages(triage, 1, 5);

    expect(cloud.calls).toBe(0);
    expect(sampledRows(dbPath)).toEqual([]);
  });

  it('keeps Laya\'s decision and writes nothing when the sampled cloud call fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubLaya();
    const { dbPath, configPath, config } = setup({ rate: 1 });
    const cloud = fakeCloud([new Error('connection refused'), new Error('The operation was aborted due to timeout')]);
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud, notify: vi.fn() });

    await runTriages(triage, 1, 2);

    expect(cloud.calls).toBe(2);
    expect(sampledRows(dbPath)).toEqual([]);
    expect(triage.drift!.samples).toBe(0);
  });
});

describe('drift', () => {
  it('below the threshold, switches the config to shadow and sends exactly one needs-you event', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ window: 4, minAgreement: 0.75 });
    const cloud = fakeCloud([AGREE, DISAGREE, AGREE, DISAGREE], DISAGREE);
    const notify = vi.fn();
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud, notify });

    await runTriages(triage, 1, 4);

    expect(triage.drift!.tripped).toBe(true);
    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('shadow');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain('switched back to shadow');
    expect(notify.mock.calls[0]![0]).toContain('50.0%');
    expect(notify.mock.calls[0]![0]).toContain('75.0%');

    // The next triage runs in shadow mode: the rules decide (authoritative is off) and nothing is logged as live.
    const callsAtTrip = cloud.calls;
    const liveAtTrip = readStore(dbPath, (store) => store.liveDecisions()).length;
    for (let i = 0; i < 6; i++) {
      expect((await triage(issue(10 + i))).decidedBy).toBe('rules');
    }
    for (let i = 0; i < 4; i++) {
      triage.drift!.sample(issue(20 + i), { status: 'answered', difficulty: { score: 0.9, probability: 0.9 }, risk: { probability: 0.8 } }, 5);
    }
    await triage.drift!.idle();

    expect(cloud.calls).toBe(callsAtTrip);
    expect(readStore(dbPath, (store) => store.liveDecisions())).toHaveLength(liveAtTrip);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('sends one event even when concurrent samples cross the threshold together', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ window: 4, minAgreement: 0.75 });
    const cloud = fakeCloud([], DISAGREE);
    const notify = vi.fn();
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud, notify });

    await Promise.all(Array.from({ length: 8 }, (_, i) => triage(issue(i + 1))));
    await triage.drift!.idle();

    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('shadow');
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('says the revert failed, once, when the config cannot be written', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubLaya();
    const { dir, dbPath, config } = setup({ window: 4, minAgreement: 0.75 });
    const cloud = fakeCloud([], DISAGREE);
    const notify = vi.fn();
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath: join(dir, 'missing.yaml'), cloud, notify });

    await runTriages(triage, 1, 4);
    for (let i = 0; i < 4; i++) {
      triage.drift!.sample(issue(20 + i), { status: 'answered', difficulty: { score: 0.9, probability: 0.9 }, risk: { probability: 0.8 } }, 5);
    }
    await triage.drift!.idle();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatch(/revert to shadow failed/);
    expect(notify.mock.calls[0]![0]).toContain('0.0%');
    expect(notify.mock.calls[0]![0]).toContain('75.0%');
  });

  it.each([
    ['exactly at the threshold', [AGREE, AGREE, AGREE, DISAGREE]],
    ['above the threshold', [AGREE, AGREE, AGREE, AGREE]],
  ])('%s, leaves the mode live and sends no event', async (_label, answers) => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ window: 4, minAgreement: 0.75 });
    const notify = vi.fn();
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud: fakeCloud([...answers]), notify });

    await runTriages(triage, 1, 4);

    expect(triage.drift!.tripped).toBe(false);
    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('live');
    expect(notify).not.toHaveBeenCalled();
    expect((await triage(issue(9))).decidedBy).toBe('laya');
  });

  it('counts live samples only, never shadow-mode rows', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ window: 50, minAgreement: 0.85, seeded: 50 });
    const notify = vi.fn();
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud: fakeCloud([], DISAGREE), notify });

    await runTriages(triage, 1, 10);

    expect(triage.drift!.samples).toBe(10);
    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('live');
    expect(notify).not.toHaveBeenCalled();

    await runTriages(triage, 11, 40);

    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('shadow');
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('carries the window over from earlier runs\' saved samples', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ window: 50, minAgreement: 0.85, seeded: 50 });
    // The start-up gate reads shadow-mode rows only, so the disagreeing samples below never close it.
    const notify = vi.fn();

    // Each run (one process) samples a handful of decisions; the window fills across runs.
    for (let run = 0; run < 4; run++) {
      const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud: fakeCloud([], DISAGREE), notify });
      expect(triage.drift!.samples).toBe(run * 12);
      await runTriages(triage, 1 + run * 12, 12);
    }
    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('live');
    expect(notify).not.toHaveBeenCalled();

    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud: fakeCloud([], DISAGREE), notify });
    expect(triage.drift!.samples).toBe(48);
    await runTriages(triage, 100, 2);

    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('shadow');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain('over the last 50 live samples');
  });

  it('ignores live samples saved before the latest shadow-mode row', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ window: 4, minAgreement: 0.75 });
    const first = createTriage(config, { shadowDbPath: dbPath, configPath, cloud: fakeCloud([], DISAGREE), notify: vi.fn() });
    await runTriages(first, 1, 2);
    expect(readStore(dbPath, (store) => store.liveSamples(4))).toHaveLength(2);
    // Laya went back to shadow mode for a while before this run went live again.
    readStore(dbPath, (store) => store.save(shadowRows(1)[0]!));

    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud: fakeCloud([]), notify: vi.fn() });
    expect(triage.drift!.samples).toBe(0);
    expect(readStore(dbPath, (store) => store.liveSamples(4))).toEqual([]);
  });

  it('after a trip, going live again with no new shadow-mode rows keeps the drifted window and trips once more', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ window: 4, minAgreement: 0.75 });
    const notify = vi.fn();
    const first = createTriage(config, { shadowDbPath: dbPath, configPath, cloud: fakeCloud([], DISAGREE), notify });
    await runTriages(first, 1, 4);
    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('shadow');
    expect(notify).toHaveBeenCalledTimes(1);

    // The owner goes live again straight away: the gate passes on the shadow-mode rows alone.
    writeFileSync(configPath, readFileSync(configPath, 'utf8').replace(/triage_mode: shadow/, 'triage_mode: live'));
    const again = createTriage(config, { shadowDbPath: dbPath, configPath, cloud: fakeCloud([], DISAGREE), notify });
    expect(again.drift!.samples).toBe(4);
    await runTriages(again, 10, 1);

    expect(again.drift!.tripped).toBe(true);
    expect(loadConfig(configPath).local.laya?.triage_mode).toBe('shadow');
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe('agreement report', () => {
  it('reads the sampled live entries as triage samples', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ rate: 1, window: 50, seeded: 10 });
    const triage = createTriage(config, {
      shadowDbPath: dbPath,
      configPath,
      cloud: fakeCloud([AGREE, DISAGREE, AGREE, AGREE]),
      notify: vi.fn(),
    });
    await runTriages(triage, 1, 4);

    const report = buildLayaReport(sampledRows(dbPath));
    expect(report.kinds.triage).toMatchObject({ samples: 4, agreed: 3, rate: 0.75 });
    expect(report.disagreements).toEqual([
      expect.objectContaining({ ticketId: 2, kind: 'triage', laya: 'large, risky', cloud: 'small, not risky' }),
    ]);

    const lines: string[] = [];
    runLayaReport(dbPath, {}, (line) => lines.push(line));
    expect(lines).toContain('Triage agreement: 92.9% (13 of 14 samples)');
  });
});

describe('drift reason', () => {
  it('records spot_check_drift in the event log when the watch trips', async () => {
    stubLaya();
    const { dbPath, configPath, config } = setup({ rate: 1, window: 4, minAgreement: 0.75 });
    const cloud = fakeCloud([DISAGREE, DISAGREE, DISAGREE, DISAGREE]);
    const events = new FakeEventLog();
    const triage = createTriage(config, { shadowDbPath: dbPath, configPath, cloud, notify: vi.fn(), eventLog: events, factory: 'f1' });

    await runTriages(triage, 1, 4);

    expect(triage.drift!.tripped).toBe(true);
    const drift = events.getEvents().filter((e) => e.kind === 'laya_decision');
    expect(drift).toHaveLength(1);
    expect(drift[0]).toMatchObject({ role: 'triage', fallback: false, fallbackReason: 'spot_check_drift' });
  });
});
