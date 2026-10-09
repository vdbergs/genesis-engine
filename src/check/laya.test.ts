import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import type { GenesisConfig } from '../config/index.js';
import { ShadowStore, type ShadowKind, type ShadowRow } from '../dispatcher/shadow.js';
import { printChecks, type CheckReport } from './index.js';
import { buildLayaLine, checkLaya, readLayaLogs } from './laya.js';

const NOW = Date.parse('2026-10-08T12:00:00.000Z');
const hoursAgo = (hours: number): string => new Date(NOW - hours * 60 * 60 * 1000).toISOString();
const OLLAMA_DOWN = 'Ollama unreachable at http://127.0.0.1:11434 (fetch failed)';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'genesis-laya-check-'));
}

function configWith(laya: Partial<NonNullable<GenesisConfig['local']['laya']>>): GenesisConfig {
  const config = testConfig();
  config.local.laya = { ...config.local.laya!, ...laya };
  return config;
}

function shadowRow(kind: ShadowKind, agreed: boolean | null, hours: number): ShadowRow {
  return {
    kind,
    createdAt: hoursAgo(hours),
    ticketId: 1,
    layaSize: 'small',
    layaRisky: false,
    layaLatencyMs: 10,
    cloudSize: 'small',
    cloudRisky: false,
    cloudLatencyMs: 20,
    cloudStatus: 'answered',
    agreed,
  };
}

function seedRows(store: ShadowStore, kind: ShadowKind, agreed: number, disagreed: number): void {
  for (let i = 0; i < agreed; i++) store.save(shadowRow(kind, true, 1 + i * 0.1));
  for (let i = 0; i < disagreed; i++) store.save(shadowRow(kind, false, 2 + i * 0.1));
}

function event(role: string, fallback: boolean, detail: string, hours: number): string {
  return JSON.stringify({ kind: 'laya_decision', factory: 'f', issue: 1, role, fallback, detail, timestamp: NOW - hours * 3600_000 });
}

/** Fixture: triage 3/4 agreed, routing 9/10, pass/fail 1/1; fallbacks 2 triage, 3 routing, 1 pass/fail. */
function fixture(): { dbPath: string; eventsDir: string } {
  const dir = tempDir();
  const dbPath = join(dir, 'laya-shadow.db');
  const store = new ShadowStore(dbPath);
  seedRows(store, 'triage', 3, 1);
  seedRows(store, 'routing', 9, 1);
  seedRows(store, 'pass_fail', 1, 0);
  store.save(shadowRow('triage', null, 1)); // no verdict: not a sample
  store.save(shadowRow('triage', false, 30)); // outside the window
  for (const reason of [OLLAMA_DOWN, 'Ollama at http://127.0.0.1:11434 answered 500']) {
    store.saveLive({ ticketId: 1, decidedBy: 'cloud', fallback: true, reason, size: 'small', risky: false, createdAt: hoursAgo(3) });
  }
  store.saveLive({ ticketId: 2, decidedBy: 'cloud', fallback: true, reason: 'Laya reply malformed', size: 'small', risky: false, createdAt: hoursAgo(3) });
  store.saveLive({ ticketId: 3, decidedBy: 'cloud', fallback: true, reason: OLLAMA_DOWN, size: 'small', risky: false, createdAt: hoursAgo(40) });
  store.saveLive({ ticketId: 4, decidedBy: 'laya', fallback: false, reason: null, size: 'small', risky: false, createdAt: hoursAgo(1) });
  store.close();

  const lines = [
    ...[1, 2, 3].map((h) => event('routing', true, OLLAMA_DOWN, h)),
    event('routing', true, 'Laya reply malformed', 1),
    event('routing', true, OLLAMA_DOWN, 30),
    event('pass_fail', true, OLLAMA_DOWN, 2),
    event('pass_fail', false, 'Laya passed', 2),
  ];
  writeFileSync(join(dir, 'events.2026-10-08.jsonl'), lines.slice(0, 5).join('\n') + '\n');
  writeFileSync(join(dir, 'events.2026-10-07.jsonl'), lines.slice(5).join('\n') + '\n');
  appendFileSync(join(dir, 'events.2026-10-08.jsonl'), 'not json\n');
  return { dbPath, eventsDir: dir };
}

