import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { FakeGitHub } from '../github/fake.js';
import {
  ProposalStore,
  approveProposal,
  rejectProposal,
  planProposals,
  buildPrompt,
  shouldPlanNow,
  similarTitles,
  validateProposals,
  isAutoApprovable,
  type PlanContext,
  type Proposal,
  type QueueInfo,
} from './index.js';
import { RuleClassifier } from '../dispatcher/classify.js';
import type { CeoConfig } from '../config/types.js';
import { createCeoSchedule } from './schedule.js';
import { GreyboxSignoffStore } from '../greybox/index.js';
import { LocalBoard } from '../board/index.js';

const context: PlanContext = {
  roadmap: 'ROADMAP: ship the visual factory',
  openIssueTitles: ['Add dark mode', 'Fix the cache'],
  mergedPrTitles: ['Run loop fix'],
  needsYou: ['Approve the deploy'],
};

const good = {
  title: 'Add a status page',
  why: 'Owners need status.',
  build: ['Add route'],
  acceptance: ['Route returns 200'],
  ownerChecks: [],
  dependsOn: [],
  labels: ['size:small'],
};

describe('planProposals', () => {
  it('keeps valid proposals, drops malformed and duplicate ones, fixes visual criteria', async () => {
    const reply = [
      good,
      { title: 'No body' },
      { ...good, title: 'add DARK mode' },
      { ...good, title: 'Polish the map', acceptance: ['Unit test passes', 'A screenshot shows the map'] },
    ];
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify(reply) })]);
    const result = await planProposals({ provider, config: testConfig(), context });
    expect(result.map((p) => p.title)).toEqual(['Add a status page', 'Polish the map']);
    expect(result[1].acceptance).toEqual(['Unit test passes']);
    expect(result[1].ownerChecks).toEqual(['A screenshot shows the map']);
    expect(provider.requests[0].model).toBe(testConfig().roles.ceo_plan.model);
  });

  it('puts the roadmap, open issue titles and house rules in the prompt', async () => {
    const provider = new FakeProvider([createFakeResponse({ text: '[]' })]);
    await planProposals({ provider, config: testConfig(), context });
    const prompt = provider.requests[0].prompt ?? '';
    expect(prompt).toContain('ROADMAP: ship the visual factory');
    expect(prompt).toContain('Add dark mode');
    expect(prompt).toContain('at most 6 build bullets');
    expect(prompt).toContain('check with tests');
    expect(prompt).toContain('ownerChecks');
    expect(prompt).toContain('Do not duplicate an open issue');
  });

  it('caps proposals at ceo.max_proposals', async () => {
    const reply = [1, 2, 3].map((n) => ({ ...good, title: `T${n}` }));
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify(reply) })]);
    const config = testConfig({ ceo: { max_proposals: 2 } });
    expect(await planProposals({ provider, config, context })).toHaveLength(2);
  });
});

