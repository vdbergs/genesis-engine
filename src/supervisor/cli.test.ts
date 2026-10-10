import { describe, expect, it, vi } from 'vitest';
import type { Notification, Notifier } from '../notify/types.js';
import { fileRestartNotice, main } from './cli.js';

describe('fileRestartNotice', () => {
  it('files a needs_you notice naming the failed commit and the failure', async () => {
    const sent: Notification[] = [];
    const notifier: Notifier = { send: async (m) => void sent.push(m) };
    await fileRestartNotice('build failed: TS2304', { notifier, commit: () => 'abc1234', factory: 'acme/web' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'needs_you', factory: 'acme/web', reason: 'restart-rolled-back' });
    expect(JSON.stringify(sent[0])).toContain('abc1234');
    expect(JSON.stringify(sent[0])).toContain('build failed: TS2304');
  });

  it('words a startup failure as "could not start" and leaves the lunch state alone', async () => {
    const sent: Notification[] = [];
    const markRolledBack = vi.fn();
    const notifier: Notifier = { send: async (m) => void sent.push(m) };
    await fileRestartNotice('Headroom is not running', { notifier, commit: () => 'abc1234', factory: 'acme/web', lunch: { markRolledBack }, kind: 'startup' });
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0])).toContain('could not start on commit abc1234');
    expect(JSON.stringify(sent[0])).toContain('Headroom is not running');
    expect(markRolledBack).not.toHaveBeenCalled();
  });

  it('marks the saved lunch state as rolled back with the failure', async () => {
    const markRolledBack = vi.fn();
    const notifier: Notifier = { send: async () => undefined };
    await fileRestartNotice('check failed', { notifier, commit: () => 'abc1234', factory: 'acme/web', lunch: { markRolledBack } });
    expect(markRolledBack).toHaveBeenCalledWith('check failed');
  });
});

describe('crash command', () => {
  it("reads 'none' as an empty history, since Windows PowerShell drops empty arguments", async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await main(['crash', '--history', 'none', '--now', '1000']);
    expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual({ action: 'restart', history: [1000] });
    log.mockRestore();
  });
});