describe('Laya line', () => {
  it('reports mode, agreement and fallbacks for each decision type', () => {
    const { dbPath, eventsDir } = fixture();
    const config = configWith({ triage_mode: 'live', routing_mode: 'live', passfail_mode: 'shadow' });
    const status = buildLayaLine(config, readLayaLogs(dbPath, eventsDir, NOW), NOW);
    expect(status).toEqual({
      triage: { mode: 'live', agreement: 0.75, samples: 4, fallbacks: 2, timeouts: 0, unreachable: 2 },
      routing: { mode: 'live', agreement: 0.9, samples: 10, fallbacks: 3, timeouts: 0, unreachable: 3 },
      pass_fail: { mode: 'shadow', agreement: 1, samples: 1, fallbacks: 1, timeouts: 0, unreachable: 1 },
    });
  });

  it('counts timeouts separately from unreachable fallbacks', () => {
    const dir = tempDir();
    const dbPath = join(dir, 'laya-shadow.db');
    const store = new ShadowStore(dbPath);
    seedRows(store, 'triage', 1, 0);
    const timeout = 'Laya timed out after 10000ms (triage)';
    for (const reason of [timeout, timeout, OLLAMA_DOWN]) {
      store.saveLive({ ticketId: 1, decidedBy: 'cloud', fallback: true, reason, size: 'small', risky: false, createdAt: hoursAgo(2) });
    }
    store.close();
    const lines = [event('routing', true, 'Laya timed out after 10000ms (routing)', 1), event('routing', true, OLLAMA_DOWN, 1)];
    writeFileSync(join(dir, 'events.2026-10-08.jsonl'), lines.join('\n') + '\n');

    const status = buildLayaLine(configWith({}), readLayaLogs(dbPath, dir, NOW), NOW);
    expect(status.triage).toMatchObject({ fallbacks: 3, timeouts: 2, unreachable: 1 });
    expect(status.routing).toMatchObject({ fallbacks: 2, timeouts: 1, unreachable: 1 });
    const line = checkLaya(configWith({}), { dbPath, eventsDir: dir }, NOW).message;
    expect(line).toContain('triage shadow 100% (1 samples, 1 unreachable, 2 timeouts)');
  });

  it('defaults routing and pass/fail to shadow when their modes are not set', () => {
    const { dbPath, eventsDir } = fixture();
    const config = configWith({ triage_mode: 'live', routing_mode: undefined, passfail_mode: undefined });
    const status = buildLayaLine(config, readLayaLogs(dbPath, eventsDir, NOW), NOW);
    expect([status.triage.mode, status.routing.mode, status.pass_fail.mode]).toEqual(['live', 'shadow', 'shadow']);
  });

  it('warns with a non-ok status when agreement is below the threshold', () => {
    const { dbPath, eventsDir } = fixture();
    const result = checkLaya(configWith({ triage_mode: 'live' }), { dbPath, eventsDir }, NOW);
    expect(result.ok).toBe(false);
    expect(result.warn).toBe(true);
    expect(result.message).toBe(
      '⚠ triage live 75% (4 samples, 2 unreachable, 0 timeouts) | routing shadow 90% (10 samples, 3 unreachable, 0 timeouts) | pass/fail shadow 100% (1 samples, 1 unreachable, 0 timeouts)',
    );
  });

  it('is ok when every rate meets the threshold, and the warning does not fail the report', () => {
    const { dbPath, eventsDir } = fixture();
    expect(checkLaya(configWith({ live_min_agreement: 0.75 }), { dbPath, eventsDir }, NOW)).toMatchObject({ ok: true });
    expect(checkLaya(configWith({ live_min_agreement: 0.75 }), { dbPath, eventsDir }, NOW).warn).toBeUndefined();

    const report: CheckReport = {
      config: { ok: true, message: 'c' },
      headroom: { ok: true, message: 'h' },
      local: { ok: true, message: 'l' },
      claude: { ok: true, message: 'c' },
      github: { ok: true, message: 'g' },
      savings: { ok: true, message: 'no data' },
      rounds: { ok: true, message: 'no failed rounds in 7 days' },
      outages: { ok: true, message: 'no headroom outages in 7 days' },
      laya: checkLaya(configWith({}), { dbPath, eventsDir }, NOW),
      loop: { ok: true, message: 'loop: not running' },
      needsYou: { ok: true, message: 'none in the last 7 days' },
      snapshots: { ok: true, message: 'none yet' },
      all_ok: true,
    };
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(printChecks(report)).toBe(0);
      expect(spy.mock.calls.map((call) => String(call[0])).join('')).toMatch(/laya +warn +⚠ triage shadow 75%/);
    } finally {
      spy.mockRestore();
    }
  });

  it('says no data when the logs are missing, unreadable or empty', () => {
    const dir = tempDir();
    const config = configWith({});
    const expected = 'triage shadow, no data | routing shadow, no data | pass/fail shadow, no data';
    expect(checkLaya(config, { dbPath: join(dir, 'missing.db'), eventsDir: join(dir, 'nope') }, NOW)).toEqual({ ok: true, message: expected });

    const corrupt = join(dir, 'corrupt.db');
    writeFileSync(corrupt, 'this is not sqlite');
    expect(checkLaya(config, { dbPath: corrupt, eventsDir: dir }, NOW)).toEqual({ ok: true, message: expected });

    const empty = join(dir, 'empty.db');
    new ShadowStore(empty).close();
    expect(checkLaya(config, { dbPath: empty, eventsDir: dir }, NOW)).toEqual({ ok: true, message: expected });
  });

  it('is not set up without local.laya', () => {
    const config = testConfig();
    delete config.local.laya;
    expect(checkLaya(config, { dbPath: 'x.db', eventsDir: 'x' }, NOW)).toEqual({ ok: true, message: 'not set up' });
  });
});