describe('greybox gate on proposals', () => {
  const reply = [
    { ...good, title: 'Paint the HQ', labels: ['painterly'] },
    { ...good, title: 'Final hero art', labels: [' Final-Art '] },
    { ...good, title: 'Greybox the plaza', labels: ['greybox', 'painterly'] },
    { ...good, title: 'Plain work', labels: [] },
  ];
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-greybox-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('drops painterly and final-art proposals with no sign-off and logs why', async () => {
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify(reply) })]);
    const logs: string[] = [];
    const result = await planProposals({
      provider,
      config: testConfig(),
      context,
      greybox: { signedOff: () => false, log: (line) => logs.push(line) },
    });
    expect(result.map((p) => p.title)).toEqual(['Greybox the plaza', 'Plain work']);
    expect(logs).toEqual([
      'CEO: dropped "Paint the HQ": painterly/final-art waits for greybox sign-off',
      'CEO: dropped "Final hero art": painterly/final-art waits for greybox sign-off',
    ]);
  });

  it('reads the sign-off on every plan, so a later sign-off lets them through', async () => {
    const signoff = new GreyboxSignoffStore({ stateDir: dir });
    const store = new ProposalStore({ stateDir: dir });
    const logs: string[] = [];
    const provider = new FakeProvider([
      createFakeResponse({ text: JSON.stringify([reply[0]]) }),
      createFakeResponse({ text: JSON.stringify([reply[0]]) }),
    ]);
    const schedule = createCeoSchedule({
      getState: async () => ({ queue: { availableCount: 0, pendingProposalCount: 0 }, context }),
      provider,
      config: testConfig({ ceo: { max_proposals: 5, plan_minutes: 0 } }),
      github: new FakeGitHub(),
      store,
      greybox: signoff,
      notifier: { send: vi.fn() },
      factoryId: 'test',
      isPaused: () => false,
      log: (line) => logs.push(line),
    });

    await schedule.wake();
    expect(store.list()).toHaveLength(0);
    expect(logs).toContainEqual(expect.stringContaining('dropped "Paint the HQ"'));

    signoff.record('owner', '', new Date('2026-10-08T09:00:00.000Z'));
    await schedule.wake();
    expect(store.list().map((p) => p.proposal.title)).toEqual(['Paint the HQ']);
  });
});

describe('duplicate proposals', () => {
  it('treats reworded titles of the same work as duplicates', () => {
    // The pairs the CEO actually proposed twice on 2026-10-05.
    expect(similarTitles('Headroom: every model call goes through the proxy', 'Headroom: guarantee every model call goes through the proxy')).toBe(true);
    expect(similarTitles('Headroom: run it as a persistent service with health checks', 'Headroom: run the proxy as a persistent service with health checks')).toBe(true);
    expect(similarTitles('Resource bar: show Headroom savings', 'Resource bar: show Headroom savings')).toBe(true);
    expect(similarTitles('Resource bar: show Headroom savings', 'Headroom: measure real token savings on factory traffic')).toBe(false);
    expect(similarTitles('Add dark mode', 'Fix the cache')).toBe(false);
  });

  it('drops proposals matching taken titles and repeats within one reply', () => {
    const reply = JSON.stringify([
      { ...good, title: 'Headroom: guarantee every model call goes through the proxy' },
      { ...good, title: 'Add a status page' },
      { ...good, title: 'Add the status page' },
    ]);
    const kept = validateProposals(reply, ['Headroom: every model call goes through the proxy'], 5);
    expect(kept.map((p) => p.title)).toEqual(['Add a status page']);
  });

  it('drops a proposal with 8 acceptance criteria and keeps one with 5', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `Criterion ${i}`);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kept = validateProposals(
      JSON.stringify([{ ...good, title: 'Too big', acceptance: many(8) }, { ...good, title: 'Right size', acceptance: many(5) }]),
      [],
      5,
    );
    warn.mockRestore();
    expect(kept.map((p) => p.title)).toEqual(['Right size']);
  });

  it('tells the planner to keep proposals small and split bigger work into parts', () => {
    const prompt = buildPrompt(context, 3);
    expect(prompt).toContain('at most 5 acceptance criteria');
    expect(prompt).toContain('Part 1 / Part 2');
  });

  it('gives the planner the proposals still waiting for the owner, and skips them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ceo-'));
    try {
      const store = new ProposalStore({ stateDir: dir });
      store.add([{ ...good, title: 'Resource bar: show Headroom savings' }], 1);
      const provider = new FakeProvider([
        createFakeResponse({ text: JSON.stringify([{ ...good, title: 'Resource bar: show the Headroom savings' }]) }),
      ]);
      const proposals = await planProposals({ provider, config: testConfig(), context, store });
      expect(proposals).toEqual([]);
      expect(JSON.stringify(provider.requests[0])).toContain('Already proposed, waiting for the owner');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists finished work in the prompt and drops reworded proposals of it', async () => {
    const provider = new FakeProvider([
      createFakeResponse({ text: JSON.stringify([{ ...good, title: 'Resource bar: show the Headroom savings' }, good]) }),
    ]);
    const proposals = await planProposals({
      provider,
      config: testConfig(),
      context: { ...context, doneTitles: ['Resource bar: show Headroom savings'] },
    });
    expect(proposals.map((p) => p.title)).toEqual([good.title]);
    const prompt = JSON.stringify(provider.requests[0]);
    expect(prompt).toContain('## Already done (do not propose again)');
    expect(prompt).toContain('Resource bar: show Headroom savings');
  });

  it('keeps archived tickets in the done list the prompt is given', async () => {
    let at = 100 * 3_600_000;
    const board = new LocalBoard({ dbPath: ':memory:', repoRoot: tmpdir(), now: () => at });
    try {
      const t = board.addTicket({ title: 'Docs: the greybox palette', labels: ['genesis:merged'], state: 'closed' });
      board.finishFlight(board.startFlight().id, { status: 'shipped', items: [t.number] });
      at += 3 * 3_600_000;
      expect(board.sweepArchive(2 * 3_600_000)).toEqual([t.number]);
      expect(board.doneTitles()).toEqual(['Docs: the greybox palette']);
      const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify([good]) })]);
      await planProposals({ provider, config: testConfig(), context: { ...context, doneTitles: board.doneTitles() } });
      expect(JSON.stringify(provider.requests[0])).toContain('Docs: the greybox palette');
    } finally {
      board.close();
    }
  });
});

