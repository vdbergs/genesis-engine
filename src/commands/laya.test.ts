/** Tests for `genesis laya report`: per-kind agreement rates, disagreements, filters and JSON from a seeded table. */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as clientFactory from '../providers/client-factory.js';
import { ShadowStore, type ShadowKind, type ShadowRow } from '../dispatcher/shadow.js';
import { loadConfig } from '../config/index.js';
import { parseLayaReportArgs, runLayaMode, runLayaReport, runLayaStatus, type LayaReportOptions } from './laya.js';

vi.mock('../providers/client-factory.js', () => ({
  createLocalModelClient: vi.fn(),
  createModelClient: vi.fn(),
}));

function row(ticketId: number, agreed: boolean | null, kind: ShadowKind, createdAt: string, size: ShadowRow['layaSize'] = 'small'): ShadowRow {
  return {
    kind,
    createdAt,
    ticketId,
    layaSize: size,
    layaRisky: false,
    layaLatencyMs: 100 * ticketId,
    cloudSize: agreed === false ? 'large' : size,
    cloudRisky: false,
    cloudLatencyMs: 1000,
    cloudStatus: agreed === null ? 'missing' : 'answered',
    agreed,
  };
}

function seed(rows: ShadowRow[]): string {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-report-')), 'laya-shadow.db');
  const store = new ShadowStore(dbPath);
  for (const item of rows) store.save(item);
  store.close();
  return dbPath;
}

function report(dbPath: string, options: LayaReportOptions = {}): string[] {
  const lines: string[] = [];
  runLayaReport(dbPath, options, (line) => lines.push(line));
  return lines;
}

function day(n: number): string {
  return `2026-10-${String(n).padStart(2, '0')}T12:00:00.000Z`;
}

