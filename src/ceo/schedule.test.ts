import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { FakeGitHub } from '../github/fake.js';
import { ProposalStore, type PlanContext, type QueueInfo } from './index.js';
import { createCeoSchedule } from './schedule.js';

const context: PlanContext = {
  roadmap: 'ROADMAP: ship the visual factory',
  openIssueTitles: [],
  mergedPrTitles: [],
  needsYou: [],
};

const proposal = {
  title: 'Add a status page',
  why: 'Owners need status.',
  build: ['Add route'],
  acceptance: ['Route returns 200'],
  ownerChecks: [],
  dependsOn: [],
  labels: ['size:small'],
};

describe('CeoSchedule while draining', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-drain-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('plans nothing while draining, and plans again once the drain is cancelled', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const logs: string[] = [];
    const queue: QueueInfo = { availableCount: 0, pendingProposalCount: 0 };
    const getState = vi.fn(async () => ({ queue, context }));
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify([proposal]) })]);
    const complete = vi.spyOn(provider, 'complete');
    let draining = true;

    const schedule = createCeoSchedule({
      getState,
      provider,
      config: testConfig(),
      github: new FakeGitHub(),
      store,
      notifier: { send: vi.fn() },
      factoryId: 'test',
      isPaused: () => false,
      log: (line) => logs.push(line),
      isDraining: () => draining,
    });

    await schedule.wake();
    await schedule.wake();
    expect(getState).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(store.list()).toHaveLength(0);
    expect(logs.filter((l) => l.includes('lunch break'))).toHaveLength(1);

    draining = false;
    await schedule.wake();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(store.list()).toHaveLength(1);
  });
});

describe('CeoSchedule auto-approve', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-auto-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const rules = { risk_keywords: ['auth', 'migration'], risk_labels: [], small_keywords: [] };
  const queue: QueueInfo = { availableCount: 0, pendingProposalCount: 0 };

  function setup(
    proposals: Array<Record<string, unknown>>,
    ceo: Record<string, unknown>,
    clock: { t: number } = { t: new Date(2026, 9, 9, 12).getTime() },
  ) {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const logs: string[] = [];
    const recorded: unknown[] = [];
    const notifier = { send: vi.fn() };
    const config = testConfig({
      ceo: { ...testConfig().ceo!, ...ceo } as never,
      dispatcher: { ...testConfig().dispatcher, rules },
    });
    const schedule = createCeoSchedule({
      getState: async () => ({ queue, context }),
      provider: new FakeProvider([createFakeResponse({ text: JSON.stringify(proposals) })]),
      config,
      github,
      store,
      notifier,
      factoryId: 'test',
      isPaused: () => false,
      log: (line) => logs.push(line),
      now: () => clock.t,
      events: { record: (e) => recorded.push(e) },
    });
    return { store, github, logs, recorded, notifier, schedule, clock };
  }

  it('files a listed, non-risky category with the label and an event, and tells the owner nothing', async () => {
    const t = setup([{ ...proposal, category: 'tests' }], { auto_approve: ['tests', 'docs'] });
    await t.schedule.wake();
    const [stored] = t.store.list();
    expect(stored).toMatchObject({ status: 'filed', autoApproved: true });
    const issues = await t.github.listOpenIssues();
    expect(issues[0].labels).toContain('ceo:auto-approved');
    expect(t.recorded).toEqual([expect.objectContaining({ kind: 'ceo_auto_approved', issue: stored.issue, category: 'tests' })]);
    expect(t.notifier.send).not.toHaveBeenCalled();
  });

  it('keeps an unlisted category and a risky proposal for the owner', async () => {
    const t = setup(
      [
        { ...proposal, title: 'Add a status page', category: 'other' },
        { ...proposal, title: 'Tests for the auth module', category: 'tests' },
      ],
      { auto_approve: ['tests'] },
    );
    await t.schedule.wake();
    expect(t.store.list().map((p) => p.status)).toEqual(['proposed', 'proposed']);
    expect(t.store.list().some((p) => p.autoApproved)).toBe(false);
    expect(t.notifier.send).toHaveBeenCalledWith(expect.objectContaining({ count: 2 }));
  });

  it('keeps everything for the owner when auto_approve is false', async () => {
    const t = setup([{ ...proposal, category: 'tests' }], { auto_approve: false });
    await t.schedule.wake();
    expect(t.store.list()[0].status).toBe('proposed');
  });

  it('holds the daily cap, and the count starts over the next day', async () => {
    const proposals = [1, 2, 3].map((n) => ({ ...proposal, title: `Unique topic number ${n} xq${n}`, category: 'docs' }));
    const t = setup(proposals, { auto_approve: ['docs'], auto_approve_max_per_day: 2, plan_minutes: 1 });
    await t.schedule.wake();
    expect(t.store.list().map((p) => p.status)).toEqual(['filed', 'filed', 'proposed']);
    expect(t.logs).toContainEqual(expect.stringContaining('cap reached'));
    expect(t.notifier.send).toHaveBeenCalledWith(expect.objectContaining({ count: 1 }));
    const today = new Date(t.clock.t).setHours(0, 0, 0, 0);
    expect(t.store.autoFiledSince(today)).toHaveLength(2);
    expect(t.store.autoFiledSince(today + 24 * 3_600_000)).toHaveLength(0);
  });
});

