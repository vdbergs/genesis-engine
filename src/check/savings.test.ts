import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HeadroomLedger, type LedgerRow } from '../savings/ledger.js';
import { printChecks, runChecks, type CheckReport } from './index.js';
import { checkSavings, summariseLedger, type SavingsTotals, type SavingsWindow } from './savings.js';

vi.mock('./tasks.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./tasks.js')>()),
  // No real scheduler lookup in tests: every task registered and running.
  queryScheduledTasks: async (names: string[]) => Object.fromEntries(names.map((name) => [name, { registered: true, running: true }])),
}));

const NOW =Date.parse('2026-10-08T12:00:00.000Z');
const hoursAgo = (hours: number): string => new Date(NOW - hours * 60 * 60 * 1000).toISOString();

const FIXTURE: LedgerRow[] = [
  { model: 'opus', ticket: 1, stage: 'engineer', tokensBefore: 1000, tokensAfter: 700, saved: 300, createdAt: hoursAgo(1) },
  { model: 'sonnet', ticket: 1, stage: 'reviewer', tokensBefore: 3000, tokensAfter: 2000, saved: 1000, createdAt: hoursAgo(2) },
  { model: 'sonnet', ticket: 2, stage: 'engineer', tokensBefore: 2000, tokensAfter: 1500, saved: 500, createdAt: hoursAgo(23) },
  { model: 'opus', ticket: 3, stage: 'reviewer', tokensBefore: 4000, tokensAfter: 4000, saved: 0, createdAt: hoursAgo(25) },
];

function fixtureLedger(rows: LedgerRow[]): string {
  const path = join(mkdtempSync(join(tmpdir(), 'genesis-savings-')), 'ledger.db');
  const ledger = new HeadroomLedger(path);
  for (const row of rows) ledger.insert(row);
  ledger.close();
  return path;
}

function sum(group: Record<string, SavingsTotals>): Omit<SavingsTotals, 'percentSaved'> {
  const out = { tokensBefore: 0, tokensAfter: 0, saved: 0, calls: 0 };
  for (const totals of Object.values(group)) {
    out.tokensBefore += totals.tokensBefore;
    out.tokensAfter += totals.tokensAfter;
    out.saved += totals.saved;
    out.calls += totals.calls;
  }
  return out;
}

function withoutPercent(totals: SavingsTotals): Omit<SavingsTotals, 'percentSaved'> {
  return { tokensBefore: totals.tokensBefore, tokensAfter: totals.tokensAfter, saved: totals.saved, calls: totals.calls };
}

