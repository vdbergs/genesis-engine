/**
 * `genesis headroom savings`: total and per-model Headroom savings from the ledger.
 * `genesis headroom rollup`: savings by role and model over a recent window.
 */

import { existsSync } from 'node:fs';
import { HeadroomLedger, type LedgerRow } from '../savings/ledger.js';
import { readLedgerRows, type SavingsTotals } from '../check/savings.js';
import { rollupLedger } from '../savings/rollup.js';

export interface HeadroomSavingsOptions {
  since?: string;
  json?: boolean;
}

export interface LedgerTotals {
  tokensBefore: number;
  tokensAfter: number;
  saved: number;
  calls: number;
}

export interface SavingsSummary {
  schemaVersion: 1;
  total: LedgerTotals;
  byModel: Record<string, LedgerTotals>;
}

/** Reads `--since <date>` and `--json`; undefined when an argument is unknown or a value is missing. */
export function parseHeadroomSavingsArgs(args: string[]): HeadroomSavingsOptions | undefined {
  const options: HeadroomSavingsOptions = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--since') {
      const since = args[++i];
      if (!since) return undefined;
      options.since = since;
    } else {
      return undefined;
    }
  }
  return options;
}

function emptyTotals(): LedgerTotals {
  return { tokensBefore: 0, tokensAfter: 0, saved: 0, calls: 0 };
}

function add(totals: LedgerTotals, row: LedgerRow): void {
  totals.tokensBefore += row.tokensBefore;
  totals.tokensAfter += row.tokensAfter;
  totals.saved += row.saved;
  totals.calls += 1;
}

/** Rows saved at or after `since`; all rows when it is left out. */
export function selectSince(rows: LedgerRow[], since: string | undefined): LedgerRow[] {
  if (since === undefined) return rows;
  const sinceMs = new Date(since).getTime();
  return rows.filter((row) => new Date(row.createdAt ?? '').getTime() >= sinceMs);
}

export function buildSavingsSummary(rows: LedgerRow[]): SavingsSummary {
  const total = emptyTotals();
  const byModel: Record<string, LedgerTotals> = {};
  for (const row of rows) {
    add(total, row);
    add((byModel[row.model] ??= emptyTotals()), row);
  }
  return { schemaVersion: 1, total, byModel };
}

function describe(totals: LedgerTotals): string {
  const percent = totals.tokensBefore > 0 ? ((totals.saved / totals.tokensBefore) * 100).toFixed(1) : '0.0';
  return `${totals.saved} tokens saved of ${totals.tokensBefore} (${percent}%) over ${totals.calls} calls`;
}

export function printSavingsSummary(summary: SavingsSummary, out: (line: string) => void): void {
  out(`Headroom savings: ${describe(summary.total)}`);
  for (const [model, totals] of Object.entries(summary.byModel).sort(([a], [b]) => a.localeCompare(b))) {
    out(`  ${model}: ${describe(totals)}`);
  }
}

export function runHeadroomSavings(
  dbPath: string,
  options: HeadroomSavingsOptions,
  out: (line: string) => void,
): void {
  if (options.since !== undefined && Number.isNaN(new Date(options.since).getTime())) {
    out(`Cannot read the --since date "${options.since}"; use a date like 2026-10-01`);
    process.exitCode = 1;
    return;
  }

  let rows: LedgerRow[] = [];
  if (existsSync(dbPath)) {
    const ledger = new HeadroomLedger(dbPath);
    try {
      rows = ledger.rows();
    } finally {
      ledger.close();
    }
  }
  if (rows.length === 0) {
    out('No ledger records yet');
    return;
  }

  const summary = buildSavingsSummary(selectSince(rows, options.since));
  if (options.json) {
    out(JSON.stringify(summary));
  } else {
    printSavingsSummary(summary, out);
  }
}

export interface HeadroomRollupOptions {
  hours: number;
  json?: boolean;
}

/** Reads `--hours <n>` (default 24) and `--json`; undefined when an argument is unknown or a value is missing. */
export function parseHeadroomRollupArgs(args: string[]): HeadroomRollupOptions | undefined {
  const options: HeadroomRollupOptions = { hours: 24 };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--hours') {
      const hours = args[++i];
      if (!hours) return undefined;
      options.hours = Number(hours);
    } else {
      return undefined;
    }
  }
  return options;
}

function rollupLine(name: string, totals: SavingsTotals): string {
  return `${name}: ${totals.saved} tokens saved of ${totals.tokensBefore} (${totals.percentSaved.toFixed(1)}%) over ${totals.calls} calls`;
}

/** `genesis headroom rollup`: savings by role and model for the last `hours`, local model calls left out. */
export function runHeadroomRollup(
  dbPath: string,
  options: HeadroomRollupOptions,
  out: (line: string) => void,
  nowMs: number = Date.now(),
  localModels: ReadonlySet<string> = new Set(),
): void {
  if (!Number.isFinite(options.hours) || options.hours <= 0) {
    out(`Cannot read the --hours value "${options.hours}"; use a positive number like 24`);
    process.exitCode = 1;
    return;
  }

  const rollup = rollupLedger(readLedgerRows(dbPath), {
    sinceMs: nowMs - options.hours * 60 * 60 * 1000,
    untilMs: nowMs,
    localModels,
  });
  if (options.json) {
    out(JSON.stringify(rollup));
    return;
  }
  if (rollup.groups.length === 0) {
    out('No ledger records in the window');
    return;
  }

  const total: SavingsTotals = { tokensBefore: 0, tokensAfter: 0, saved: 0, calls: 0, percentSaved: 0 };
  out(`Headroom savings, last ${options.hours} hours:`);
  for (const group of rollup.groups) {
    out(`  ${rollupLine(`${group.role} / ${group.model}`, group)}`);
    total.tokensBefore += group.tokensBefore;
    total.tokensAfter += group.tokensAfter;
    total.saved += group.saved;
    total.calls += group.calls;
  }
  total.percentSaved = total.tokensBefore > 0 ? Math.round((total.saved / total.tokensBefore) * 1000) / 10 : 0;
  out(rollupLine('Total', total));
}
