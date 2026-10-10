import { describe, expect, it } from 'vitest';
import { snapshotFailedAlert } from '../board/flight.js';
import { fileRestartNotice } from '../supervisor/cli.js';
import type { Notification, Notifier } from '../notify/types.js';
import { isNeedsYouReason } from './reasons.js';

function fake(): { sent: Notification[]; notifier: Notifier } {
  const sent: Notification[] = [];
  return { sent, notifier: { send: async (m) => void sent.push(m) } };
}

function expectSpecific(n: Notification | undefined): void {
  expect(n?.type).toBe('needs_you');
  const reason = (n as { reason: string }).reason;
  expect(reason).not.toBe('other');
  expect(isNeedsYouReason(reason)).toBe(true);
}

describe('needs-you raise sites store a specific reason', () => {
  it('board snapshot failure', async () => {
    const { sent, notifier } = fake();
    snapshotFailedAlert(notifier, 'f')('boom');
    await new Promise((r) => setTimeout(r, 0));
    expectSpecific(sent[0]);
  });

  for (const kind of [undefined, 'rollback', 'startup', 'crash'] as const) {
    it(`restart notice (${kind ?? 'default'})`, async () => {
      const { sent, notifier } = fake();
      await fileRestartNotice('x', { notifier, commit: () => 'abc', factory: 'f', kind });
      expectSpecific(sent[0]);
    });
  }
});