describe('headroom savings', () => {
  it('totals a fixture ledger to hand-computed numbers', () => {
    const { savings } = checkSavings(fixtureLedger(FIXTURE), NOW);
    // 24h: 1000+3000+2000 = 6000 before, 700+2000+1500 = 4200 after, 1800 saved = 30.0%.
    expect(savings?.day.total).toEqual({ tokensBefore: 6000, tokensAfter: 4200, saved: 1800, calls: 3, percentSaved: 30 });
    // All time adds 4000 before and after: 1800 of 10000 = 18.0%.
    expect(savings?.allTime.total).toEqual({ tokensBefore: 10000, tokensAfter: 8200, saved: 1800, calls: 4, percentSaved: 18 });
    // 24h engineer: 800 of 3000 = 26.7%.
    expect(savings?.day.byRole.engineer).toEqual({ tokensBefore: 3000, tokensAfter: 2200, saved: 800, calls: 2, percentSaved: 26.7 });
    // 24h sonnet: 1500 of 5000 = 30.0%.
    expect(savings?.day.byModel.sonnet).toEqual({ tokensBefore: 5000, tokensAfter: 3500, saved: 1500, calls: 2, percentSaved: 30 });
  });

  it('formats the check line with both percentages', () => {
    const { result } = checkSavings(fixtureLedger(FIXTURE), NOW);
    expect(result).toEqual({
      ok: true,
      message: '24h 30.0% saved (1800 of 6000 tokens), all time 18.0% saved (1800 of 10000 tokens)',
    });
  });

  it('breaks down by role and by model to the overall totals', () => {
    const savings = summariseLedger(FIXTURE, NOW);
    const windows: SavingsWindow[] = [savings.day, savings.allTime];
    for (const window of windows) {
      expect(sum(window.byRole)).toEqual(withoutPercent(window.total));
      expect(sum(window.byModel)).toEqual(withoutPercent(window.total));
    }
    expect(Object.keys(savings.allTime.byRole).sort()).toEqual(['engineer', 'reviewer']);
    expect(Object.keys(savings.allTime.byModel).sort()).toEqual(['opus', 'sonnet']);
  });

  it('leaves entries older than 24 hours out of the 24-hour figure but keeps them in all time', () => {
    const old: LedgerRow = { model: 'opus', ticket: 9, stage: 'planner', tokensBefore: 500, tokensAfter: 100, saved: 400, createdAt: hoursAgo(25) };
    const savings = summariseLedger([old], NOW);
    expect(savings.day.total.calls).toBe(0);
    expect(savings.day.total.tokensBefore).toBe(0);
    expect(savings.day.byRole.planner).toBeUndefined();
    expect(savings.allTime.total).toEqual({ tokensBefore: 500, tokensAfter: 100, saved: 400, calls: 1, percentSaved: 80 });
    expect(savings.allTime.byRole.planner?.calls).toBe(1);
  });

  it('reports no data for a missing or an empty ledger', () => {
    const missing = join(mkdtempSync(join(tmpdir(), 'genesis-savings-')), 'absent.db');
    expect(checkSavings(missing, NOW).result).toEqual({ ok: true, message: 'no data' });
    expect(checkSavings(fixtureLedger([]), NOW).result).toEqual({ ok: true, message: 'no data' });
  });

  it('keeps the exit code 0 when the ledger has no data', async () => {
    const report: CheckReport = {
      config: { ok: true, message: 'config loaded and validated' },
      headroom: { ok: true, message: 'proxy reachable' },
      local: { ok: true, message: 'ollama reachable' },
      claude: { ok: true, message: 'claude ok' },
      github: { ok: true, message: 'authenticated' },
      savings: { ok: true, message: 'no data' },
      rounds: { ok: true, message: 'no failed rounds in 7 days' },
      driftRequeue: { ok: true, message: 'none in the last 7 days' },
      outages: { ok: true, message: 'no headroom outages in 7 days' },
      laya: { ok: true, message: 'not set up' },
      loop: { ok: true, message: 'loop: not running' },
      needsYou: { ok: true, message: 'none in the last 7 days' },
      roundsByGroup: { ok: true, message: 'no data' },
      snapshots: { ok: true, message: 'none yet' },
      flights: { ok: true, message: 'no flights yet' },
      reviews: { ok: true, message: '0 open' },
      lunch: { ok: true, message: 'no breaks yet' },
      cooldowns: { ok: true, message: 'none' },
      tasks: { ok: true, message: 'x' },
      pending: { ok: true, message: 'x' },
      all_ok: true,
    };
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(printChecks(report)).toBe(0);
      expect(printChecks(report, { savings: true })).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('gives a passing check run no data from a missing ledger', async () => {
    vi.stubEnv('GITHUB_OWNER', 'test-owner');
    vi.stubEnv('GITHUB_REPO', 'test-repo');
    vi.stubEnv('GITHUB_TOKEN', 'test-token');
    const healthyFetch: typeof fetch = async (input: string | URL | Request) =>
      String(input).includes('/repos/')
        ? new Response(JSON.stringify([]), { status: 200 })
        : new Response(JSON.stringify({ models: [] }), { status: 200 });
    const missing = join(mkdtempSync(join(tmpdir(), 'genesis-savings-')), 'absent.db');
    const report = await runChecks(
      join(process.cwd(), 'genesis.config.yaml'),
      healthyFetch,
      healthyFetch,
      async () => ({ ok: true, message: 'claude ok' }),
      healthyFetch,
      missing,
    );
    vi.unstubAllEnvs();
    expect(report.savings).toEqual({ ok: true, message: 'no data' });
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(printChecks(report)).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});
