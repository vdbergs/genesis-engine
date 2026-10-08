/** Tests for `genesis laya report`: the agreement rate, disagreements and median latencies from a seeded table. */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ShadowStore, type ShadowRow } from '../dispatcher/shadow.js';
import { printLayaReport, runLayaReport } from './laya.js';

const seeded: ShadowRow[] = [
  { ticketId: 1, layaSize: 'small', layaRisky: false, layaLatencyMs: 100, cloudSize: 'small', cloudRisky: false, cloudLatencyMs: 900, cloudStatus: 'answered', agreed: true },
  { ticketId: 2, layaSize: 'large', layaRisky: true, layaLatencyMs: 200, cloudSize: 'large', cloudRisky: true, cloudLatencyMs: 800, cloudStatus: 'answered', agreed: true },
  { ticketId: 3, layaSize: 'normal', layaRisky: false, layaLatencyMs: 300, cloudSize: 'large', cloudRisky: false, cloudLatencyMs: 700, cloudStatus: 'answered', agreed: false },
  { ticketId: 4, layaSize: 'small', layaRisky: false, layaLatencyMs: 400, cloudSize: null, cloudRisky: null, cloudLatencyMs: 1000, cloudStatus: 'missing', agreed: null },
];

describe('genesis laya report', () => {
  it('prints the agreement rate, the disagreements and the median latencies from seeded rows', () => {
    const lines: string[] = [];
    printLayaReport(seeded, (line) => lines.push(line));
    const text = lines.join('\n');

    expect(text).toContain('Laya shadow report: 4 triage decisions');
    expect(text).toContain('Agreement: 2 of 3 (66.7%)');
    expect(text).toContain('Missing (left out of the agreement rate): Laya 0, cloud 1');
    expect(text).toContain('#3: Laya normal, not risky; cloud large, not risky');
    expect(text).not.toContain('#1:');
    expect(text).toContain('Median latency: Laya 250 ms, cloud 800 ms');
  });

  it('reads the seeded table from the database', () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), 'laya-report-')), 'laya-shadow.db');
    const store = new ShadowStore(dbPath);
    for (const row of seeded) store.save(row);
    store.close();

    const lines: string[] = [];
    runLayaReport(dbPath, (line) => lines.push(line));

    expect(lines.join('\n')).toContain('Agreement: 2 of 3 (66.7%)');
  });

  it('says so when no shadow database exists yet', () => {
    const lines: string[] = [];
    runLayaReport(join(mkdtempSync(join(tmpdir(), 'laya-empty-')), 'missing.db'), (line) => lines.push(line));

    expect(lines[0]).toContain('No Laya shadow rows yet');
  });
});
