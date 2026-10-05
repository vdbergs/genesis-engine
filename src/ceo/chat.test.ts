import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { ChatStore, completeChat, type ChatContext } from './chat.js';
import { ProposalStore } from './index.js';

const context: ChatContext = {
  snapshot: 'Factory idle',
  openIssueTitles: ['Add dark mode', 'Fix the cache'],
  mergedPrTitles: ['Run loop fix'],
  pendingProposalTitles: ['Add status page'],
};

describe('ChatStore', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-chat-'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores and retrieves messages', () => {
    const store = new ChatStore({ stateDir: dir, maxMessages: 50 });
    const msg1 = store.add({ role: 'user', content: 'Hello' }, 1000);
    store.add({ role: 'assistant', content: 'Hi there' }, 1001);
    expect(msg1).toMatchObject({ role: 'user', content: 'Hello', timestamp: 1000 });
    expect(store.list()).toHaveLength(2);
  });

  it('caps messages at maxMessages', () => {
    const store = new ChatStore({ stateDir: dir, maxMessages: 3 });
    for (let i = 0; i < 5; i++) {
      store.add({ role: 'user', content: `msg${i}` });
    }
    expect(store.list()).toHaveLength(3);
    expect(store.list()[0].content).toBe('msg2');
  });

  it('survives a missing file', () => {
    expect(new ChatStore({ stateDir: dir }).list()).toEqual([]);
  });

  it('survives a corrupt file', () => {
    mkdirSync(join(dir, 'ceo'));
    writeFileSync(join(dir, 'ceo', 'chat.json'), '{not json');
    const store = new ChatStore({ stateDir: dir });
    expect(store.list()).toEqual([]);
    store.add({ role: 'user', content: 'test' });
    expect(store.list()).toHaveLength(1);
  });
});

describe('completeChat', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-chat-test-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores a question and returns an answer', async () => {
    const store = new ChatStore({ stateDir: dir });
    const provider = new FakeProvider([createFakeResponse({ text: 'All systems nominal.' })]);
    const reply = await completeChat({
      provider,
      config: testConfig(),
      store,
      context,
      userMessage: 'What is going on?',
    });
    expect(reply).toBe('All systems nominal.');
    expect(store.list()).toHaveLength(2);
    expect(store.list()[0]).toMatchObject({ role: 'user', content: 'What is going on?' });
    expect(store.list()[1]).toMatchObject({ role: 'assistant', content: 'All systems nominal.' });
  });

  it('recognizes a planning request and calls the planner', async () => {
    const stateDir = dir;
    const chatStore = new ChatStore({ stateDir });
    const proposalStore = new ProposalStore({ stateDir });
    const provider = new FakeProvider([
      createFakeResponse({
        text: JSON.stringify([
          {
            title: 'New feature',
            why: 'It is needed',
            build: ['Build something'],
            acceptance: ['Should work'],
            ownerChecks: [],
            labels: ['enhancement'],
          },
        ]),
      }), // For planner
    ]);

    const reply = await completeChat({
      provider,
      config: testConfig(),
      store: chatStore,
      context,
      userMessage: 'Plan the next work items',
      proposalStore,
      planContext: {
        roadmap: 'Ship the visual factory',
        openIssueTitles: ['Add dark mode'],
        mergedPrTitles: ['Run loop fix'],
        needsYou: [],
      },
    });

    expect(reply).toContain('planned');
    expect(provider.requests[0].model).toBe(testConfig().roles.ceo_plan.model);
  });

  it('handles parsing errors gracefully', async () => {
    const store = new ChatStore({ stateDir: dir });
    const provider = new FakeProvider([createFakeResponse({ text: '{bad json' })]);
    const reply = await completeChat({
      provider,
      config: testConfig(),
      store,
      context,
      userMessage: 'Plan something',
      proposalStore: new ProposalStore({ stateDir: dir }),
      planContext: {
        roadmap: 'Ship it',
        openIssueTitles: [],
        mergedPrTitles: [],
        needsYou: [],
      },
    });
    // Should still return a reply about proposals (just none)
    expect(reply).toMatch(/planned|could not propose/i);
  });

  it('uses ceo_chat role for regular questions', async () => {
    const store = new ChatStore({ stateDir: dir });
    const provider = new FakeProvider([createFakeResponse({ text: 'Status report' })]);
    await completeChat({
      provider,
      config: testConfig(),
      store,
      context,
      userMessage: 'How are things?',
    });
    expect(provider.requests[0].model).toBe(testConfig().roles.ceo_chat.model);
    expect(provider.requests[0].effort).toBe('low');
  });
});
