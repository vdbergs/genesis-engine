import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider } from '../providers/registry.js';
import type { ModelProvider } from '../providers/types.js';
import {
  aggregateSavings,
  parseHeadroomHeaders,
  SavingsRecorder,
  SavingsStore,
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

describe('SavingsStore', () => {
  const good = { timestamp: 1, caller: 'ceo', model: 'opus', tokensBefore: 10, tokensAfter: 4, tokensSaved: 6, location: 'cloud' };

  it('skips lines missing a required field and picks up appended records', () => {
    const dir = mkdtempSync(join(tmpdir(), 'savings-'));
    const warnings: string[] = [];
    const store = new SavingsStore({ stateDir: dir, logger: { warn: (m) => warnings.push(m) } });
    expect(store.readAll()).toEqual([]);
    const noSaved: Partial<typeof good> = { ...good };
    delete noSaved.tokensSaved;
    const noCaller: Partial<typeof good> = { ...good };
    delete noCaller.caller;
    writeFileSync(join(dir, 'headroom-savings.jsonl'), [good, noSaved, noCaller].map((r) => JSON.stringify(r)).join('\n') + '\n');
    expect(store.readAll()).toEqual([good]);
    expect(warnings).toHaveLength(2);
    store.append({ ...good, timestamp: 2 } as SavingsRecord);
    expect(store.readAll().map((r) => r.timestamp)).toEqual([1, 2]);
    expect(warnings).toHaveLength(2);
  });
});

describe('parseHeadroomHeaders', () => {
  it('treats a plain header map with a "get" key as a map', () => {
    expect(parseHeadroomHeaders({ get: 'x', 'x-headroom-tokens-before': '5', 'x-headroom-tokens-after': '2' })).toEqual({
      tokensBefore: 5,
      tokensAfter: 2,
    });
  });
});

describe('recording on the model-call path', () => {
  const config = {
    models: { sonnet: { provider: 'claude', id: 'x' }, gemma: { provider: 'ollama', id: 'g' } },
  };
  const inner = (headroom?: { tokensBefore: number; tokensAfter: number }): ModelProvider => ({
    complete: async () => ({ text: 'ok', toolCalls: [], usage: { input: 1, output: 1 }, stopReason: 'stop', headroom }),
  });

  it('records each call with its caller, model and location', async () => {
    const store = memoryStore();
    const savings = new SavingsRecorder(store);
    const claude = createProvider('sonnet', config, { claude: inner({ tokensBefore: 100, tokensAfter: 70 }) }, { savings });
    const local = createProvider('gemma', config, { ollama: inner() }, { savings });
    await claude.complete({ model: 'sonnet', prompt: 'hi', caller: 'reviewer' });
    await local.complete({ model: 'gemma', prompt: 'hi' });
    expect(store.records).toMatchObject([
      { caller: 'reviewer', model: 'sonnet', location: 'cloud', tokensBefore: 100, tokensAfter: 70, tokensSaved: 30 },
      { caller: 'unknown', model: 'gemma', location: 'local', tokensSaved: 0 },
    ]);
  });
});

describe('output shaper on the model-call path', () => {
  const config = { models: { sonnet: { provider: 'claude', id: 'x' } } };
  const compression = { proxy: 'http://127.0.0.1:8787', route: 'all' as const, on_proxy_down: 'restart_then_pause' as const };
  const upstream = (headroom?: object): ModelProvider => ({
    complete: async () => ({ text: '  raw é text\n', toolCalls: [], usage: { input: 1, output: 1 }, stopReason: 'stop', headroom }),
  });
  const logger = () => {
    const warnings: string[] = [];
    return { warnings, warn: (m: string) => void warnings.push(m) };
  };

  it('flag off: the response is the upstream one and the record has no shaped flag', async () => {
    const store = memoryStore();
    const provider = createProvider('sonnet', config, { claude: upstream({ tokensOutBefore: 9, tokensOutAfter: 5 }) }, {
      savings: new SavingsRecorder(store),
      compression: { ...compression, output_shaper: false },
    });
    const response = await provider.complete({ model: 'sonnet', prompt: 'hi' });
    expect(response.text).toBe('  raw é text\n');
    expect(store.records[0]?.shaped).toBeUndefined();
    expect(store.records[0]?.tokensOutBefore).toBeUndefined();
  });

  it('flag on: a recorded-headers fixture gives shaped=true with token counts before and after', async () => {
    const store = memoryStore();
    const headroom = parseHeadroomHeaders({
      'x-headroom-tokens-before': '100',
      'x-headroom-tokens-after': '80',
      'x-headroom-output-tokens-before': '40',
      'x-headroom-output-tokens-after': '25',
    });
    const provider = createProvider('sonnet', config, { claude: upstream(headroom) }, {
      savings: new SavingsRecorder(store),
      compression: { ...compression, output_shaper: true },
    });
    const response = await provider.complete({ model: 'sonnet', prompt: 'hi' });
    expect(response.text).toBe('  raw é text\n');
    expect(store.records[0]).toMatchObject({ shaped: true, tokensOutBefore: 40, tokensOutAfter: 25 });
  });

  it('flag on: when the shaper step throws, the raw response comes back and a warning is logged', async () => {
    const store = memoryStore();
    const log = logger();
    const provider = createProvider('sonnet', config, { claude: upstream() }, {
      savings: new SavingsRecorder(store),
      compression: { ...compression, output_shaper: true },
      shaperStep: { read: () => { throw new Error('shaper boom'); }, logger: log },
    });
    const response = await provider.complete({ model: 'sonnet', prompt: 'hi' });
    expect(response.text).toBe('  raw é text\n');
    expect(log.warnings).toHaveLength(1);
    expect(log.warnings[0]).toContain('shaper boom');
    expect(store.records[0]?.shaped).toBe(false);
  });
});
