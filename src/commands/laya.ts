/** `genesis laya report`: agreement between Laya and the cloud shadow, from the saved triage rows. */

import { existsSync } from 'node:fs';
import { ShadowStore, type ShadowRow, type Size } from '../dispatcher/shadow.js';

function describe(size: Size | null, risky: boolean | null): string {
  if (size === null || risky === null) return 'missing';
  return `${size}, ${risky ? 'risky' : 'not risky'}`;
}

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function formatMedian(values: number[]): string {
  const value = median(values);
  return value === undefined ? 'n/a' : `${Math.round(value)} ms`;
}

export function printLayaReport(rows: ShadowRow[], out: (line: string) => void): void {
  const compared = rows.filter((row) => row.agreed !== null);
  const agreed = compared.filter((row) => row.agreed === true);
  const disagreements = compared.filter((row) => row.agreed === false);
  const layaMissing = rows.filter((row) => row.layaSize === null).length;
  const cloudMissing = rows.filter((row) => row.cloudStatus === 'missing').length;

  out(`Laya shadow report: ${rows.length} triage decisions`);
  if (compared.length === 0) {
    out('Agreement: no ticket has both a Laya and a cloud answer yet');
  } else {
    const rate = ((agreed.length / compared.length) * 100).toFixed(1);
    out(`Agreement: ${agreed.length} of ${compared.length} (${rate}%)`);
  }
  out(`Missing (left out of the agreement rate): Laya ${layaMissing}, cloud ${cloudMissing}`);

  out('Disagreements:');
  if (disagreements.length === 0) out('  none');
  for (const row of disagreements) {
    out(`  #${row.ticketId}: Laya ${describe(row.layaSize, row.layaRisky)}; cloud ${describe(row.cloudSize, row.cloudRisky)}`);
  }

  const layaLatencies = rows.filter((row) => row.layaSize !== null).map((row) => row.layaLatencyMs);
  const cloudLatencies = rows.filter((row) => row.cloudStatus === 'answered').map((row) => row.cloudLatencyMs);
  out(`Median latency: Laya ${formatMedian(layaLatencies)}, cloud ${formatMedian(cloudLatencies)}`);
}

export function runLayaReport(dbPath: string, out: (line: string) => void): void {
  if (!existsSync(dbPath)) {
    out(`No Laya shadow rows yet: ${dbPath} does not exist`);
    return;
  }
  const store = new ShadowStore(dbPath);
  try {
    printLayaReport(store.rows(), out);
  } finally {
    store.close();
  }
}
