import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadroomLedger, type LedgerRow } from '../savings/ledger.js';
import type { SavingsRollup } from '../savings/rollup.js';
import { readLedgerRows, summariseLedger } from '../check/savings.js';
import {
  parseHeadroomRollupArgs,
  parseHeadroomSavingsArgs,
  runHeadroomRollup,
  runHeadroomSavings,
  type HeadroomRollupOptions,
  type SavingsSummary,
} from './headroom.js';

function row(model: string, tokensBefore: number, tokensAfter: number, createdAt: string): LedgerRow {
  return { model, ticket: 1, stage: 'engineer', tokensBefore, tokensAfter, saved: tokensBefore - tokensAfter, createdAt };
}

describe('genesis headroom savings', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'headroom-savings-'));
    dbPath = join(dir, 'ledger.db');
    process.exitCode = undefined;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  function seed(rows: LedgerRow[]): void {
    const ledger = new HeadroomLedger(dbPath);
    for (const r of rows) ledger.insert(r);
    ledger.close();
  }

  function runJson(since?: string): SavingsSummary {
    const lines: string[] = [];
    runHeadroomSavings(dbPath, { json: true, since }, (line) => lines.push(line));
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0]!) as SavingsSummary;
  }

  it('adds up the rows by model with --json', () => {
    seed([
      row('sonnet', 1000, 700, '2026-10-01T10:00:00.000Z'),
      row('opus', 2000, 1500, '2026-10-01T11:00:00.000Z'),
      row('sonnet', 500, 400, '2026-10-02T10:00:00.000Z'),
      row('haiku', 300, 300, '2026-10-02T11:00:00.000Z'),
      row('opus', 100, 50, '2026-10-03T10:00:00.000Z'),
    ]);

    expect(runJson()).toEqual({
      schemaVersion: 1,
      total: { tokensBefore: 3900, tokensAfter: 2950, saved: 950, calls: 5 },
      byModel: {
        sonnet: { tokensBefore: 1500, tokensAfter: 1100, saved: 400, calls: 2 },
        opus: { tokensBefore: 2100, tokensAfter: 1550, saved: 550, calls: 2 },
        haiku: { tokensBefore: 300, tokensAfter: 300, saved: 0, calls: 1 },
      },
    });
  });

  it('leaves out rows saved before --since', () => {
    seed([
      row('sonnet', 1000, 700, '2026-09-30T23:59:59.000Z'),
      row('opus', 2000, 1500, '2026-09-15T10:00:00.000Z'),
      row('sonnet', 500, 400, '2026-10-01T00:00:00.000Z'),
      row('opus', 100, 50, '2026-10-03T10:00:00.000Z'),
    ]);

    expect(runJson('2026-10-01T00:00:00Z')).toEqual({
      schemaVersion: 1,
      total: { tokensBefore: 600, tokensAfter: 450, saved: 150, calls: 2 },
      byModel: {
        sonnet: { tokensBefore: 500, tokensAfter: 400, saved: 100, calls: 1 },
        opus: { tokensBefore: 100, tokensAfter: 50, saved: 50, calls: 1 },
      },
    });
  });

  it('prints a total line and one line per model without --json', () => {
    seed([row('sonnet', 1000, 700, '2026-10-01T10:00:00.000Z'), row('opus', 200, 100, '2026-10-01T11:00:00.000Z')]);
    const lines: string[] = [];
    runHeadroomSavings(dbPath, {}, (line) => lines.push(line));
    expect(lines).toEqual([
      'Headroom savings: 400 tokens saved of 1200 (33.3%) over 2 calls',
      '  opus: 100 tokens saved of 200 (50.0%) over 1 calls',
      '  sonnet: 300 tokens saved of 1000 (30.0%) over 1 calls',
    ]);
  });

  it('says so when there is no ledger yet', () => {
    const lines: string[] = [];
    runHeadroomSavings(dbPath, { json: true }, (line) => lines.push(line));
    expect(lines).toEqual(['No ledger records yet']);
  });

  it('fails on a --since date it cannot read', () => {
    seed([row('sonnet', 1000, 700, '2026-10-01T10:00:00.000Z')]);
    const lines: string[] = [];
    runHeadroomSavings(dbPath, { since: 'yesterday-ish' }, (line) => lines.push(line));
    expect(lines[0]).toMatch(/Cannot read the --since date/);
    expect(process.exitCode).toBe(1);
  });
});