describe('ProposalStore', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips through the file', () => {
    const store = new ProposalStore({ stateDir: dir });
    const [added] = store.add([good], 1000);
    expect(added).toMatchObject({ status: 'proposed', createdAt: 1000, proposal: good });
    store.setStatus(added.id, 'filed', 42);
    const reread = new ProposalStore({ stateDir: dir }).list();
    expect(reread).toHaveLength(1);
    expect(reread[0]).toMatchObject({ id: added.id, status: 'filed', issue: 42 });
  });

  it('counts rejected proposals, and still does after a restart', () => {
    const store = new ProposalStore({ stateDir: dir });
    const added = store.add([good, { ...good, title: 'Second' }, { ...good, title: 'Third' }], 1000);
    expect(store.rejectedCount()).toBe(0);
    store.setStatus(added[0]!.id, 'rejected');
    store.setStatus(added[1]!.id, 'filed', 7);
    expect(store.rejectedCount()).toBe(1);
    expect(new ProposalStore({ stateDir: dir }).rejectedCount()).toBe(1);
  });

  it('survives a missing file', () => {
    expect(new ProposalStore({ stateDir: dir }).list()).toEqual([]);
  });

  it('survives a corrupt file', () => {
    mkdirSync(join(dir, 'ceo'));
    writeFileSync(join(dir, 'ceo', 'proposals.json'), '{not json');
    const store = new ProposalStore({ stateDir: dir });
    expect(store.list()).toEqual([]);
    store.add([good]);
    expect(store.list()).toHaveLength(1);
  });
});

