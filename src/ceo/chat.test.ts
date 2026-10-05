import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConfig } from '../config/test-config.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import {
  ChatStore,
  MAX_CHAT_MESSAGES,
  answerChat,
  buildChatPrompt,
  planningRequest,
  type ChatContext,
  type ChatMessage,
} from './chat.js';
import { ProposalStore, type PlanContext, type Proposal } from './index.js';

const context: ChatContext = {
  snapshot: 'Factory vdbergs/genesis-engine: open, normal, 1 agent working.',
  recentEvents: ['2026-10-05T10:00:00.000Z issue_started {"factory":"f","issue":7}'],
  openIssueTitles: ['Add dark mode', 'Fix the cache'],
  pendingProposalTitles: ['Add status page'],
};

const planContext: PlanContext = {
  roadmap: 'Phase 3: Ollama routing.',
  openIssueTitles: ['Add dark mode', 'Fix the cache'],
  mergedPrTitles: ['Run loop fix'],
  needsYou: [],
};

function proposal(title: string): Proposal {
  return { title, why: 'Because.', build: ['Do it'], acceptance: ['A test passes'], ownerChecks: [], dependsOn: [], labels: [] };
}

function msg(i: number): ChatMessage {
  return { role: i % 2 ? 'assistant' : 'user', content: `m${i}`, timestamp: i };
}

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

  it('stores messages in .state/ceo/chat.json and reads them back', () => {
    const store = new ChatStore({ stateDir: dir });
    store.append([msg(0), msg(1)]);
    expect(new ChatStore({ stateDir: dir }).list()).toEqual([msg(0), msg(1)]);
  });

  it('keeps only the last 50 messages', () => {
    const store = new ChatStore({ stateDir: dir });
    expect(MAX_CHAT_MESSAGES).toBe(50);
    for (let i = 0; i < 60; i += 2) store.append([msg(i), msg(i + 1)]);
    const all = store.list();
    expect(all).toHaveLength(50);
    expect(all[0]!.content).toBe('m10');
    expect(all[49]!.content).toBe('m59');
  });

  it('reads a missing or malformed file as empty', () => {
    const store = new ChatStore({ stateDir: dir });
    expect(store.list()).toEqual([]);
    mkdirSync(join(dir, 'ceo'), { recursive: true });
    writeFileSync(join(dir, 'ceo', 'chat.json'), '{ not json');
    expect(store.list()).toEqual([]);
    writeFileSync(join(dir, 'ceo', 'chat.json'), JSON.stringify([msg(0), { role: 'x' }]));
    expect(store.list()).toEqual([msg(0)]);
  });

  it('runs turns one at a time, even when one fails', async () => {
    const store = new ChatStore({ stateDir: dir });
    const order: string[] = [];
    const slow = store.exclusive(async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push('first');
      throw new Error('boom');
    });
    const fast = store.exclusive(async () => {
      order.push('second');
      return 2;
    });
    await expect(slow).rejects.toThrow('boom');
    await expect(fast).resolves.toBe(2);
    expect(order).toEqual(['first', 'second']);
  });
});

describe('planningRequest', () => {
  it('reads the request from a PLAN: line', () => {
    expect(planningRequest('PLAN: the Ollama routing work')).toBe('the Ollama routing work');
    expect(planningRequest('  plan:  dark mode\nextra')).toBe('dark mode');
  });

  it('is null for an ordinary answer', () => {
    expect(planningRequest('The next step is #12. I plan to review it.')).toBeNull();
  });
});