describe('parseHeadroomSavingsArgs', () => {
  it('reads --since and --json', () => {
    expect(parseHeadroomSavingsArgs(['--since', '2026-10-01', '--json'])).toEqual({ since: '2026-10-01', json: true });
    expect(parseHeadroomSavingsArgs([])).toEqual({});
  });

  it('rejects unknown arguments and a missing --since value', () => {
    expect(parseHeadroomSavingsArgs(['--last', '5'])).toBeUndefined();
    expect(parseHeadroomSavingsArgs(['--since'])).toBeUndefined();
  });
});

describe('genesis headroom rollup', () => {
  const NOW = Date.parse('2026-10-08T12:00:00.000Z');
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'headroom-rollup-'));
    dbPath = join(dir, 'ledger.db');
    process.exitCode = undefined;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  function seed(rows: LedgerRow[]): void {
    const ledger = new HeadroomLedger(dbPath);
    for (const r of rows) ledger.insert(r);
    ledger.close();
  }

  function run(options: HeadroomRollupOptions): string[] {
    const lines: string[] = [];
    runHeadroomRollup(dbPath, options, (line) => lines.push(line), NOW);
    return lines;
  }

  it('gives an empty rollup and exit code 0 for a missing or empty ledger', () => {
    expect(run({ hours: 24 })).toEqual(['No ledger records in the window']);
    expect((JSON.parse(run({ hours: 24, json: true })[0]!) as SavingsRollup).groups).toEqual([]);
    seed([]);
    expect(run({ hours: 24 })).toEqual(['No ledger records in the window']);
    expect((JSON.parse(run({ hours: 24, json: true })[0]!) as SavingsRollup).groups).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  it('prints JSON whose group totals add up to the genesis check total', () => {
    seed([
      { ...row('sonnet', 1000, 700, '2026-10-08T10:00:00.000Z'), stage: 'engineer' },
      { ...row('opus', 2000, 1500, '2026-10-08T01:00:00.000Z'), stage: 'reviewer' },
      { ...row('sonnet', 500, 400, '2026-10-07T12:00:00.000Z'), stage: 'reviewer' },
      { ...row('opus', 300, 100, '2026-10-07T11:00:00.000Z'), stage: 'engineer' },
    ]);

    const rollup = JSON.parse(run({ hours: 24, json: true })[0]!) as SavingsRollup;
    const sum = { calls: 0, tokensBefore: 0, tokensAfter: 0, saved: 0 };
    for (const group of rollup.groups) {
      sum.calls += group.calls;
      sum.tokensBefore += group.tokensBefore;
      sum.tokensAfter += group.tokensAfter;
      sum.saved += group.saved;
    }
    const { calls, tokensBefore, tokensAfter, saved } = summariseLedger(readLedgerRows(dbPath), NOW).day.total;
    expect(sum).toEqual({ calls, tokensBefore, tokensAfter, saved });
    expect(sum.calls).toBe(3);
  });

  it('prints one line per role and model and a total without --json', () => {
    seed([
      { ...row('sonnet', 1000, 700, '2026-10-08T10:00:00.000Z'), stage: 'engineer' },
      { ...row('opus', 200, 100, '2026-10-08T11:00:00.000Z'), stage: 'reviewer' },
    ]);
    expect(run({ hours: 24 })).toEqual([
      'Headroom savings, last 24 hours:',
      '  engineer / sonnet: 300 tokens saved of 1000 (30.0%) over 1 calls',
      '  reviewer / opus: 100 tokens saved of 200 (50.0%) over 1 calls',
      'Total: 400 tokens saved of 1200 (33.3%) over 2 calls',
    ]);
  });

  it('fails on an --hours value it cannot read', () => {
    expect(run({ hours: Number.NaN })[0]).toMatch(/Cannot read the --hours value/);
    expect(process.exitCode).toBe(1);
  });
});

describe('parseHeadroomRollupArgs', () => {
  it('reads --hours and --json with a 24 hour default', () => {
    expect(parseHeadroomRollupArgs([])).toEqual({ hours: 24 });
    expect(parseHeadroomRollupArgs(['--hours', '6', '--json'])).toEqual({ hours: 6, json: true });
  });

  it('rejects unknown arguments and a missing --hours value', () => {
    expect(parseHeadroomRollupArgs(['--since', '2026-10-01'])).toBeUndefined();
    expect(parseHeadroomRollupArgs(['--hours'])).toBeUndefined();
  });
});