/** The documented JSON schema (docs/local-first-workflow.md), checked by hand. */
function checkSchema(value: unknown): string[] {
  const errors: string[] = [];
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const nullableNumber = (v: unknown) => v === null || typeof v === 'number';
  if (!isObject(value)) return ['report is not an object'];
  if (value.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (typeof value.total !== 'number') errors.push('total must be a number');
  if (!isObject(value.kinds)) {
    errors.push('kinds must be an object');
  } else {
    for (const kind of ['triage', 'routing', 'pass_fail']) {
      const k = value.kinds[kind];
      if (!isObject(k) || typeof k.samples !== 'number' || typeof k.agreed !== 'number' || !nullableNumber(k.rate)) {
        errors.push(`kinds.${kind} needs samples, agreed and a nullable rate`);
      }
    }
  }
  if (!Array.isArray(value.disagreements)) {
    errors.push('disagreements must be an array');
  } else {
    for (const d of value.disagreements) {
      if (
        !isObject(d) ||
        typeof d.ticketId !== 'number' ||
        !['triage', 'routing', 'pass_fail'].includes(d.kind as string) ||
        typeof d.laya !== 'string' ||
        typeof d.cloud !== 'string' ||
        typeof d.at !== 'string'
      ) {
        errors.push('a disagreement needs ticketId, kind, laya, cloud and at');
      }
    }
  }
  const latency = value.medianLatencyMs;
  if (!isObject(latency) || !nullableNumber(latency.laya) || !nullableNumber(latency.cloud)) {
    errors.push('medianLatencyMs needs nullable laya and cloud');
  }
  return errors;
}

afterEach(() => {
  process.exitCode = undefined;
  vi.unstubAllGlobals();
});

describe('genesis laya report', () => {
  const tenTriage = Array.from({ length: 10 }, (_, i) => row(i + 1, i >= 2, 'triage', day(i + 1)));

  it('shows 80% from 10 samples for 10 triage rows with 8 agreeing', () => {
    const dbPath = seed(tenTriage);
    const text = report(dbPath).join('\n');
    expect(text).toContain('Triage agreement: 80.0% (8 of 10 samples)');
    expect(text).toContain('Routing agreement: no samples yet');

    const json = JSON.parse(report(dbPath, { json: true })[0]!);
    expect(json.kinds.triage).toMatchObject({ samples: 10, agreed: 8, rate: 0.8 });
  });

  it('works out triage, routing and pass/fail rates on their own', () => {
    const dbPath = seed([
      row(1, true, 'triage', day(1)),
      row(2, false, 'triage', day(2)),
      row(3, true, 'routing', day(3)),
      row(4, true, 'routing', day(4)),
      row(5, true, 'routing', day(5)),
      row(6, false, 'routing', day(6)),
      row(7, false, 'pass_fail', day(7)),
      row(8, null, 'pass_fail', day(8)),
    ]);
    const json = JSON.parse(report(dbPath, { json: true })[0]!);
    expect(json.kinds.triage).toMatchObject({ samples: 2, agreed: 1, rate: 0.5 });
    expect(json.kinds.routing).toMatchObject({ samples: 4, agreed: 3, rate: 0.75 });
    expect(json.kinds.pass_fail).toMatchObject({ samples: 1, agreed: 0, rate: 0 });
  });

  it('counts only the newest rows with --last, whatever order they were saved in', () => {
    const order = [5, 1, 8, 3, 7, 2, 6, 4];
    const dbPath = seed(order.map((n) => row(n, n > 4, 'triage', day(n))));
    const json = JSON.parse(report(dbPath, { last: 5, json: true })[0]!);
    // The 5 newest are tickets 4..8: 4 disagrees, 5..8 agree.
    expect(json.total).toBe(5);
    expect(json.kinds.triage).toMatchObject({ samples: 5, agreed: 4, rate: 0.8 });
  });

  it('counts only rows on or after the --since date', () => {
    const dbPath = seed(tenTriage);
    const json = JSON.parse(report(dbPath, { since: '2026-10-09', json: true })[0]!);
    expect(json.total).toBe(2);
  });

  it('rejects an unreadable --since date with exit code 1', () => {
    const lines = report(seed(tenTriage), { since: 'not-a-date' });
    expect(lines[0]).toContain('--since');
    expect(process.exitCode).toBe(1);
  });

  it('lists disagreements newest first with ticket, Laya and cloud decisions', () => {
    const dbPath = seed([
      row(3, false, 'triage', day(1), 'normal'),
      row(9, false, 'triage', day(5)),
      row(4, true, 'triage', day(6)),
    ]);
    const lines = report(dbPath);
    const at9 = lines.findIndex((line) => line.includes('#9'));
    const at3 = lines.findIndex((line) => line.includes('#3'));
    expect(at9).toBeGreaterThan(-1);
    expect(at9).toBeLessThan(at3);
    expect(lines[at3]).toContain('Laya normal, not risky; cloud large, not risky');
    expect(lines.join('\n')).not.toContain('#4');
  });

  it('prints JSON that matches the documented schema', () => {
    const dbPath = seed([...tenTriage, row(11, false, 'routing', day(11)), row(12, true, 'pass_fail', day(12))]);
    const parsed: unknown = JSON.parse(report(dbPath, { json: true })[0]!);
    expect(checkSchema(parsed)).toEqual([]);
    expect(checkSchema({ schemaVersion: 1 })).not.toEqual([]);
  });

  it('prints a message and exits 0 for a missing database or an empty table', () => {
    const missing = join(mkdtempSync(join(tmpdir(), 'laya-empty-')), 'missing.db');
    expect(report(missing)[0]!.toLowerCase()).toContain('no shadow records yet');
    expect(report(seed([]))[0]!.toLowerCase()).toContain('no shadow records yet');
    expect(process.exitCode).toBeUndefined();
  });

  it('makes no model calls, local or cloud', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    report(seed(tenTriage));
    report(seed(tenTriage), { json: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(vi.mocked(clientFactory.createLocalModelClient)).not.toHaveBeenCalled();
    expect(vi.mocked(clientFactory.createModelClient)).not.toHaveBeenCalled();
  });

  it('reads a database saved before rows had a kind as triage rows', () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-old-')), 'laya-shadow.db');
    const old = new DatabaseSync(dbPath);
    old.exec(`CREATE TABLE laya_shadow (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, laya_size TEXT, laya_risky INTEGER,
      laya_latency_ms REAL NOT NULL, cloud_size TEXT, cloud_risky INTEGER, cloud_latency_ms REAL NOT NULL,
      cloud_status TEXT NOT NULL, agreed INTEGER, created_at TEXT NOT NULL)`);
    old.exec(`INSERT INTO laya_shadow (ticket_id, laya_size, laya_risky, laya_latency_ms, cloud_size, cloud_risky,
      cloud_latency_ms, cloud_status, agreed, created_at) VALUES (1, 'small', 0, 10, 'small', 0, 20, 'answered', 1, '${day(1)}')`);
    old.close();

    const json = JSON.parse(report(dbPath, { json: true })[0]!);
    expect(json.kinds.triage).toMatchObject({ samples: 1, agreed: 1, rate: 1 });
  });

  it('groups agreement by decision type and then by model', () => {
    const dbPath = seed([
      { ...row(1, true, 'triage', day(1)), model: 'gemma' },
      { ...row(2, false, 'triage', day(2)), model: 'gemma' },
      { ...row(3, true, 'triage', day(3)), model: 'qwen' },
      { ...row(4, true, 'routing', day(4)), model: 'qwen' },
      { ...row(5, false, 'routing', day(5)), model: 'qwen' },
      row(6, true, 'routing', day(6)),
    ]);
    const json = JSON.parse(report(dbPath, { json: true })[0]!);
    expect(json.kinds.triage.models).toEqual({
      gemma: { samples: 2, agreed: 1, rate: 0.5 },
      qwen: { samples: 1, agreed: 1, rate: 1 },
    });
    expect(json.kinds.routing.models).toEqual({
      qwen: { samples: 2, agreed: 1, rate: 0.5 },
      unknown: { samples: 1, agreed: 1, rate: 1 },
    });
    expect(json.kinds.pass_fail.models).toEqual({});

    const lines = report(dbPath);
    expect(lines).toContain('  gemma: 50.0% (1 of 2 samples)');
    expect(lines).toContain('  qwen: 100.0% (1 of 1 samples)');
    expect(lines).toContain('  qwen: 50.0% (1 of 2 samples)');
    expect(lines).toContain('  unknown: 100.0% (1 of 1 samples)');
  });

  it('reads --last, --since and --json from the command line', () => {
    expect(parseLayaReportArgs(['--last', '5', '--since', '2026-10-01', '--json'])).toEqual({
      last: 5,
      since: '2026-10-01',
      json: true,
    });
    expect(parseLayaReportArgs([])).toEqual({});
    expect(parseLayaReportArgs(['--last', 'x'])).toBeUndefined();
    expect(parseLayaReportArgs(['--since'])).toBeUndefined();
    expect(parseLayaReportArgs(['--bogus'])).toBeUndefined();
  });
});

describe('runLayaMode', () => {
  const shipped = readFileSync(join(process.cwd(), 'genesis.config.yaml'), 'utf8');

  function setup(samples: number, agreed: number, kind: ShadowKind = 'triage'): { configPath: string; dbPath: string; lines: string[] } {
    const rows = Array.from({ length: samples }, (_, i) => row(i + 1, i < agreed, kind, '2026-10-01T00:00:00Z'));
    const configPath = join(mkdtempSync(join(tmpdir(), 'laya-mode-')), 'genesis.config.yaml');
    writeFileSync(configPath, shipped);
    return { configPath, dbPath: seed(rows), lines: [] };
  }

  afterEach(() => {
    process.exitCode = undefined;
  });

  it('refuses live below the agreement threshold, giving the rate and the threshold', () => {
    const { configPath, dbPath, lines } = setup(100, 80);
    runLayaMode('triage', 'live', configPath, dbPath, (line) => lines.push(line));
    expect(lines.join(' ')).toMatch(/80\.0%.*90\.0%/);
    expect(process.exitCode).toBe(1);
    expect(readFileSync(configPath, 'utf8')).toBe(shipped);
  });

  it('refuses live with too few samples even at 100% agreement', () => {
    const { configPath, dbPath, lines } = setup(10, 10);
    runLayaMode('triage', 'live', configPath, dbPath, (line) => lines.push(line));
    expect(lines.join(' ')).toMatch(/10 samples.*50/);
    expect(process.exitCode).toBe(1);
    expect(readFileSync(configPath, 'utf8')).toBe(shipped);
  });

  it('writes live when the gate passes, and shadow always switches back', () => {
    const { configPath, dbPath, lines } = setup(50, 50);
    runLayaMode('triage', 'live', configPath, dbPath, (line) => lines.push(line));
    expect(process.exitCode).toBeUndefined();
    expect(readFileSync(configPath, 'utf8')).toMatch(/triage_mode: live/);

    runLayaMode('triage', 'shadow', configPath, join(tmpdir(), 'no-such-laya.db'), (line) => lines.push(line));
    expect(readFileSync(configPath, 'utf8')).toMatch(/triage_mode: shadow/);
  });

  it('rejects an unknown mode or kind', () => {
    const { configPath, dbPath, lines } = setup(1, 1);
    runLayaMode('triage', 'maybe', configPath, dbPath, (line) => lines.push(line));
    runLayaMode('planning', 'live', configPath, dbPath, (line) => lines.push(line));
    expect(lines[0]).toMatch(/usage/);
    expect(lines[1]).toMatch(/usage/);
    expect(process.exitCode).toBe(1);
  });

  it('refuses live routing below the threshold and leaves routing in shadow', () => {
    const { configPath, dbPath, lines } = setup(100, 60, 'routing');
    runLayaMode('routing', 'live', configPath, dbPath, (line) => lines.push(line));
    expect(lines.join(' ')).toMatch(/Not switching routing to live.*60\.0%.*90\.0%/);
    expect(process.exitCode).toBe(1);
    expect(loadConfig(configPath).local.laya?.routing_mode ?? 'shadow').toBe('shadow');
  });

  it('turns routing live above the threshold', () => {
    const { configPath, dbPath, lines } = setup(100, 95, 'routing');
    runLayaMode('routing', 'live', configPath, dbPath, (line) => lines.push(line));
    expect(process.exitCode).toBeUndefined();
    expect(loadConfig(configPath).local.laya?.routing_mode).toBe('live');
    expect(lines).toEqual(['Routing mode is now live']);
  });

  it('turns pass/fail and routing live independently', () => {
    const rows = [
      ...Array.from({ length: 60 }, (_, i) => row(i + 1, true, 'routing', '2026-10-01T00:00:00Z')),
      ...Array.from({ length: 60 }, (_, i) => row(i + 100, true, 'pass_fail', '2026-10-01T00:00:00Z')),
    ];
    const dbPath = seed(rows);
    const configPath = join(mkdtempSync(join(tmpdir(), 'laya-mode-')), 'genesis.config.yaml');
    writeFileSync(configPath, shipped);
    const lines: string[] = [];

    runLayaMode('passfail', 'live', configPath, dbPath, (line) => lines.push(line));
    let laya = loadConfig(configPath).local.laya;
    expect(laya?.passfail_mode).toBe('live');
    expect(laya?.routing_mode ?? 'shadow').toBe('shadow');

    runLayaMode('routing', 'live', configPath, dbPath, (line) => lines.push(line));
    laya = loadConfig(configPath).local.laya;
    expect(laya?.routing_mode).toBe('live');
    expect(laya?.passfail_mode).toBe('live');
    expect(laya?.triage_mode ?? 'shadow').toBe('shadow');
  });
});

describe('runLayaStatus', () => {
  const shipped = readFileSync(join(process.cwd(), 'genesis.config.yaml'), 'utf8');

  function configAt(): string {
    const configPath = join(mkdtempSync(join(tmpdir(), 'laya-status-')), 'genesis.config.yaml');
    writeFileSync(configPath, shipped);
    return configPath;
  }

  afterEach(() => {
    process.exitCode = undefined;
  });

  it('lists triage, routing and passfail with each mode and rate', () => {
    const rows = [
      ...Array.from({ length: 50 }, (_, i) => row(i + 1, i < 47, 'triage', '2026-10-01T00:00:00Z')),
      ...Array.from({ length: 4 }, (_, i) => row(i + 100, i < 2, 'routing', '2026-10-01T00:00:00Z')),
      ...Array.from({ length: 50 }, (_, i) => row(i + 200, true, 'pass_fail', '2026-10-01T00:00:00Z')),
    ];
    const dbPath = seed(rows);
    const configPath = configAt();
    const lines: string[] = [];
    runLayaMode('triage', 'live', configPath, dbPath, () => undefined);
    runLayaMode('passfail', 'live', configPath, dbPath, () => undefined);

    runLayaStatus(configPath, dbPath, (line) => lines.push(line));
    expect(lines).toEqual([
      'Triage: live, agreement 94.0% (50 samples)',
      'Routing: shadow, agreement 50.0% (4 samples)',
      'Pass/fail: live, agreement 100.0% (50 samples)',
    ]);
  });

  it('still lists all three kinds when the store is empty', () => {
    const lines: string[] = [];
    runLayaStatus(configAt(), join(tmpdir(), 'no-such-laya.db'), (line) => lines.push(line));
    expect(lines).toEqual([
      'Triage: shadow, no samples yet',
      'Routing: shadow, no samples yet',
      'Pass/fail: shadow, no samples yet',
    ]);
  });
});
