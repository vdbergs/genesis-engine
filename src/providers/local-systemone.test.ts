/**
 * Tests for the Laya adapter (local-systemone).
 *
 * A loopback fake Ollama server stands in for the model: no model and no network beyond
 * 127.0.0.1. Each test scripts the reply it needs.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import { createLayaFallback } from '../dispatcher/fallback.js';
import type { LayaConfig, LocalConfig } from '../config/types.js';
import { LayaInvalidOutputError, LayaUnreachableError, LocalSystemOneProvider, modelFor, type LayaQuestion } from './local-systemone.js';
import { ProviderError } from './types.js';

type Reply = (body: unknown, res: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let reply: Reply;
let received: unknown[];

function layaConfig(overrides: Partial<LayaConfig> = {}): LayaConfig {
  return { ...testConfig().local.laya!, ...overrides };
}

/** The `local` block with Ollama at the fake server; `url` overrides it for the unreachable case. */
function local(overrides: Partial<LayaConfig> = {}, ollama = baseUrl): LocalConfig & { laya: LayaConfig } {
  return { ollama, laya: layaConfig(overrides) };
}

/** What Ollama's /api/chat returns when the model answered with `answer`. */
function chat(answer: unknown): unknown {
  return { message: { role: 'assistant', content: JSON.stringify(answer) } };
}

function sentModels(): unknown[] {
  return received.map((r) => (r as { body: { model: string } }).body.model);
}

