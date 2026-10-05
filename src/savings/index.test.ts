import { describe, it, expect } from 'vitest';
import {
  aggregateSavings,
  parseHeadroomHeaders,
  SavingsRecorder,
  savingsReport,
  type SavingsRecord,
} from './index.js';

function memoryStore() {
  const records: SavingsRecord[] = [];
  return { records, append: (r: SavingsRecord) => void records.push(r) };
}

describe('SavingsRecorder', () => {
  it('stores a record with the right fields from Headroom stats', () => {
    const store = memoryStore();
    const stats = parseHeadroomHeaders({
      'X-Headroom-Tokens-Before': '1000',
      'x-headroom-tokens-after': '600',
      'x-headroom-tokens-output': '50',
    });
    new SavingsRecorder(store).record({ caller: 'engineer', model: 'sonnet', location: 'cloud', stats, timestamp: 42 });
    expect(store.records).toEqual([
      { timestamp: 42, caller: 'engineer', model: 'sonnet', tokensBefore: 1000, tokensAfter: 600, tokensSaved: 400, tokensOut: 50, location: 'cloud' },
    ]);
  });

  it('reads stats from a Headers object', () => {
    const headers = new Headers({ 'x-headroom-tokens-before': '10', 'x-headroom-tokens-saved': '4' });
    expect(parseHeadroomHeaders(headers)).toEqual({ tokensBefore: 10, tokensAfter: 6 });
  });

  it('records a call with no stats as saved 0 and does not throw', () => {
    const store = memoryStore();
    const recorder = new SavingsRecorder(store);
    expect(() => recorder.record({ model: 'gemma', location: 'local', timestamp: 1 })).not.toThrow();
    expect(store.records[0]).toMatchObject({ caller: 'unknown', tokensBefore: 0, tokensAfter: 0, tokensSaved: 0, location: 'local' });
  });

  it('does not throw when the store does', () => {
    const recorder = new SavingsRecorder({ append: () => { throw new Error('disk full'); } });
    expect(() => recorder.record({ model: 'm', location: 'cloud' })).not.toThrow();
  });
});

describe('aggregation', () => {
  const rec = (timestamp: number, caller: string, model: string, tokensBefore: number, tokensAfter: number): SavingsRecord => ({
    timestamp, caller, model, tokensBefore, tokensAfter, tokensSaved: tokensBefore - tokensAfter, location: 'cloud',
  });
  const now = 40 * 3_600_000;
  const records = [
    rec(now - 1000, 'ceo', 'opus', 1000, 500),
    rec(now - 2000, 'engineer', 'muse', 1000, 800),
    rec(now - 2 * 3_600_000, 'engineer', 'muse', 2000, 1000),
    rec(now - 30 * 3_600_000, 'ceo', 'opus', 1000, 900),
  ];

  it('totals, percent and per-caller grouping', () => {
    const all = aggregateSavings(records);
    expect(all).toMatchObject({ tokensBefore: 5000, tokensAfter: 3200, tokensSaved: 1800, percentSaved: 36, calls: 4 });
    expect(all.byCaller.ceo).toMatchObject({ tokensSaved: 600, percentSaved: 30 });
    expect(all.byCaller.engineer).toMatchObject({ tokensSaved: 1200, percentSaved: 40 });
    expect(all.byModel.opus.calls).toBe(2);
  });

  it('windows the report and handles no records', () => {
    const report = savingsReport(records, now);
    expect(report.hour.tokensSaved).toBe(700);
    expect(report.day.tokensSaved).toBe(1700);
    expect(report.allTime.tokensSaved).toBe(1800);
    expect(savingsReport([], now).hour.percentSaved).toBe(0);
  });
});
