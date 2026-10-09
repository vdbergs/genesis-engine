import { describe, expect, it } from 'vitest';
import type { Notification, Notifier } from '../notify/types.js';
import { fileRestartNotice } from './cli.js';

describe('fileRestartNotice', () => {
  it('files a needs_you notice naming the failed commit and the failure', async () => {
    const sent: Notification[] = [];
    const notifier: Notifier = { send: async (m) => void sent.push(m) };
    await fileRestartNotice('build failed: TS2304', { notifier, commit: () => 'abc1234', factory: 'acme/web' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'needs_you', factory: 'acme/web', reason: 'other' });
    expect(JSON.stringify(sent[0])).toContain('abc1234');
    expect(JSON.stringify(sent[0])).toContain('build failed: TS2304');
  });
});
