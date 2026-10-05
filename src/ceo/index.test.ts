import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { ProposalStore, planProposals, type PlanContext } from './index.js';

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