function json(status: number, payload: unknown): Reply {
  return (_body, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
}

beforeEach(async () => {
  received = [];
  reply = json(500, { error: 'no reply scripted' });
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      received.push({ method: req.method, path: req.url, body: raw ? JSON.parse(raw) : undefined });
      reply(raw ? JSON.parse(raw) : undefined, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('LocalSystemOneProvider.decide', () => {
  it('posts to Ollama, not through Headroom', async () => {
    reply = json(200, chat({ probability: 0.5 }));
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      await new LocalSystemOneProvider(local()).decide({ kind: 'noul', decision: 'triage', question: 'Ok?' });
      const url = String(spy.mock.calls[0]?.[0]);
      expect(url).toBe(`${baseUrl}/api/chat`);
      expect(url).not.toContain(testConfig().compression.proxy);
    } finally {
      spy.mockRestore();
    }
  });

  it('sends the configured keep_alive on every request', async () => {
    reply = json(200, chat({ probability: 0.5 }));
    const provider = new LocalSystemOneProvider(local({ ollama_keep_alive: '10m' }));
    await provider.decide({ kind: 'noul', decision: 'triage', question: 'Ok?' });
    await provider.decide({ kind: 'noul', decision: 'routing', question: 'Ok?' });
    expect(received).toHaveLength(2);
    for (const r of received) expect((r as { body: { keep_alive: string } }).body.keep_alive).toBe('10m');
  });

  it('defaults keep_alive to 30m when the config key is missing', async () => {
    reply = json(200, chat({ probability: 0.5 }));
    await new LocalSystemOneProvider(local({ ollama_keep_alive: undefined })).decide({ kind: 'noul', decision: 'triage', question: 'Ok?' });
    expect((received[0] as { body: { keep_alive: string } }).body.keep_alive).toBe('30m');
  });

  it('reaches the Ollama server and never a distinct Headroom proxy', async () => {
    reply = json(200, chat({ probability: 0.5 }));
    let proxyHits = 0;
    const proxy = createServer((_req, res) => {
      proxyHits += 1;
      res.end('{}');
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    try {
      const config = testConfig();
      config.compression.proxy = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
      config.local = local();
      expect(config.compression.proxy).not.toBe(baseUrl);
      await new LocalSystemOneProvider(config.local as LocalConfig & { laya: LayaConfig }).decide({ kind: 'noul', decision: 'triage', question: 'Ok?' });
      expect(received).toHaveLength(1);
      expect(proxyHits).toBe(0);
    } finally {
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
  });

  it('round-trips a choice answer', async () => {
    reply = json(200, chat({ choice: 'docs', probability: 0.8 }));
    const provider = new LocalSystemOneProvider(local());
    const question: LayaQuestion = { kind: 'choice', decision: 'routing', question: 'What kind of change?', options: ['docs', 'code'] };

    const answer = await provider.decide(question);

    expect(answer).toEqual({ kind: 'choice', choice: 'docs', probability: 0.8 });
    expect(received[0]).toMatchObject({
      method: 'POST',
      path: '/api/chat',
      body: { model: layaConfig().model, stream: false, format: 'json' },
    });
  });

  it('round-trips a score answer', async () => {
    reply = json(200, chat({ score: 0.42, probability: 0.6 }));
    const provider = new LocalSystemOneProvider(local());

    const answer = await provider.decide({ kind: 'score', decision: 'triage', question: 'How hard?' });

    expect(answer).toEqual({ kind: 'score', score: 0.42, probability: 0.6 });
    const sent = received[0] as { body: { messages: { role: string; content: string }[] } };
    expect(sent.body.messages[0]?.content).toContain('How hard?');
  });

  it('round-trips a yes/no answer', async () => {
    reply = json(200, chat({ probability: 0.91 }));
    const provider = new LocalSystemOneProvider(local());

    const answer = await provider.decide({ kind: 'noul', decision: 'triage', question: 'Is it risky?' });

    expect(answer).toEqual({ kind: 'noul', probability: 0.91 });
  });

  it('rejects an answer that lacks the fields the question needs', async () => {
    reply = json(200, chat({ probability: 0.5 }));
    const provider = new LocalSystemOneProvider(local());

    await expect(provider.decide({ kind: 'score', decision: 'triage', question: 'How hard?' })).rejects.toBeInstanceOf(ProviderError);
  });

  it('rejects a choice that is not one of the options', async () => {
    reply = json(200, chat({ choice: 'maybe', probability: 0.5 }));
    const provider = new LocalSystemOneProvider(local());

    await expect(
      provider.decide({ kind: 'choice', decision: 'routing', question: 'Pick', options: ['yes', 'no'] }),
    ).rejects.toThrowError(/not one of the options/);
  });

  it.each([
    ['a probability above 1', { kind: 'noul', probability: 1.2 }],
    ['a negative probability', { kind: 'noul', probability: -0.1 }],
    ['a score above 1', { kind: 'score', score: 3, probability: 0.5 }],
    ['a missing probability', { kind: 'noul' }],
  ])('rejects %s as a ProviderError', async (_label, body) => {
    reply = json(200, chat(body));
    const provider = new LocalSystemOneProvider(local());
    const question: LayaQuestion = body.kind === 'score' ? { kind: 'score', decision: 'triage', question: 'q' } : { kind: 'noul', decision: 'triage', question: 'q' };

    await expect(provider.decide(question)).rejects.toBeInstanceOf(ProviderError);
  });

  it('rejects a body that is not JSON as a ProviderError', async () => {
    reply = (_body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('not json');
    };
    const provider = new LocalSystemOneProvider(local());

    await expect(provider.decide({ kind: 'noul', decision: 'triage', question: 'q' })).rejects.toThrowError(/malformed/);
  });

  it('rejects message content that is not JSON as a ProviderError', async () => {
    reply = json(200, { message: { role: 'assistant', content: 'sure, probably yes' } });
    const provider = new LocalSystemOneProvider(local());

    await expect(provider.decide({ kind: 'noul', decision: 'triage', question: 'q' })).rejects.toThrowError(/malformed/);
  });

  it('turns a non-2xx status into a ProviderError', async () => {
    reply = json(500, { error: 'model failed' });
    const provider = new LocalSystemOneProvider(local());

    await expect(provider.decide({ kind: 'noul', decision: 'triage', question: 'q' })).rejects.toThrowError(/returned 500/);
  });

  it('turns a hanging server into a timeout ProviderError', async () => {
    reply = () => undefined;
    const provider = new LocalSystemOneProvider(local({ timeout_ms: 50 }));

    await expect(provider.decide({ kind: 'noul', decision: 'triage', question: 'q' })).rejects.toThrowError(/timed out/);
  });

  it('turns an unreachable service into a ProviderError', async () => {
    const closed = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const provider = new LocalSystemOneProvider(local({}, closed));

    await expect(provider.decide({ kind: 'noul', decision: 'triage', question: 'q' })).rejects.toThrowError(/unreachable/);
    await expect(provider.decide({ kind: 'noul', decision: 'triage', question: 'q' })).rejects.toBeInstanceOf(LayaUnreachableError);
  });

  it('throws LayaInvalidOutputError for unparseable and schema-invalid output', async () => {
    const provider = new LocalSystemOneProvider(local());
    const question: LayaQuestion = { kind: 'noul', decision: 'triage', question: 'q' };

    reply = json(200, { message: { role: 'assistant', content: 'sure, probably yes' } });
    await expect(provider.decide(question)).rejects.toBeInstanceOf(LayaInvalidOutputError);
    reply = json(200, chat({ kind: 'noul', probability: 1.2 }));
    await expect(provider.decide(question)).rejects.toBeInstanceOf(LayaInvalidOutputError);
  });

  it('sends each decision type its own Ollama model', async () => {
    reply = json(200, chat({ choice: 'a', probability: 0.5, score: 0.5 }));
    const provider = new LocalSystemOneProvider(local({ model: 'default-tag', models: { triage: 'gemma', routing: 'qwen' } }));

    await provider.decide({ kind: 'score', decision: 'triage', question: 'How hard?' });
    await provider.decide({ kind: 'choice', decision: 'routing', question: 'Which role?', options: ['a', 'b'] });

    expect(sentModels()).toEqual(['gemma', 'qwen']);
  });

  it('keeps the model per decision type through the fallback wrapper', async () => {
    reply = json(200, chat({ choice: 'a', probability: 0.5, score: 0.5 }));
    const probe = { check: async () => ({ ok: true, reason: '' }), markFailed: () => undefined };
    const guard = createLayaFallback({ probe, settings: {} });
    const decider = guard.wrap(new LocalSystemOneProvider(local({ models: { triage: 'gemma', routing: 'qwen' } })));

    await decider.decide({ kind: 'score', decision: 'triage', question: 'How hard?' });
    await decider.decide({ kind: 'choice', decision: 'routing', question: 'Which role?', options: ['a', 'b'] });

    expect(sentModels()).toEqual(['gemma', 'qwen']);
  });

  it('falls back to the default model for a decision type with no entry', async () => {
    reply = json(200, chat({ probability: 0.5 }));
    const provider = new LocalSystemOneProvider(local({ model: 'default-tag', models: { triage: 'gemma' } }));

    await provider.decide({ kind: 'noul', decision: 'routing', question: 'q' });
    await provider.decide({ kind: 'noul', decision: 'pass_fail', question: 'q' });
    await provider.decide({ kind: 'noul', decision: 'triage', question: 'q' });

    expect(sentModels()).toEqual(['default-tag', 'default-tag', 'gemma']);
  });

  it('modelFor uses the default when no models map is set', () => {
    const config = layaConfig({ model: 'default-tag', models: undefined });
    expect(modelFor(config, 'triage')).toBe('default-tag');
    expect(modelFor(config, 'pass_fail')).toBe('default-tag');
  });

  it('complete() refuses, since Laya answers typed questions', async () => {
    const provider = new LocalSystemOneProvider(local());

    await expect(provider.complete()).rejects.toBeInstanceOf(ProviderError);
  });
});
