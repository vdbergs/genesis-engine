/** GET/POST /api/ceo/chat: answers, planning requests, history cap, origin and input checks. */

import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import { testConfig } from '../config/test-config.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { FakeGitHub } from '../github/fake.js';
import { FakeProvider, createFakeResponse } from '../providers/fake.js';
import { ChatStore, MAX_CHAT_MESSAGE_LENGTH, type ChatMessage } from '../ceo/chat.js';
import { ProposalStore } from '../ceo/index.js';
import { GenesisServer } from './server.js';
import type { ServeDependencies } from './types.js';

const ORIGIN = 'http://127.0.0.1:5717';

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolvePort(port));
    });
  });
}

describe('/api/ceo/chat', () => {
  let dir: string;
  let port: number;
  let server: GenesisServer;
  let provider: FakeProvider;
  let chatStore: ChatStore;
  let proposalStore: ProposalStore;

  const url = (): string => `http://127.0.0.1:${port}/api/ceo/chat`;
  const post = (body: unknown, headers: Record<string, string> = { Origin: ORIGIN }): Promise<Response> =>
    fetch(url(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  async function start(extra: Partial<ServeDependencies> = {}): Promise<void> {
    const config = testConfig();
    const deps: ServeDependencies = {
      config,
      factoryStore: new FactoryStore({ stateDir: dir }),
      eventLog: new EventLog({ stateDir: dir }),
      usageState: {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      },
      ladderConfig: { escalation: config.escalation, tiers: config.tiers, roles: config.roles, limits: config.limits } as LadderConfig,
      version: '0.1.0',
      factoryIds: ['vdbergs/genesis-engine'],
      github: new FakeGitHub({ issues: [{ title: 'Fix the cache' }] }),
      proposalStore,
      chatStore,
      provider,
      references: { repoRoot: dir },
      ...extra,
    };
    port = await freePort();
    server = new GenesisServer({ port, hostname: '127.0.0.1' }, deps);
    await server.start();
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ceo-chat-endpoint-'));
    provider = new FakeProvider();
    chatStore = new ChatStore({ stateDir: dir });
    proposalStore = new ProposalStore({ stateDir: dir });
  });

  afterEach(async () => {
    await server?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers a question with roles.ceo_chat and stores it', async () => {
    provider.enqueue(createFakeResponse({ text: 'Nothing is stuck.' }));
    await start();
    const res = await post({ message: 'Is anything stuck?' });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const body = (await res.json()) as { ok: boolean; reply: string; proposals: string[] };
    expect(body).toMatchObject({ ok: true, reply: 'Nothing is stuck.', proposals: [] });

    const request = provider.requests[0]!;
    expect(request.model).toBe(testConfig().roles.ceo_chat.model);
    expect(request.prompt).toContain('Fix the cache'); // open issues from GitHub
    expect(request.prompt).toContain('vdbergs/genesis-engine'); // the snapshot

    expect(chatStore.list().map((m) => [m.role, m.content])).toEqual([
      ['user', 'Is anything stuck?'],
      ['assistant', 'Nothing is stuck.'],
    ]);
    const history = (await (await fetch(url(), { headers: { Origin: ORIGIN } })).json()) as { messages: ChatMessage[] };
    expect(history.messages).toHaveLength(2);
  });

  it('creates proposals through the planner for a planning request', async () => {
    provider.enqueueMany([
      createFakeResponse({ text: 'PLAN: the Ollama routing work' }),
      createFakeResponse({
        text: JSON.stringify([
          { title: 'Route chores to Ollama', why: 'Save Claude.', build: ['Add a route'], acceptance: ['Test passes'] },
          { title: 'Fix the cache', why: 'Dup.', build: ['x'], acceptance: ['y'] },
        ]),
      }),
    ]);
    await start();
    const res = await post({ message: 'Plan the Ollama routing work' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply: string; proposals: string[] };
    expect(body.proposals).toEqual(['Route chores to Ollama']);
    expect(body.reply).toContain('Route chores to Ollama');
    expect(proposalStore.pendingTitles()).toEqual(['Route chores to Ollama']);
    expect(provider.requests[1]!.model).toBe(testConfig().roles.ceo_plan.model);
    expect(provider.requests[1]!.prompt).toContain('the Ollama routing work');

    // The new proposal is in the snapshot the proposals panel reads.
    const snapshot = (await (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json()) as { proposals: Array<{ title: string }> };
    expect(snapshot.proposals.map((p) => p.title)).toEqual(['Route chores to Ollama']);
  });

  it('keeps the history at 50 messages', async () => {
    chatStore.append(
      Array.from({ length: 50 }, (_, i): ChatMessage => ({ role: i % 2 ? 'assistant' : 'user', content: `old ${i}`, timestamp: i })),
    );
    provider.enqueue(createFakeResponse({ text: 'Fine.' }));
    await start();
    expect((await post({ message: 'And now?' })).status).toBe(200);
    const all = chatStore.list();
    expect(all).toHaveLength(50);
    expect(all[0]!.content).toBe('old 2');
    expect(all.slice(-2).map((m) => m.content)).toEqual(['And now?', 'Fine.']);
  });

  it('answers 502 and stores nothing when the model fails', async () => {
    provider.enqueue(new Error('proxy down'));
    await start();
    const res = await post({ message: 'Status?' });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain('proxy down');
    expect(chatStore.list()).toEqual([]);
  });

  it('follows the origin rules: a POST needs a loopback Origin', async () => {
    await start();
    expect((await post({ message: 'hi' }, { Origin: 'http://evil.example' })).status).toBe(403);
    expect((await post({ message: 'hi' }, {})).status).toBe(403);
    expect((await fetch(url(), { headers: { Origin: 'http://evil.example' } })).status).toBe(403);
    expect(provider.requests).toHaveLength(0);
    const preflight = await fetch(url(), { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('rejects bad input', async () => {
    await start();
    expect((await post('{ nope')).status).toBe(400);
    expect((await post({ message: '   ' })).status).toBe(400);
    expect((await post({ text: 'hi' })).status).toBe(400);
    expect((await post({ message: 'x'.repeat(MAX_CHAT_MESSAGE_LENGTH + 1) })).status).toBe(400);
    expect((await post({ message: 'x'.repeat(MAX_CHAT_MESSAGE_LENGTH * 5) })).status).toBe(413);
    expect(provider.requests).toHaveLength(0);
  });

  it('answers 501 without a chat store or provider', async () => {
    await start({ chatStore: undefined, provider: undefined });
    expect((await post({ message: 'hi' })).status).toBe(501);
  });
});