describe('approveProposal', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-approve-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('files every section, resolves batch dependencies, and files once', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const [first, second] = store.add([
      good,
      { ...good, title: 'Second', ownerChecks: ['Looks right'], dependsOn: [0, 7, '#99'], labels: ['size:small'] },
    ]);
    await approveProposal(store, github, second.id);
    await approveProposal(store, github, second.id);
    await approveProposal(store, github, first.id);
    expect(await github.listOpenIssues()).toHaveLength(2);
    const firstIssue = store.get(first.id)!.issue!;
    const issue = github.getIssue(store.get(second.id)!.issue!);
    for (const heading of ['## Why', '## Build', '## Acceptance criteria', '## Owner checks']) {
      expect(issue.body).toContain(heading);
    }
    expect(issue.body).toContain(`Depends on #${firstIssue}, #99`);
    expect(issue.labels).toEqual(['size:small', 'ceo:proposed']);
    expect(store.get(second.id)!.status).toBe('filed');
  });

  it('refuses a rejected proposal and fails a walk through a rejected sibling', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const [first, second] = store.add([good, { ...good, title: 'Second', dependsOn: [0] }]);
    rejectProposal(store, first.id);
    await expect(approveProposal(store, github, first.id)).rejects.toThrow('was rejected');
    await expect(approveProposal(store, github, second.id)).rejects.toThrow('was rejected');
    expect(await github.listOpenIssues()).toHaveLength(0);
    expect(store.get(second.id)!.status).toBe('proposed');
  });

  it('files once when approvals run concurrently', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const [only] = store.add([good]);
    const results = await Promise.allSettled([
      approveProposal(store, github, only.id),
      approveProposal(store, github, only.id),
    ]);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(await github.listOpenIssues()).toHaveLength(1);
  });

  it('only rejects pending proposals', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const [only] = store.add([good]);
    await approveProposal(store, new FakeGitHub(), only.id);
    expect(() => rejectProposal(store, only.id)).toThrow('not pending');
    expect(store.rejectedTitles()).toEqual([]);
  });

  it('planProposals reads rejected titles from the store', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const [only] = store.add([good]);
    rejectProposal(store, only.id);
    const provider = new FakeProvider([createFakeResponse({ text: '[]' })]);
    await planProposals({ provider, config: testConfig(), context, store });
    expect(provider.requests[0].prompt).toContain(good.title);
  });
});

describe('rejected titles', () => {
  it('reach the planner context and are never proposed again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ceo-reject-'));
    try {
      const store = new ProposalStore({ stateDir: dir });
      const [stored] = store.add([good]);
      rejectProposal(store, stored.id, 'not now');
      expect(store.rejectedTitles()).toEqual([good.title]);
      const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify([good]) })]);
      const result = await planProposals({
        provider,
        config: testConfig(),
        context: { ...context, rejectedTitles: store.rejectedTitles() },
      });
      expect(provider.requests[0].prompt).toContain(good.title);
      expect(result).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('shouldPlanNow', () => {
  const queue: QueueInfo = { availableCount: 1, pendingProposalCount: 1 };

  it('plans when the queue is low', () => {
    const decision = shouldPlanNow(queue, testConfig().ceo!, false, null);
    expect(decision.shouldPlan).toBe(true);
  });

  it('does not plan when the queue is full', () => {
    const fullQueue: QueueInfo = { availableCount: 50, pendingProposalCount: 0 };
    const decision = shouldPlanNow(fullQueue, testConfig().ceo!, false, null);
    expect(decision.shouldPlan).toBe(false);
  });

  it('does not plan when Claude is paused', () => {
    const decision = shouldPlanNow(queue, testConfig().ceo!, true, null);
    expect(decision.shouldPlan).toBe(false);
  });

  it('does not plan within plan_minutes of the last run', () => {
    const planMinutes = testConfig().ceo!.plan_minutes!;
    const msAgo = planMinutes * 60_000 - 1000; // one second short
    const decision = shouldPlanNow(queue, testConfig().ceo!, false, msAgo);
    expect(decision.shouldPlan).toBe(false);
  });

  it('says how long ago it planned and when it plans next', () => {
    const planMinutes = testConfig().ceo!.plan_minutes!;
    const decision = shouldPlanNow(queue, testConfig().ceo!, false, 10 * 60_000);
    expect(decision.reason).toBe(`planned 10 minutes ago, next planning in ${planMinutes - 10} minutes`);
  });

  it('plans after plan_minutes have elapsed', () => {
    const planMinutes = testConfig().ceo!.plan_minutes!;
    const msAgo = planMinutes * 60_000 + 1000; // one second past
    const lowQueue: QueueInfo = { availableCount: 1, pendingProposalCount: 0 };
    const decision = shouldPlanNow(lowQueue, testConfig().ceo!, false, msAgo);
    expect(decision.shouldPlan).toBe(true);
  });

  it('does not plan when pending proposals reach max_pending', () => {
    const fullQueue: QueueInfo = { availableCount: 1, pendingProposalCount: testConfig().ceo!.max_pending! };
    const decision = shouldPlanNow(fullQueue, testConfig().ceo!, false, null);
    expect(decision.shouldPlan).toBe(false);
  });
});

