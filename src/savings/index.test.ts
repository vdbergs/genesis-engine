import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider, headerShaperStep, type OutputShaperStep } from '../providers/registry.js';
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

  it('reads the list of transforms Headroom applied', () => {
    expect(parseHeadroomHeaders({ 'x-headroom-transforms': ' a:1, output_shaper:verbosity:L2 ,' }).transforms).toEqual([
      'a:1',
      'output_shaper:verbosity:L2',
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
    expect(all).toMatchObject({
      tokensIn: 5000,
      tokensOut: 3200,
      tokensBefore: 5000,
      tokensAfter: 3200,
      tokensSaved: 1800,
      percentSaved: 36,
      calls: 4,
    });
    expect(all.byCaller.ceo).toMatchObject({ tokensSaved: 600, percentSaved: 30 });
    expect(all.byCaller.engineer).toMatchObject({ tokensSaved: 1200, percentSaved: 40 });
    expect(all.byModel.opus.calls).toBe(2);
  });

  it('windows the report and handles no records', () => {
    const report = savingsReport(records, now, now - 3 * 3_600_000);
    expect(report.hour.tokensSaved).toBe(700);
    expect(report.day.tokensSaved).toBe(1700);
    expect(report.allTime.tokensSaved).toBe(1800);
    expect(report.run).toMatchObject({ tokensIn: 4000, tokensOut: 2300, tokensSaved: 1700, calls: 3 });
    expect(report.noData).toBe(false);
    expect(savingsReport(records, now).run.tokensSaved).toBe(1800);
    const empty = savingsReport([], now);
    expect(empty.hour.percentSaved).toBe(0);
    expect(empty.noData).toBe(true);
    expect(empty.run).toMatchObject({ tokensIn: 0, tokensOut: 0, tokensSaved: 0, percentSaved: 0, calls: 0 });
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
  // A stub in place of the Headroom proxy, sending the headers headroom-ai 0.39 sets on a
  // response (x-headroom-tokens-before/after/saved, x-headroom-transforms) and an upstream body.
  const TEXT = '  raw é text, nothing cut off\n\n```ts\nconst x = 1;\n```\n';
  let server: Server;
  let proxy: string;
  let headers: Record<string, string>;

  beforeEach(async () => {
    headers = {};
    vi.stubEnv('OPENCODE_API_KEY', 'test-key');
    server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify({ parts: [{ type: 'text', text: TEXT }], stop_reason: 'stop', usage: { input_tokens: 3, output_tokens: 9 } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    proxy = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise((resolve) => server.close(resolve));
  });

  const config = { models: { muse: { provider: 'opencode', id: 'm' } } };
  const logger = () => {
    const warnings: string[] = [];
    return { warnings, warn: (m: string) => void warnings.push(m) };
  };
  const call = async (shaper: boolean, options: { shaperStep?: OutputShaperStep } = {}) => {
    const store = memoryStore();
    const compression = { proxy, route: 'all' as const, on_proxy_down: 'restart_then_pause' as const, output_shaper: shaper };
    const provider = createProvider('muse', config, {}, { savings: new SavingsRecorder(store), compression, ...options });
    const response = await provider.complete({ model: 'muse', prompt: 'hi', caller: 'worker' });
    return { response, record: store.records[0] };
  };

  it('flag off: the response text is byte for byte the upstream one and the record has no shaped flag', async () => {
    headers = { 'x-headroom-tokens-before': '120', 'x-headroom-tokens-after': '120', 'x-headroom-transforms': 'output_shaper:verbosity:L2' };
    const { response, record } = await call(false);
    expect(Buffer.from(response.text, 'utf8').equals(Buffer.from(TEXT, 'utf8'))).toBe(true);
    expect(record).not.toHaveProperty('shaped');
    expect(record).toMatchObject({ tokensBefore: 120, tokensAfter: 120 });
  });

  it('flag on: a shaped fixture response gives shaped=true with token counts before and after', async () => {
    headers = {
      'x-headroom-tokens-before': '1200',
      'x-headroom-tokens-after': '900',
      'x-headroom-tokens-saved': '300',
      'x-headroom-transforms': 'router:tool_search_repair,output_shaper:conv:abc123,output_shaper:verbosity:L2',
    };
    const { response, record } = await call(true);
    expect(response.text).toBe(TEXT);
    expect(record).toMatchObject({ caller: 'worker', shaped: true, tokensBefore: 1200, tokensAfter: 900, tokensSaved: 300 });
  });

  it('flag on: a call Headroom did not shape (its shaper failed, so it forwarded the request as is) records shaped=false', async () => {
    headers = { 'x-headroom-tokens-before': '50', 'x-headroom-tokens-after': '50', 'x-headroom-transforms': 'output_shaper:conv:abc123' };
    const { response, record } = await call(true);
    expect(response.text).toBe(TEXT);
    expect(record).toMatchObject({ shaped: false, tokensBefore: 50, tokensAfter: 50 });
  });

  it('flag on: with no transforms header the record leaves shaped unset rather than guessing', async () => {
    const log = logger();
    const { record } = await call(true, { shaperStep: headerShaperStep(log) });
    expect(record).not.toHaveProperty('shaped');
    expect(log.warnings).toEqual([]);
  });

  it('flag on: when the shaper step throws, the raw response comes back and a warning is logged', async () => {
    headers = { 'x-headroom-transforms': 'output_shaper:verbosity:L2' };
    const log = logger();
    const step: OutputShaperStep = {
      shaped: () => {
        throw new Error('shaper boom');
      },
      logger: log,
    };
    const { response, record } = await call(true, { shaperStep: step });
    expect(response.text).toBe(TEXT);
    expect(log.warnings).toHaveLength(1);
    expect(log.warnings[0]).toContain('shaper boom');
    expect(record?.shaped).toBe(false);
  });
});
