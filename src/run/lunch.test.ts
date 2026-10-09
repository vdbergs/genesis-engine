import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../ceo/chat.js';
import { LunchStateStore } from '../lunch/state.js';
import { FakeNotifier } from '../notify/fake.js';
import type { PendingState } from '../pending/index.js';
import { isDraining } from './drain.js';
import { createLunchController } from './lunch.js';

describe('createLunchController', () => {
  let dir: string;
  let notifier: FakeNotifier;
  let clock: number;
  const pendingState: PendingState = {
    changes: [
      { sha: 'a', ticket: 7, urgency: 'urgent', at: 0 },
      { sha: 'b', ticket: null, urgency: 'routine', at: 0 },
    ],
    oldestAt: 0,
  };
  const make = () =>
    createLunchController({
      deps: {
        stateDir: dir,
        factory: 'f',
        chat: new ChatStore({ stateDir: dir }),
        events: { record: () => undefined },
        notifier,
        log: () => undefined,
        now: () => clock,
      },
      config: {},
      pending: { refresh: async () => pendingState },
      busy: () => ({ review: 0, critic: 0, qa: 0, merging: 0, flights: 0 }),
      settleMs: 1000,
      now: () => clock,
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lunch-ctl-'));
    notifier = new FakeNotifier();
    clock = 10 * 60 * 60_000;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('decides from the pending changes and starts a lunch with their tickets', async () => {
    const lunch = make();
    expect(await lunch.check()).toMatchObject({ lunch: true });
    await lunch.start('urgent');
    expect(isDraining(dir)).toBe(true);
    expect(new LunchStateStore(dir).read()?.tickets).toEqual([7]);
  });

  it('waits for the settle delay before saying it is back', async () => {
    new LunchStateStore(dir).write({ startedAt: 1, reason: 'r', tickets: [7], announcement: 'a' });
    const lunch = make();
    await lunch.back();
    expect(notifier.messages).toHaveLength(0);
    clock += 1000;
    await lunch.back();
    expect(notifier.messages).toHaveLength(1);
  });
});