describe('answerChat', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-chat-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers a question with roles.ceo_chat and stores both messages', async () => {
    const config = testConfig();
    const provider = new FakeProvider([createFakeResponse({ text: 'One agent is on #7.' })]);
    const store = new ChatStore({ stateDir: dir });
    store.append([
      { role: 'user', content: 'Hello', timestamp: 1 },
      { role: 'assistant', content: 'Hi.', timestamp: 2 },
    ]);
    const proposals = new ProposalStore({ stateDir: dir });

    const answer = await answerChat({
      provider,
      config,
      store,
      context,
      message: 'What is the next step?',
      proposals,
      planContext: () => Promise.resolve(planContext),
      now: () => 100,
    });

    expect(answer.reply).toBe('One agent is on #7.');
    expect(answer.proposals).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    const request = provider.requests[0]!;
    expect(request.model).toBe(config.roles.ceo_chat.model);
    expect(request.effort).toBe(config.roles.ceo_chat.effort);
    expect(request.caller).toBe('ceo');
    for (const part of [context.snapshot, context.recentEvents[0]!, 'Fix the cache', 'Add status page', 'Owner: Hello', 'CEO: Hi.']) {
      expect(request.prompt).toContain(part);
    }
    expect(store.list().slice(-2)).toEqual([
      { role: 'user', content: 'What is the next step?', timestamp: 100 },
      { role: 'assistant', content: 'One agent is on #7.', timestamp: 100 },
    ]);
    expect(proposals.list()).toEqual([]);
  });

  it('runs the planner with the owner request for a planning request and replies with the titles', async () => {
    const config = testConfig();
    const proposals = new ProposalStore({ stateDir: dir });
    proposals.add([proposal('Add status page')]);
    const planned = [proposal('Route chores to Ollama'), proposal('Add the status page'), proposal('Fix the cache')];
    const provider = new FakeProvider([
      createFakeResponse({ text: 'PLAN: the Ollama routing work' }),
      createFakeResponse({ text: JSON.stringify(planned) }),
    ]);
    const store = new ChatStore({ stateDir: dir });

    const answer = await answerChat({
      provider,
      config,
      store,
      context,
      message: 'Plan the Ollama routing work',
      proposals,
      planContext: () => Promise.resolve(planContext),
    });

    // The planner's dedupe drops the pending and open duplicates.
    expect(answer.proposals).toEqual(['Route chores to Ollama']);
    expect(answer.reply).toContain('Route chores to Ollama');
    expect(answer.reply).toContain('proposals panel');
    expect(proposals.pendingTitles()).toEqual(['Add status page', 'Route chores to Ollama']);

    const planRequest = provider.requests[1]!;
    expect(planRequest.model).toBe(config.roles.ceo_plan.model);
    expect(planRequest.effort).toBe(config.roles.ceo_plan.effort);
    expect(planRequest.prompt).toContain('the Ollama routing work');
    expect(planRequest.prompt).toContain('Phase 3: Ollama routing.');
    expect(store.list().map((m) => m.content)).toEqual(['Plan the Ollama routing work', answer.reply]);
  });

  it('says so when the planner proposes nothing new', async () => {
    const proposals = new ProposalStore({ stateDir: dir });
    const provider = new FakeProvider([
      createFakeResponse({ text: 'PLAN: dark mode' }),
      createFakeResponse({ text: 'not json at all' }),
    ]);
    const store = new ChatStore({ stateDir: dir });
    const answer = await answerChat({
      provider,
      config: testConfig(),
      store,
      context,
      message: 'Plan dark mode',
      proposals,
      planContext: () => Promise.resolve(planContext),
    });
    expect(answer.proposals).toEqual([]);
    expect(answer.reply).toMatch(/nothing new/);
    expect(proposals.list()).toEqual([]);
    expect(store.list()).toHaveLength(2);
  });

  it('explains a planning request it cannot act on without a proposal store', async () => {
    const provider = new FakeProvider([createFakeResponse({ text: 'PLAN: dark mode' })]);
    const answer = await answerChat({
      provider,
      config: testConfig(),
      store: new ChatStore({ stateDir: dir }),
      context,
      message: 'Plan dark mode',
    });
    expect(answer.reply).toMatch(/cannot plan/);
    expect(provider.requests).toHaveLength(1);
  });

  it('stores nothing when the model fails', async () => {
    const provider = new FakeProvider([new Error('proxy down')]);
    const store = new ChatStore({ stateDir: dir });
    await expect(
      answerChat({ provider, config: testConfig(), store, context, message: 'Status?' }),
    ).rejects.toThrow('proxy down');
    expect(store.list()).toEqual([]);
  });
});

describe('buildChatPrompt', () => {
  it('tells the model how to signal a planning request and ends with the message', () => {
    const prompt = buildChatPrompt(context, [], 'How is it going?');
    expect(prompt).toContain('plain text only');
    expect(prompt).toContain('PLAN:');
    expect(prompt.endsWith('Owner: How is it going?')).toBe(true);
    expect(prompt).not.toContain('Conversation so far');
  });
});
