import { describe, expect, it } from 'vitest';
import type { ModelsConfig } from '../config/types.js';
import type { LedgerRow } from './ledger.js';
import { localModelNames, rollupLedger } from './rollup.js';

const SINCE = Date.parse('2026-10-07T12:00:00.000Z');
const UNTIL = Date.parse('2026-10-08T12:00:00.000Z');

function row(stage: string, model: string, tokensBefore: number, tokensAfter: number, createdAt = '2026-10-08T00:00:00.000Z'): LedgerRow {
  return { model, ticket: 1, stage, tokensBefore, tokensAfter, saved: tokensBefore - tokensAfter, createdAt };
}

describe('rollupLedger', () => {
  it('groups rows by role and model with counts and savings', () => {
    const rollup = rollupLedger(
      [
        row('engineer', 'sonnet', 1000, 700),
        row('engineer', 'sonnet', 500, 400),
        row('engineer', 'opus', 2000, 1500),
        row('reviewer', 'sonnet', 300, 300),
        row('reviewer', 'opus', 400, 100),
        row('reviewer', 'opus', 600, 500),
      ],
      { sinceMs: SINCE, untilMs: UNTIL },
    );
    expect(rollup).toEqual({
      schemaVersion: 1,
      since: '2026-10-07T12:00:00.000Z',
      until: '2026-10-08T12:00:00.000Z',
      groups: [
        { role: 'engineer', model: 'opus', calls: 1, tokensBefore: 2000, tokensAfter: 1500, saved: 500, percentSaved: 25 },
        { role: 'engineer', model: 'sonnet', calls: 2, tokensBefore: 1500, tokensAfter: 1100, saved: 400, percentSaved: 26.7 },
        { role: 'reviewer', model: 'opus', calls: 2, tokensBefore: 1000, tokensAfter: 600, saved: 400, percentSaved: 40 },
        { role: 'reviewer', model: 'sonnet', calls: 1, tokensBefore: 300, tokensAfter: 300, saved: 0, percentSaved: 0 },
      ],
    });
  });

  it('leaves out rows outside the time window', () => {
    const rollup = rollupLedger(
      [
        row('engineer', 'sonnet', 100, 50, '2026-10-07T11:59:59.999Z'),
        row('engineer', 'sonnet', 200, 100, '2026-10-07T12:00:00.000Z'),
        row('engineer', 'sonnet', 400, 200, '2026-10-08T12:00:00.000Z'),
        row('reviewer', 'opus', 800, 400, '2026-10-09T00:00:00.000Z'),
      ],
      { sinceMs: SINCE, untilMs: UNTIL },
    );
    expect(rollup.groups).toEqual([
      { role: 'engineer', model: 'sonnet', calls: 1, tokensBefore: 200, tokensAfter: 100, saved: 100, percentSaved: 50 },
    ]);
  });

  it('leaves out local model rows', () => {
    const rollup = rollupLedger(
      [row('engineer', 'sonnet', 1000, 800), row('chores', 'qwen3.5:9b', 5000, 5000), row('critic', 'gemma', 3000, 3000)],
      { sinceMs: SINCE, untilMs: UNTIL, localModels: new Set(['qwen3.5:9b', 'gemma']) },
    );
    expect(rollup.groups.map((g) => g.model)).toEqual(['sonnet']);
    expect(rollup.groups.reduce((sum, g) => sum + g.tokensBefore, 0)).toBe(1000);
  });

  it('gives no groups for an empty ledger', () => {
    expect(rollupLedger([], { sinceMs: SINCE, untilMs: UNTIL }).groups).toEqual([]);
  });
});

describe('localModelNames', () => {
  it('collects keys and ids of Ollama and SystemOne models only', () => {
    const models: Partial<ModelsConfig> = {
      sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' },
      muse: { provider: 'opencode', id: 'muse-1' },
      qwen: { provider: 'ollama', id: 'qwen3.5:9b' },
      laya: { provider: 'local-systemone', id: 'laya-1' },
    };
    expect([...localModelNames(models)].sort()).toEqual(['laya', 'laya-1', 'qwen', 'qwen3.5:9b']);
  });
});