describe('CeoSchedule', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-schedule-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('plans when the queue is low and logs the reason', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const logs: string[] = [];
    const queue: QueueInfo = { availableCount: 1, pendingProposalCount: 0 };
    const state = { queue, context };
    const config = testConfig();
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify([good]) })]);
    const notifier = { send: vi.fn() };

    const schedule = createCeoSchedule({
      getState: async () => state,
      provider,
      config,
      github,
      store,
      notifier,
      factoryId: 'test',
      isPaused: () => false,
      log: (line) => logs.push(line),
    });

    await schedule.wake();
    expect(logs).toContainEqual(expect.stringContaining('queue at 1'));
    expect(store.list().length).toBe(1);
  });

  it('does not plan when the queue is full', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const queue: QueueInfo = { availableCount: 50, pendingProposalCount: 0 };
    const state = { queue, context };
    const config = testConfig();
    const provider = new FakeProvider([]);
    const notifier = { send: vi.fn() };

    const schedule = createCeoSchedule({
      getState: async () => state,
      provider,
      config,
      github,
      store,
      notifier,
      factoryId: 'test',
      isPaused: () => false,
      log: () => {},
    });

    await schedule.wake();
    expect(provider.requests.length).toBe(0);
  });

  it('does not plan when paused', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const queue: QueueInfo = { availableCount: 1, pendingProposalCount: 0 };
    const state = { queue, context };
    const config = testConfig();
    const provider = new FakeProvider([]);
    const notifier = { send: vi.fn() };

    const schedule = createCeoSchedule({
      getState: async () => state,
      provider,
      config,
      github,
      store,
      notifier,
      factoryId: 'test',
      isPaused: () => true,
      log: () => {},
    });

    await schedule.wake();
    expect(provider.requests.length).toBe(0);
  });

  it('respects plan_minutes between runs', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const queue: QueueInfo = { availableCount: 1, pendingProposalCount: 0 };
    const state = { queue, context };
    const config = testConfig();
    const provider = new FakeProvider([
      createFakeResponse({ text: JSON.stringify([good]) }),
      createFakeResponse({ text: JSON.stringify([{ ...good, title: 'Second' }]) }),
    ]);
    const notifier = { send: vi.fn() };
    let now = 1000000;

    const schedule = createCeoSchedule({
      getState: async () => state,
      provider,
      config,
      github,
      store,
      notifier,
      factoryId: 'test',
      isPaused: () => false,
      log: () => {},
      now: () => now,
    });

    await schedule.wake();
    expect(provider.requests.length).toBe(1);

    // Try again less than plan_minutes later
    const planMs = config.ceo!.plan_minutes! * 60_000;
    now += planMs - 60_000;
    await schedule.wake();
    expect(provider.requests.length).toBe(1); // No new request

    // Try again after plan_minutes
    now += 2 * 60_000;
    await schedule.wake();
    expect(provider.requests.length).toBe(2); // Now it plans
  });

  it('does not plan when pending proposals reach max_pending', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const config = testConfig();
    const queue: QueueInfo = { availableCount: 1, pendingProposalCount: config.ceo!.max_pending! };
    const state = { queue, context };
    const provider = new FakeProvider([]);
    const notifier = { send: vi.fn() };

    const schedule = createCeoSchedule({
      getState: async () => state,
      provider,
      config,
      github,
      store,
      notifier,
      factoryId: 'test',
      isPaused: () => false,
      log: () => {},
    });

    await schedule.wake();
    expect(provider.requests.length).toBe(0);
  });

  it('auto-approves when enabled', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    const logs: string[] = [];
    const queue: QueueInfo = { availableCount: 1, pendingProposalCount: 0 };
    const state = { queue, context };
    const config = testConfig({ ceo: { ...testConfig().ceo!, auto_approve: ['other'] } });
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify([good]) })]);
    const notifier = { send: vi.fn() };

    const schedule = createCeoSchedule({
      getState: async () => state,
      provider,
      config,
      github,
      store,
      notifier,
      factoryId: 'test',
      isPaused: () => false,
      log: (line) => logs.push(line),
    });

    await schedule.wake();
    expect(store.list().some((p) => p.status === 'filed')).toBe(true);
    expect(logs).toContainEqual(expect.stringContaining('auto-approved'));
  });

  it('can be stopped', async () => {
    const store = new ProposalStore({ stateDir: dir });
    const github = new FakeGitHub();
    let wakeCount = 0;
    const queue: QueueInfo = { availableCount: 1, pendingProposalCount: 0 };
    const state = { queue, context };
    const config = testConfig();
    const provider = new FakeProvider([
      createFakeResponse({ text: JSON.stringify([good]) }),
      createFakeResponse({ text: JSON.stringify([{ ...good, title: 'Second' }]) }),
    ]);
    const notifier = { send: vi.fn() };

    const schedule = createCeoSchedule({
      getState: async () => {
        wakeCount++;
        return state;
      },
      provider,
      config,
      github,
      store,
      notifier,
      factoryId: 'test',
      isPaused: () => false,
      log: () => {},
      pollMs: 50,
    });

    schedule.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const wakeCountBefore = wakeCount;
    expect(wakeCountBefore).toBeGreaterThan(0);

    await schedule.stop();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(wakeCount).toBe(wakeCountBefore);
  });

  const lowQueue = { queue: { availableCount: 1, pendingProposalCount: 0 } as QueueInfo, context };
  const base = () => ({
    getState: async () => lowQueue,
    config: testConfig(),
    github: new FakeGitHub(),
    store: new ProposalStore({ stateDir: dir }),
    factoryId: 'test',
    isPaused: () => false,
    log: () => {},
  });

  it('does not retry before plan_minutes when the provider fails', async () => {
    const provider = new FakeProvider([new Error('provider down'), createFakeResponse({ text: JSON.stringify([good]) })]);
    const logs: string[] = [];
    const schedule = createCeoSchedule({
      ...base(),
      provider,
      notifier: { send: vi.fn() },
      log: (line) => logs.push(line),
      now: () => 1_000_000,
    });

    await schedule.wake();
    await schedule.wake();
    expect(provider.requests.length).toBe(1);
    expect(logs).toContainEqual(expect.stringContaining('plan failed: provider down'));
  });

  it('keeps proposals, auto-approves and does not re-plan when the notifier throws', async () => {
    const provider = new FakeProvider([
      createFakeResponse({ text: JSON.stringify([good]) }),
      createFakeResponse({ text: JSON.stringify([{ ...good, title: 'Second' }]) }),
    ]);
    const config = testConfig({ ceo: { ...testConfig().ceo!, auto_approve: ['other'] } });
    const parts = base();
    const schedule = createCeoSchedule({
      ...parts,
      config,
      provider,
      notifier: { send: vi.fn().mockRejectedValue(new Error('smtp down')) },
      now: () => 1_000_000,
    });

    await schedule.wake();
    await schedule.wake();
    expect(provider.requests.length).toBe(1);
    expect(parts.store.list()).toHaveLength(1);
    expect(parts.store.list()[0].status).toBe('filed');
  });

  it('wake after stop is a no-op', async () => {
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify([good]) })]);
    const getState = vi.fn(async () => lowQueue);
    const schedule = createCeoSchedule({ ...base(), getState, provider, notifier: { send: vi.fn() } });

    await schedule.stop();
    await schedule.wake();
    schedule.start();
    expect(getState).not.toHaveBeenCalled();
    expect(provider.requests.length).toBe(0);
  });

  it('logs an unchanged skip reason only once', async () => {
    const logs: string[] = [];
    const schedule = createCeoSchedule({
      ...base(),
      getState: async () => ({ queue: { availableCount: 50, pendingProposalCount: 0 }, context }),
      provider: new FakeProvider([]),
      notifier: { send: vi.fn() },
      log: (line) => logs.push(line),
    });
    await schedule.wake();
    await schedule.wake();
    expect(logs).toHaveLength(1);
  });
});

