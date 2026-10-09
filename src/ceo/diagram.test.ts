import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalBoard } from '../board/index.js';
import { testConfig } from '../config/test-config.js';
import { FakeGitHub } from '../github/fake.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { ReviewStore } from '../review/index.js';
import { ChatStore, answerChat, splitDiagram, type ChatContext } from './chat.js';
import { ProposalStore, approveProposal, rejectProposal, validateProposals, type PlanContext } from './index.js';
import { createCeoSchedule } from './schedule.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';

const raw = {
  title: 'Add a status page',
  why: 'Owners need status.',
  build: ['Add route'],
  acceptance: ['Route returns 200'],
  ownerChecks: [],
  dependsOn: [],
  labels: [],
};

const planContext: PlanContext = { roadmap: 'Ship it', openIssueTitles: [], mergedPrTitles: [], needsYou: [] };
const chatContext: ChatContext = { snapshot: 's', recentEvents: [], openIssueTitles: [], pendingProposalTitles: [] };

describe('validateProposals diagrams', () => {
  const parse = (diagram: unknown) => validateProposals(JSON.stringify([{ ...raw, diagram }]), [], 3)[0]!;

  it('keeps a valid svg or html diagram', () => {
    expect(parse({ name: 'flow.svg', content: SVG }).diagram).toEqual({ name: 'flow.svg', data: SVG });
    expect(parse({ name: 'flow.html', content: '<p>x</p>' }).diagram?.name).toBe('flow.html');
  });

  it('drops a diagram that is not allowed but keeps the proposal', () => {
    for (const bad of [
      { name: 'x.exe', content: SVG },
      { name: 'x.png', content: SVG },
      { name: '../x.svg', content: SVG },
      { name: 'x.svg', content: 'a'.repeat(5 * 1024 * 1024 + 1) },
      { name: 'x.svg', content: '' },
      'flow.svg',
    ]) {
      const got = parse(bad);
      expect(got.title).toBe(raw.title);
      expect(got.diagram).toBeUndefined();
    }
  });
});

describe('ProposalStore onResolved', () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'ceo-diagram-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fires on filed and rejected, not on proposed or approved', () => {
    const resolved: string[] = [];
    const store = new ProposalStore({ stateDir: dir, onResolved: (id) => void resolved.push(id) });
    const [a, b] = store.add([raw, { ...raw, title: 'Other' }]);
    store.setStatus(a!.id, 'approved');
    store.setStatus(a!.id, 'proposed');
    expect(resolved).toEqual([]);
    store.setStatus(a!.id, 'filed', 5);
    store.setStatus(b!.id, 'rejected');
    expect(resolved).toEqual([a!.id, b!.id]);
  });
});

describe('CEO diagrams as review requests', () => {
  let dir: string;
  let board: LocalBoard;
  let reviews: ReviewStore;
  let proposals: ProposalStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-diagram-'));
    board = new LocalBoard({ dbPath: join(dir, 'board.db'), repoRoot: dir });
    reviews = new ReviewStore({ board, dir: join(dir, 'reviews') });
    proposals = new ProposalStore({ stateDir: dir, onResolved: (id) => reviews.archiveProposal(id) });
  });
  afterEach(() => {
    board.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function scheduledRun(): Promise<string> {
    const provider = new FakeProvider([createFakeResponse({ text: JSON.stringify([{ ...raw, diagram: { name: 'flow.svg', content: SVG } }]) })]);
    const schedule = createCeoSchedule({
      getState: async () => ({ queue: { availableCount: 0, pendingProposalCount: 0 }, context: planContext }),
      provider,
      config: testConfig(),
      github: new FakeGitHub(),
      store: proposals,
      reviews,
      notifier: { send: vi.fn() },
      factoryId: 'test',
      isPaused: () => false,
      log: () => {},
    });
    await schedule.wake();
    return proposals.list()[0]!.id;
  }

  it('a scheduled run files one request linked to the proposal, with no ticket', async () => {
    const id = await scheduledRun();
    const open = reviews.listOpen();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ proposal: id, ticket: null, fromRole: 'ceo', files: ['flow.svg'] });
    expect(reviews.readFile(open[0]!.id, 'flow.svg')?.data.toString()).toBe(SVG);
  });

  it('archives the request when the proposal is approved', async () => {
    const id = await scheduledRun();
    await approveProposal(proposals, new FakeGitHub(), id);
    expect(proposals.get(id)?.status).toBe('filed');
    expect(reviews.listOpen()).toEqual([]);
    expect(reviews.listArchive().items[0]).toMatchObject({ proposal: id, status: 'archived' });
  });

  it('archives the request when the proposal is rejected', async () => {
    const id = await scheduledRun();
    expect(reviews.count()).toBe(1);
    rejectProposal(proposals, id, 'no');
    expect(reviews.listOpen()).toEqual([]);
  });

  it('keeps the request open when filing the issue fails', async () => {
    const id = await scheduledRun();
    const github = new FakeGitHub();
    vi.spyOn(github, 'createIssue').mockRejectedValue(new Error('down'));
    await expect(approveProposal(proposals, github, id)).rejects.toThrow('down');
    expect(proposals.get(id)?.status).toBe('proposed');
    expect(reviews.count()).toBe(1);
  });

  it('a chat planning turn files the proposal diagram linked to it', async () => {
    const provider = new FakeProvider([
      createFakeResponse({ text: 'PLAN: a status page' }),
      createFakeResponse({ text: JSON.stringify([{ ...raw, diagram: { name: 'flow.svg', content: SVG } }]) }),
    ]);
    await answerChat({
      provider,
      config: testConfig(),
      store: new ChatStore({ stateDir: dir }),
      context: chatContext,
      message: 'Plan a status page',
      proposals,
      planContext: () => Promise.resolve(planContext),
      reviews,
    });
    expect(reviews.listOpen()).toMatchObject([{ proposal: proposals.list()[0]!.id, ticket: null, files: ['flow.svg'] }]);
  });

  it('a plain answer with a DIAGRAM block files an unlinked request and hides the markup', async () => {
    const chat = new ChatStore({ stateDir: dir });
    const provider = new FakeProvider([createFakeResponse({ text: `DIAGRAM: map.svg\n${SVG}\nEND DIAGRAM\nHere is the map.` })]);
    const answer = await answerChat({ provider, config: testConfig(), store: chat, context: chatContext, message: 'Show me the layout', reviews });
    expect(answer.reply).toBe('Here is the map.');
    expect(chat.list()[1]!.content).toBe('Here is the map.');
    expect(reviews.listOpen()).toMatchObject([{ proposal: null, ticket: null, files: ['map.svg'], title: 'Show me the layout' }]);
  });

  it('a reply without a diagram, or with a bad one, files nothing', async () => {
    const provider = new FakeProvider([
      createFakeResponse({ text: 'All quiet.' }),
      createFakeResponse({ text: 'DIAGRAM: bad.exe\nMZ\nEND DIAGRAM\nDone.' }),
    ]);
    const chat = new ChatStore({ stateDir: dir });
    await answerChat({ provider, config: testConfig(), store: chat, context: chatContext, message: 'Status?', reviews });
    const second = await answerChat({ provider, config: testConfig(), store: chat, context: chatContext, message: 'Draw', reviews });
    expect(second.reply).toBe('Done.');
    expect(reviews.count()).toBe(0);
    expect(splitDiagram('plain').text).toBe('plain');
  });
});
