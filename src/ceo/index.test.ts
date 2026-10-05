import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { FakeGitHub } from '../github/fake.js';
import { ProposalStore, approveProposal, rejectProposal, planProposals, type PlanContext } from './index.js';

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
