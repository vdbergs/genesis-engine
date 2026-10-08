import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider } from '../providers/registry.js';
import type { ModelProvider } from '../providers/types.js';
import { SavingsRecorder } from './index.js';
import { HeadroomLedger, openLedger } from './ledger.js';

const config = {
  models: { sonnet: { provider: 'claude', id: 'x' }, gemma: { provider: 'ollama', id: 'g' } },
};
const RESPONSE = { text: 'ok', toolCalls: [], usage: { input: 1, output: 1 }, stopReason: 'stop' as const };
const inner = (headroom?: { tokensBefore: number; tokensAfter: number }): ModelProvider => ({
  complete: async () => ({ ...RESPONSE, headroom }),
});
const store = { append: () => {} };
const quietLogger = () => ({ warn: vi.fn() });

describe('Headroom ledger', () => {
  let dir: string;
  let ledger: HeadroomLedger;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'headroom-ledger-'));
    ledger = new HeadroomLedger(join(dir, 'ledger.db'));
  });

  afterEach(() => {
    try {
      ledger.close();
    } catch {
      // Already closed by the test.
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes one row with saved = 300 for a proxied call reporting 1000 in and 700 out', async () => {
    const savings = new SavingsRecorder(store, ledger, quietLogger());
    const provider = createProvider('sonnet', config, { claude: inner({ tokensBefore: 1000, tokensAfter: 700 }) }, { savings });
    await provider.complete({ model: 'sonnet', prompt: 'hi', caller: 'engineer', ticket: 268 });

    const rows = ledger.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ model: 'sonnet', ticket: 268, stage: 'engineer', tokensBefore: 1000, tokensAfter: 700, saved: 300 });
    expect(Number.isNaN(new Date(rows[0]!.createdAt!).getTime())).toBe(false);
  });

  it('stores no ticket when the call has none', async () => {
    const savings = new SavingsRecorder(store, ledger, quietLogger());
    const provider = createProvider('sonnet', config, { claude: inner({ tokensBefore: 10, tokensAfter: 4 }) }, { savings });
    await provider.complete({ model: 'sonnet', prompt: 'hi', caller: 'ceo' });
    expect(ledger.rows()).toMatchObject([{ ticket: null, stage: 'ceo', saved: 6 }]);
  });

  it('writes no row for an Ollama call', async () => {
    const savings = new SavingsRecorder(store, ledger, quietLogger());
    const provider = createProvider('gemma', config, { ollama: inner({ tokensBefore: 1000, tokensAfter: 700 }) }, { savings });
    await provider.complete({ model: 'gemma', prompt: 'hi', caller: 'engineer', ticket: 1 });
    expect(ledger.rows()).toHaveLength(0);
  });

  it('writes no row for a cloud call Headroom reported no counts for', async () => {
    const savings = new SavingsRecorder(store, ledger, quietLogger());
    const provider = createProvider('sonnet', config, { claude: inner() }, { savings });
    await provider.complete({ model: 'sonnet', prompt: 'hi' });
    expect(ledger.rows()).toHaveLength(0);
  });

  it('still returns the response and logs a warning when the ledger cannot be written', async () => {
    ledger.close();
    const logger = quietLogger();
    const savings = new SavingsRecorder(store, ledger, logger);
    const provider = createProvider('sonnet', config, { claude: inner({ tokensBefore: 1000, tokensAfter: 700 }) }, { savings });

    const response = await provider.complete({ model: 'sonnet', prompt: 'hi', caller: 'engineer' });

    expect(response).toMatchObject({ ...RESPONSE, headroom: { tokensBefore: 1000, tokensAfter: 700 } });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]![0]).toMatch(/Could not write Headroom ledger row/);
  });

  it('opens no ledger, with a warning, when the database cannot be opened', () => {
    const logger = quietLogger();
    // A directory where the database file should be cannot be opened as one.
    expect(openLedger(dir, logger)).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