describe('CeoSchedule lunch', () => {
  const queue: QueueInfo = { availableCount: 5, pendingProposalCount: 0 };
  type Lunch = NonNullable<Parameters<typeof createCeoSchedule>[0]['lunch']>;
  const build = (lunch: Lunch, draining = false) => {
    const logs: string[] = [];
    const getState = vi.fn(async () => ({ queue, context }));
    const schedule = createCeoSchedule({
      getState,
      provider: new FakeProvider([]),
      config: testConfig(),
      github: new FakeGitHub(),
      store: new ProposalStore({ stateDir: mkdtempSync(join(tmpdir(), 'ceo-lunch-')) }),
      notifier: { send: vi.fn() },
      factoryId: 'test',
      isPaused: () => false,
      log: (line) => logs.push(line),
      isDraining: () => draining,
      lunch,
    });
    return { schedule, getState, logs };
  };

  it('starts the lunch break once the decision says yes, and plans nothing that tick', async () => {
    const lunch = {
      check: vi.fn(async () => ({ lunch: true, reason: 'an urgent change is waiting' })),
      start: vi.fn(async () => undefined),
      back: vi.fn(async () => undefined),
    };
    const { schedule, getState } = build(lunch);
    await schedule.wake();
    expect(lunch.start).toHaveBeenCalledTimes(1);
    expect(lunch.start).toHaveBeenCalledWith('an urgent change is waiting');
    expect(getState).not.toHaveBeenCalled();
  });

  it('posts the back notice before checking, and plans on when the decision says no', async () => {
    const order: string[] = [];
    const lunch = {
      check: vi.fn(async () => {
        order.push('check');
        return { lunch: false, reason: 'quiet' };
      }),
      start: vi.fn(async () => undefined),
      back: vi.fn(async () => void order.push('back')),
    };
    const { schedule, getState } = build(lunch);
    await schedule.wake();
    expect(order).toEqual(['back', 'check']);
    expect(lunch.start).not.toHaveBeenCalled();
    expect(getState).toHaveBeenCalled();
  });

  it('does not check or start while draining', async () => {
    const lunch = { check: vi.fn(), start: vi.fn(), back: vi.fn() };
    const { schedule } = build(lunch, true);
    await schedule.wake();
    expect(lunch.check).not.toHaveBeenCalled();
    expect(lunch.start).not.toHaveBeenCalled();
    expect(lunch.back).not.toHaveBeenCalled();
  });

  it('logs a failing lunch step and carries on planning', async () => {
    const lunch = {
      check: vi.fn(async () => {
        throw new Error('git broke');
      }),
      start: vi.fn(),
      back: vi.fn(async () => undefined),
    };
    const { schedule, getState, logs } = build(lunch);
    await schedule.wake();
    expect(logs).toContain('CEO: lunch failed: git broke');
    expect(getState).toHaveBeenCalled();
  });
});
