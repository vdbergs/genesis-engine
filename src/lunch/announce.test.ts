import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../ceo/chat.js';
import { testConfig } from '../config/test-config.js';
import type { Event } from '../events/types.js';
import { FakeNotifier } from '../notify/fake.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import type { ReviewStore } from '../review/store.js';
import { isDraining } from '../run/drain.js';
import { cancelLunch, postBackFromLunch, startLunch, type LunchDeps } from './announce.js';
import { LunchBreakStore } from './record.js';
import { LunchStateStore } from './state.js';

describe('lunch announcements', () => {
  let dir: string;
  let notifier: FakeNotifier;
  let events: Event[];
  let created: Array<{ title: string; question: string; fromRole: string }>;
  let deps: LunchDeps;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lunch-'));
    notifier = new FakeNotifier();
    events = [];
    created = [];
    deps = {
      stateDir: dir,
      factory: 'acme/web',
      chat: new ChatStore({ stateDir: dir }),
      events: { record: (event) => void events.push(event) },
      notifier,
      reviews: { create: (input: (typeof created)[number]) => void created.push(input) } as unknown as ReviewStore,
      tickets: async () => [12, 14],
      titleOf: (ticket) => (ticket === 12 ? 'Fix the door' : undefined),
      now: () => 1000,
      log: () => undefined,
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('posts the announcement to chat, event feed, board and notifications, then drains', async () => {
    const provider = new FakeProvider([createFakeResponse({ text: 'Lunch time: two fixes are waiting.' })]);
    expect(await startLunch({ ...deps, provider, config: testConfig() }, 'an urgent change is waiting')).toBe(true);

    expect(deps.chat.list()).toEqual([{ role: 'assistant', content: 'Lunch time: two fixes are waiting.', timestamp: 1000 }]);
    expect(events).toEqual([
      { kind: 'lunch_started', factory: 'acme/web', reason: 'an urgent change is waiting', tickets: [12, 14], timestamp: 1000 },
    ]);
    expect(created).toMatchObject([{ fromRole: 'ceo', title: 'Lunch break', question: 'Lunch time: two fixes are waiting.' }]);
    expect(notifier.messages).toEqual([{ type: 'ceo_notice', text: 'Lunch time: two fixes are waiting.' }]);
    expect(isDraining(dir)).toBe(true);
    expect(new LunchStateStore(dir).read()).toMatchObject({ startedAt: 1000, tickets: [12, 14] });
  });

  describe('break record', () => {
    it('stores the trigger and a restarted outcome', async () => {
      const breaks = new LunchBreakStore(':memory:');
      await startLunch({ ...deps, breaks }, 'quiet', 'owner');
      expect(breaks.list()).toMatchObject([{ startedAt: 1000, endedAt: null, trigger: 'owner', outcome: null }]);
      await postBackFromLunch({ ...deps, breaks });
      expect(breaks.list()).toMatchObject([{ trigger: 'owner', outcome: 'restarted', endedAt: 1000 }]);
    });

    it('defaults the trigger to ceo and stores a rollback', async () => {
      const breaks = new LunchBreakStore(':memory:');
      await startLunch({ ...deps, breaks }, 'quiet');
      new LunchStateStore(dir).markRolledBack('build failed');
      await postBackFromLunch({ ...deps, breaks });
      expect(breaks.list()).toMatchObject([{ trigger: 'ceo', outcome: 'rolled-back' }]);
    });

    it('replaces restarted with rolled-back when the rollback is marked later', async () => {
      const breaks = new LunchBreakStore(':memory:');
      await startLunch({ ...deps, breaks }, 'quiet');
      await postBackFromLunch({ ...deps, breaks });
      new LunchStateStore(dir).markRolledBack('check failed');
      await postBackFromLunch({ ...deps, breaks });
      expect(breaks.list()).toMatchObject([{ outcome: 'rolled-back' }]);
    });

    it('stores aborted when the break is cancelled', async () => {
      const breaks = new LunchBreakStore(':memory:');
      await startLunch({ ...deps, breaks }, 'quiet');
      cancelLunch({ ...deps, breaks });
      expect(breaks.list()).toMatchObject([{ outcome: 'aborted' }]);
    });

    it('still drains when the record cannot be written', async () => {
      const breaks = { start: () => { throw new Error('locked'); }, finish: () => undefined } as unknown as LunchBreakStore;
      expect(await startLunch({ ...deps, breaks }, 'quiet')).toBe(true);
      expect(isDraining(dir)).toBe(true);
    });
  });

  it('uses the template when the model fails', async () => {
    const provider = new FakeProvider([new Error('down')]);
    await startLunch({ ...deps, provider, config: testConfig() }, 'it is quiet');
    const text = deps.chat.list()[0]!.content;
    expect(text).toContain('lunch break: it is quiet');
    expect(text).toContain('2 changes are waiting');
    expect(notifier.messages).toEqual([{ type: 'ceo_notice', text }]);
  });

  it('posts nothing when a drain is already under way', async () => {
    await startLunch(deps, 'first');
    expect(await startLunch(deps, 'second')).toBe(false);
    expect(deps.chat.list()).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(notifier.messages).toHaveLength(1);
  });

  it('cancels: new work again and no stale lunch state', async () => {
    await startLunch(deps, 'first');
    cancelLunch(deps);
    expect(isDraining(dir)).toBe(false);
    expect(new LunchStateStore(dir).read()).toBeNull();
  });

  it('says what went live after the restart, once', async () => {
    await startLunch(deps, 'quiet');
    // The restarted process drains no more; the drain file is cleared by the exiting run.
    cancelDrainOnly();
    notifier.messages.length = 0;
    expect(await postBackFromLunch({ ...deps, now: () => 5000 })).toBe(true);
    const text = notifier.messages[0] as { text: string };
    expect(text.text).toContain('Back from lunch');
    expect(text.text).toContain('#12 Fix the door');
    expect(text.text).toContain('#14');
    expect(deps.chat.list().at(-1)!.content).toBe(text.text);
    expect(await postBackFromLunch(deps)).toBe(false);
    expect(notifier.messages).toHaveLength(1);
  });

  it('names the live commit of the orchestrator and the view in the back-from-lunch message', async () => {
    await startLunch(deps, 'quiet');
    cancelDrainOnly();
    notifier.messages.length = 0;
    await postBackFromLunch({ ...deps, commit: () => 'abc1234', viewCommit: async () => 'abc1234' });
    expect((notifier.messages[0] as { text: string }).text).toContain('Live commit abc1234 (orchestrator and view)');
  });

  it('names both commits when the view runs a different one', async () => {
    await startLunch(deps, 'quiet');
    cancelDrainOnly();
    notifier.messages.length = 0;
    await postBackFromLunch({ ...deps, commit: () => 'abc1234', viewCommit: async () => 'def5678' });
    expect((notifier.messages[0] as { text: string }).text).toContain('orchestrator abc1234, view def5678');
  });

  it('posts the rollback notice instead when the restart rolled back, once', async () => {
    await startLunch(deps, 'quiet');
    new LunchStateStore(dir).markRolledBack('build failed: TS2304');
    expect(await postBackFromLunch(deps)).toBe(true);
    const last = deps.chat.list().at(-1)!.content;
    expect(last).toContain('rolled back');
    expect(last).toContain('build failed: TS2304');
    expect(last).not.toContain('Live on the new build');
    expect(await postBackFromLunch(deps)).toBe(false);
  });

  it('still posts a rollback marked after the back notice was posted', async () => {
    await startLunch(deps, 'quiet');
    await postBackFromLunch(deps);
    new LunchStateStore(dir).markRolledBack('check failed');
    expect(await postBackFromLunch(deps)).toBe(true);
    expect(deps.chat.list().at(-1)!.content).toContain('rolled back');
    expect(await postBackFromLunch(deps)).toBe(false);
  });

  it('posts nothing without a lunch on record, and a rollback creates none', async () => {
    new LunchStateStore(dir).markRolledBack('nothing');
    expect(new LunchStateStore(dir).read()).toBeNull();
    expect(await postBackFromLunch(deps)).toBe(false);
  });

  function cancelDrainOnly(): void {
    rmSync(join(dir, 'drain.json'), { force: true });
  }
});
