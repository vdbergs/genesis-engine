/**
 * Headroom savings for `genesis check`: totals from the per-call ledger for the last 24 hours and
 * for all time, broken down by worker role and by model.
 */

import { existsSync } from 'node:fs';
import { HeadroomLedger, type LedgerRow } from '../savings/ledger.js';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SavingsTotals {
  tokensBefore: number;
  tokensAfter: number;
  saved: number;
  calls: number;
  percentSaved: number;
}

export interface SavingsWindow {
  total: SavingsTotals;
  byRole: Record<string, SavingsTotals>;
  byModel: Record<string, SavingsTotals>;
}

export interface LedgerSavings {
  day: SavingsWindow;
  allTime: SavingsWindow;
}

/** Every ledger row, or none when the ledger file does not exist. */
export function readLedgerRows(dbPath: string): LedgerRow[] {
  if (!existsSync(dbPath)) {
    return [];
  }
  const ledger = new HeadroomLedger(dbPath);
  try {
    return ledger.rows();
  } finally {
    ledger.close();
  }
}

function emptyTotals(): SavingsTotals {
  return { tokensBefore: 0, tokensAfter: 0, saved: 0, calls: 0, percentSaved: 0 };
}

function add(totals: SavingsTotals, row: LedgerRow): void {
  totals.tokensBefore += row.tokensBefore;
  totals.tokensAfter += row.tokensAfter;
  totals.saved += row.saved;
  totals.calls += 1;
  totals.percentSaved = totals.tokensBefore > 0 ? Math.round((totals.saved / totals.tokensBefore) * 1000) / 10 : 0;
}

function windowOf(rows: LedgerRow[]): SavingsWindow {
  const window: SavingsWindow = { total: emptyTotals(), byRole: {}, byModel: {} };
  for (const row of rows) {
    add(window.total, row);
    add((window.byRole[row.stage] ??= emptyTotals()), row);
    add((window.byModel[row.model] ??= emptyTotals()), row);
  }
  return window;
}

/** Totals for the 24 hours before `nowMs` and for every row. */
export function summariseLedger(rows: LedgerRow[], nowMs: number = Date.now()): LedgerSavings {
  const since = nowMs - DAY_MS;
  const recent = rows.filter((row) => row.createdAt !== undefined && Date.parse(row.createdAt) >= since);
  return { day: windowOf(recent), allTime: windowOf(rows) };
}

function describe(label: string, totals: SavingsTotals): string {
  return `${label} ${totals.percentSaved.toFixed(1)}% saved (${totals.saved} of ${totals.tokensBefore} tokens)`;
}

/** Format the check line message: both percentages, or 'no data' when the ledger has no rows. */
export function formatSavingsLine(savings: LedgerSavings): string {
  if (savings.allTime.total.calls === 0) {
    return 'no data';
  }
  return `${describe('24h', savings.day.total)}, ${describe('all time', savings.allTime.total)}`;
}

/**
 * The Headroom savings check. Always ok: savings are information, and an empty, missing or
 * unreadable ledger reports 'no data'.
 */
export function checkSavings(dbPath: string, nowMs: number = Date.now()): { result: CheckResult; savings?: LedgerSavings } {
  try {
    const savings = summariseLedger(readLedgerRows(dbPath), nowMs);
    return { result: { ok: true, message: formatSavingsLine(savings) }, savings };
  } catch {
    return { result: { ok: true, message: 'no data' } };
  }
}

function tableRow(name: string, totals: SavingsTotals): string {
  return (
    `    ${name.padEnd(20)} ${String(totals.tokensBefore).padStart(10)} ${String(totals.tokensAfter).padStart(10)}` +
    ` ${String(totals.saved).padStart(10)} ${totals.percentSaved.toFixed(1).padStart(6)}%`
  );
}

function sorted(group: Record<string, SavingsTotals>): [string, SavingsTotals][] {
  return Object.entries(group).sort(([a], [b]) => a.localeCompare(b));
}

/** The `--savings` table: by role and by model, for the last 24 hours and for all time. */
export function formatSavingsTable(savings: LedgerSavings | undefined): string {
  if (!savings || savings.allTime.total.calls === 0) {
    return '\nHeadroom savings: no data\n';
  }
  const header = `    ${''.padEnd(20)} ${'before'.padStart(10)} ${'after'.padStart(10)} ${'saved'.padStart(10)} ${'%'.padStart(7)}`;
  const lines: string[] = ['', 'Headroom savings:'];
  for (const [label, window] of [
    ['Last 24 hours', savings.day],
    ['All time', savings.allTime],
  ] as const) {
    lines.push(`  ${label}:`, header);
    lines.push('    by role:');
    for (const [role, totals] of sorted(window.byRole)) lines.push(tableRow(`  ${role}`, totals));
    lines.push('    by model:');
    for (const [model, totals] of sorted(window.byModel)) lines.push(tableRow(`  ${model}`, totals));
    lines.push(tableRow('total', window.total));
  }
  return lines.join('\n') + '\n';
}
