/**
 * Every model call goes through the Headroom proxy (issue #182): the factory's
 * base URLs, the startup check, and the x-genesis-caller header against a stub proxy.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompressionConfig } from '../src/config/types.js';
import { buildAgentEnv } from '../src/providers/claude-agent.js';
import { createClaudeProvider } from '../src/providers/claude.js';
import { assertProxyBaseUrl, CALLER_HEADER, createModelClient } from '../src/providers/client-factory.js';
import { OllamaProvider } from '../src/providers/ollama.js';
import { OpenCodeProvider } from '../src/providers/opencode.js';

const PROXY = 'http://127.0.0.1:8787';

function compression(proxy = PROXY): CompressionConfig {
  return { proxy, route: 'all', output_shaper: false, on_proxy_down: 'restart_then_pause' };
}

describe('createModelClient', () => {
  it.each(['claude', 'opencode', 'ollama', 'local-systemone'] as const)(
    'returns the configured proxy URL for %s',
    (kind) => {
      expect(createModelClient(kind, compression()).baseUrl).toBe(PROXY);
      expect(createModelClient(kind, compression(`${PROXY}/`)).baseUrl).toBe(PROXY);
    },
  );

  it('gives the Claude and local clients a base URL equal to the proxy', () => {
    const claude = createClaudeProvider({ models: {} }, createModelClient('claude', compression()).baseUrl);
    expect((claude as unknown as { client: { baseURL: string } }).client.baseURL).toBe(PROXY);
    const ollama = new OllamaProvider(compression(), { provider: 'ollama', id: 'q', num_ctx: 1024 });
    expect((ollama as unknown as { baseUrl: string }).baseUrl).toBe(PROXY);
  });

  it('always supplies a non-empty caller header', () => {
    const client = createModelClient('ollama', compression());
    expect(client.headers('ceo')[CALLER_HEADER]).toBe('ceo');
    expect(client.headers()[CALLER_HEADER]).toBeTruthy();
    expect(client.headers('  ')[CALLER_HEADER]).toBeTruthy();
  });
});

describe('startup check', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('throws an error naming the agent when the base URL bypasses the proxy', () => {
    expect(() => assertProxyBaseUrl('engineer', 'https://api.example-provider.test', compression())).toThrow(
      /Agent "engineer" refused to start/,
    );
    expect(console.error).toHaveBeenCalled();
  });

  it('refuses through the factory too', () => {
    expect(() =>
      createModelClient('claude', compression(), { agent: 'reviewer', resolvedBaseUrl: 'http://10.0.0.5:11111' }),
    ).toThrow(/reviewer/);
  });

  it('accepts the proxy URL, with or without a trailing slash', () => {
    expect(() => assertProxyBaseUrl('ceo', `${PROXY}/`, compression())).not.toThrow();
  });
});

describe('x-genesis-caller against a stub proxy', () => {
  let server: Server;
  let proxy: string;
  let seen: Array<{ url: string | undefined; headers: IncomingHttpHeaders }>;

  beforeEach(async () => {
    seen = [];
    server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        seen.push({ url: req.url, headers: req.headers });
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url?.includes('/v1/messages')) {
          res.end(
            JSON.stringify({
              id: 'm',
              type: 'message',
              role: 'assistant',
              model: 'x',
              content: [{ type: 'text', text: 'ok' }],
              stop_reason: 'end_turn',
              usage: { input_tokens: 1, output_tokens: 1 },
            }),
          );
        } else {
          res.end(JSON.stringify({ message: { content: 'ok' }, done: true, output: [], parts: [] }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    proxy = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('carries a non-empty caller header on every request', async () => {
    const claude = createClaudeProvider({ models: { sonnet: { id: 'claude-sonnet-5-5' } } }, proxy, {
      client: new Anthropic({ baseURL: proxy, apiKey: 'test-key', maxRetries: 0 }),
    });
    const ollama = new OllamaProvider(compression(proxy), { provider: 'ollama', id: 'q', num_ctx: 1024 });
    const opencode = new OpenCodeProvider(compression(proxy), { provider: 'opencode', id: 'm' }, 'key');

    await claude.complete({ model: 'sonnet', prompt: 'hi', caller: 'ceo' });
    await ollama.complete({ model: 'q', prompt: 'hi', caller: 'engineer' });
    await opencode.complete({ model: 'm', prompt: 'hi', caller: 'reviewer' });
    await ollama.complete({ model: 'q', prompt: 'hi' });

    expect(seen).toHaveLength(4);
    for (const request of seen) {
      const value = request.headers[CALLER_HEADER];
      expect(typeof value === 'string' && value.length > 0).toBe(true);
    }
    expect(seen.map((r) => r.headers[CALLER_HEADER]).slice(0, 3)).toEqual(['ceo', 'engineer', 'reviewer']);
    expect(seen[3]?.headers[CALLER_HEADER]).toBe('unknown');
  });
});

describe('agent startup enforcement', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('refuses an Agent SDK session whose environment bypasses the proxy, naming the agent', () => {
    const env = { ANTHROPIC_BASE_URL: 'https://api.example-provider.test' };
    expect(() => buildAgentEnv(PROXY, 'subscription', env, 'engineer')).toThrow(/Agent "engineer" refused to start/);
  });

  it('points Agent SDK sessions at the proxy with the caller header, keeping existing headers', () => {
    const env = buildAgentEnv(PROXY, 'subscription', { ANTHROPIC_CUSTOM_HEADERS: 'x-team: core' }, 'ceo');
    expect(env.ANTHROPIC_BASE_URL).toBe(PROXY);
    expect(env.ANTHROPIC_CUSTOM_HEADERS?.split('\n')).toEqual(['x-team: core', `${CALLER_HEADER}: ceo`]);
  });

  it('refuses a Claude call from a client that bypasses the proxy', async () => {
    const bypass = new Anthropic({ baseURL: 'https://api.example-provider.test', apiKey: 'k' });
    const claude = createClaudeProvider({ models: { sonnet: { id: 'm' } } }, PROXY, { client: bypass });
    await expect(claude.complete({ model: 'sonnet', prompt: 'hi', caller: 'reviewer' })).rejects.toThrow(
      /Agent "reviewer" refused to start/,
    );
  });
});
