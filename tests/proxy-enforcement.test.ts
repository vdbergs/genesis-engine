/**
 * Every model call goes through the Headroom proxy (issue #182): the factory's
 * base URLs, the startup check, and the x-genesis-caller header against a stub proxy.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompressionConfig } from '../src/config/types.js';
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

    // The stub's reply shape only matters to the adapters; the request is what is under test.
    await claude.complete({ model: 'sonnet', prompt: 'hi', caller: 'ceo' }).catch(() => undefined);
    await ollama.complete({ model: 'q', prompt: 'hi', caller: 'engineer' }).catch(() => undefined);
    await opencode.complete({ model: 'm', prompt: 'hi', caller: 'reviewer' }).catch(() => undefined);
    await ollama.complete({ model: 'q', prompt: 'hi' }).catch(() => undefined);

    expect(seen.length).toBeGreaterThanOrEqual(4);
    for (const request of seen) {
      const value = request.headers[CALLER_HEADER];
      expect(typeof value === 'string' && value.length > 0).toBe(true);
    }
    expect(seen.map((r) => r.headers[CALLER_HEADER]).slice(0, 3)).toEqual(['ceo', 'engineer', 'reviewer']);
  });
});
