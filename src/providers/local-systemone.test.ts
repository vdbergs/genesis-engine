/**
 * Tests for the Laya adapter (local-systemone).
 *
 * A loopback fake decision server stands in for tools/laya/server.py: no model and no
 * network beyond 127.0.0.1. Each test scripts the reply it needs.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testConfig } from '../config/test-config.js';
import type { LayaConfig } from '../config/types.js';
import { LocalSystemOneProvider, type LayaQuestion } from './local-systemone.js';
import { ProviderError } from './types.js';

type Reply = (body: unknown, res: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let reply: Reply;
let received: unknown[];

function layaConfig(overrides: Partial<LayaConfig> = {}): LayaConfig {
  return { ...testConfig().local.laya!, ...overrides };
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
  it('posts to the local Laya endpoint, not through Headroom', async () => {
    reply = json(200, { kind: 'noul', probability: 0.5 });
    const settings = layaConfig({ url: baseUrl });
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      await new LocalSystemOneProvider(settings).decide({ kind: 'noul', question: 'Ok?' });
      const url = String(spy.mock.calls[0]?.[0]);
      expect(url.startsWith(settings.url)).toBe(true);
      expect(url).not.toContain(testConfig().compression.proxy);
    } finally {
      spy.mockRestore();
    }
  });

  it('round-trips a choice answer', async () => {
    reply = json(200, { kind: 'choice', choice: 'docs', probability: 0.8 });
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));
    const question: LayaQuestion = { kind: 'choice', question: 'What kind of change?', options: ['docs', 'code'] };

    const answer = await provider.decide(question);

    expect(answer).toEqual({ kind: 'choice', choice: 'docs', probability: 0.8 });
    expect(received[0]).toMatchObject({ method: 'POST', path: '/v1/systemone', body: question });
  });

  it('round-trips a score answer', async () => {
    reply = json(200, { kind: 'score', score: 0.42, probability: 0.6 });
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));

    const answer = await provider.decide({ kind: 'score', question: 'How hard?' });

    expect(answer).toEqual({ kind: 'score', score: 0.42, probability: 0.6 });
    expect(received[0]).toMatchObject({ body: { kind: 'score', question: 'How hard?' } });
  });

  it('round-trips a yes/no answer', async () => {
    reply = json(200, { kind: 'noul', probability: 0.91 });
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));

    const answer = await provider.decide({ kind: 'noul', question: 'Is it risky?' });

    expect(answer).toEqual({ kind: 'noul', probability: 0.91 });
  });

  it('rejects an answer whose kind does not match the question', async () => {
    reply = json(200, { kind: 'noul', probability: 0.5 });
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));

    await expect(provider.decide({ kind: 'score', question: 'How hard?' })).rejects.toBeInstanceOf(ProviderError);
  });

  it('rejects a choice that is not one of the options', async () => {
    reply = json(200, { kind: 'choice', choice: 'maybe', probability: 0.5 });
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));

    await expect(
      provider.decide({ kind: 'choice', question: 'Pick', options: ['yes', 'no'] }),
    ).rejects.toThrowError(/not one of the options/);
  });

  it.each([
    ['a probability above 1', { kind: 'noul', probability: 1.2 }],
    ['a negative probability', { kind: 'noul', probability: -0.1 }],
    ['a score above 1', { kind: 'score', score: 3, probability: 0.5 }],
    ['a missing probability', { kind: 'noul' }],
  ])('rejects %s as a ProviderError', async (_label, body) => {
    reply = json(200, body);
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));
    const question: LayaQuestion = body.kind === 'score' ? { kind: 'score', question: 'q' } : { kind: 'noul', question: 'q' };

    await expect(provider.decide(question)).rejects.toBeInstanceOf(ProviderError);
  });

  it('rejects a body that is not JSON as a ProviderError', async () => {
    reply = (_body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('not json');
    };
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));

    await expect(provider.decide({ kind: 'noul', question: 'q' })).rejects.toThrowError(/malformed/);
  });

  it('turns a non-2xx status into a ProviderError', async () => {
    reply = json(500, { error: 'model failed' });
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));

    await expect(provider.decide({ kind: 'noul', question: 'q' })).rejects.toThrowError(/returned 500/);
  });

  it('turns a hanging server into a timeout ProviderError', async () => {
    reply = () => undefined;
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl, timeout_ms: 50 }));

    await expect(provider.decide({ kind: 'noul', question: 'q' })).rejects.toThrowError(/timed out/);
  });

  it('turns an unreachable service into a ProviderError', async () => {
    const closed = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const provider = new LocalSystemOneProvider(layaConfig({ url: closed }));

    await expect(provider.decide({ kind: 'noul', question: 'q' })).rejects.toThrowError(/unreachable/);
  });

  it('complete() refuses, since Laya answers typed questions', async () => {
    const provider = new LocalSystemOneProvider(layaConfig({ url: baseUrl }));

    await expect(provider.complete()).rejects.toBeInstanceOf(ProviderError);
  });
});