describe('buildPrompt pending changes', () => {
  it('includes the waiting-to-go-live section, and omits it when empty', () => {
    const lines = ['## Changes waiting to go live', '2 changes waiting to go live (since 09:15)'];
    expect(buildPrompt({ ...context, pendingChanges: lines }, 3)).toContain('2 changes waiting to go live (since 09:15)');
    expect(buildPrompt({ ...context, pendingChanges: [] }, 3)).not.toContain('waiting to go live');
    expect(buildPrompt(context, 3)).not.toContain('waiting to go live');
  });
});

describe('buildPrompt factory health', () => {
  it('includes the Factory health section when there are stats', () => {
    const prompt = buildPrompt({ ...context, factoryHealth: ['## Factory health (last 7 days)', '- Rescues: 2'] }, 3);
    expect(prompt).toContain('## Factory health (last 7 days)');
  });

  it('leaves it out when there is no history', () => {
    expect(buildPrompt({ ...context, factoryHealth: [] }, 3)).not.toContain('Factory health');
    expect(buildPrompt(context, 3)).not.toContain('Factory health');
  });
});

describe('proposal categories', () => {
  const classifier = new RuleClassifier({ risk_keywords: ['auth', 'migration'], risk_labels: ['risk:data'], small_keywords: [] });
  const cfg = (auto_approve: false | string[]): CeoConfig => ({ max_proposals: 5, auto_approve });
  const proposal = (category: Proposal['category'], extra: Partial<Proposal> = {}): Proposal => ({
    ...good,
    category,
    ...extra,
  });

  it('keeps a valid category, normalised, and defaults an unknown or missing one to other', () => {
    const text = JSON.stringify([
      { ...good, title: 'One', category: ' Tests ' },
      { ...good, title: 'Two', category: 'whatever' },
      { ...good, title: 'Three' },
    ]);
    expect(validateProposals(text, [], 5).map((p) => p.category)).toEqual(['tests', 'other', 'other']);
  });

  it('asks for a category in the prompt', () => {
    const prompt = buildPrompt({ roadmap: '', openIssueTitles: [], mergedPrTitles: [], needsYou: [] }, 3);
    expect(prompt).toContain('category');
    expect(prompt).toContain('small-fix');
  });

  it('is auto-approvable only for a listed category', () => {
    expect(isAutoApprovable(proposal('tests'), cfg(['tests', 'docs']), classifier)).toBe(true);
    expect(isAutoApprovable(proposal('greybox'), cfg(['tests', 'docs']), classifier)).toBe(false);
    expect(isAutoApprovable(proposal('tests'), cfg(false), classifier)).toBe(false);
  });

  it('is never auto-approvable when the dispatcher calls it risky', () => {
    expect(isAutoApprovable(proposal('tests', { title: 'Test the auth flow' }), cfg(['tests']), classifier)).toBe(false);
    expect(isAutoApprovable(proposal('docs', { why: 'Explain the migration' }), cfg(['docs']), classifier)).toBe(false);
    expect(isAutoApprovable(proposal('docs', { labels: ['risk:data'] }), cfg(['docs']), classifier)).toBe(false);
  });
});
