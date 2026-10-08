/**
 * Tests for the model provider interface, FakeProvider and registry.
 *
 * No network access: every provider under test is a FakeProvider or an
 * in-memory stub.
 */
import { describe, expect, it, vi } from 'vitest';
import { createFakeResponse, FakeProvider } from './fake.js';
import { createClaudeBackends, createProvider, type RegistryConfig } from './registry.js';
import { clampClaudeEffort, ProviderError } from './types.js';

function makeConfig(): RegistryConfig {
  return {
    models: {
      sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' },
      muse: { provider: 'opencode', id: 'opencode/muse-spark-1-3-contributor-free' },
      qwen: { provider: 'ollama', id: 'qwen3.5:9b', num_ctx: 131072 },
      laya: { provider: 'local-systemone', id: 'laya' },
    },
  };
}

describe('FakeProvider', () => {
  it('returns scripted responses in order', async () => {
    const fake = new FakeProvider([
      createFakeResponse({ text: 'first' }),
      createFakeResponse({ text: 'second' }),
    ]);
    const first = await fake.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'hello' }],
    });
    const second = await fake.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'again' }],
    });
    expect(first.text).toBe('first');
    expect(second.text).toBe('second');
    expect(fake.pending).toBe(0);
  });

  it('replays scripted errors', async () => {
    const rateLimited = new ProviderError('RateLimited', 'slow down', { retryAfterMs: 1000 });
    const fake = new FakeProvider([rateLimited, createFakeResponse({ text: 'recovered' })]);
    await expect(fake.complete({ model: 'muse', prompt: 'hi' })).rejects.toBe(rateLimited);
    const next = await fake.complete({ model: 'muse', prompt: 'hi' });
    expect(next.text).toBe('recovered');
  });

  it('records every request it receives', async () => {
    const fake = new FakeProvider([createFakeResponse(), createFakeResponse()]);
    await fake.complete({
      model: 'qwen',
      messages: [{ role: 'user', content: 'one' }],
      effort: 'low',
      tools: [{ name: 'read' }],
    });
    await fake.complete({ model: 'qwen', prompt: 'two' });
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]?.model).toBe('qwen');
    expect(fake.requests[0]?.messages).toEqual([{ role: 'user', content: 'one' }]);
    expect(fake.requests[0]?.effort).toBe('low');
    expect(fake.requests[0]?.tools).toEqual([{ name: 'read' }]);
    expect(fake.requests[1]?.prompt).toBe('two');
  });

  it('fails clearly when the script is empty', async () => {
    const fake = new FakeProvider();
    const error = await fake
      .complete({ model: 'muse', prompt: 'hi' })
      .catch((error: unknown) => error);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('ProviderError');
    // The request is still recorded even though nothing was scripted.
    expect(fake.requests).toHaveLength(1);
  });

  it('supports enqueueing after construction', async () => {
    const fake = new FakeProvider();
    fake.enqueue(createFakeResponse({ text: 'late' }));
    fake.enqueueMany([new ProviderError('ContextOverflow', 'too big')]);
    expect(fake.pending).toBe(2);
    await expect(fake.complete({ model: 'gemma', prompt: 'a' })).resolves.toMatchObject({
      text: 'late',
    });
    await expect(fake.complete({ model: 'gemma', prompt: 'b' })).rejects.toMatchObject({
      code: 'ContextOverflow',
    });
  });
});

describe('clampClaudeEffort', () => {
  it('defaults missing effort to medium', () => {
    expect(clampClaudeEffort(undefined)).toBe('medium');
  });

  it('clamps high to medium and keeps low', () => {
    expect(clampClaudeEffort('high')).toBe('medium');
    expect(clampClaudeEffort('medium')).toBe('medium');
    expect(clampClaudeEffort('low')).toBe('low');
  });

  it('falls back to medium for unknown values', () => {
    expect(clampClaudeEffort('max')).toBe('medium');
    expect(clampClaudeEffort('')).toBe('medium');
  });
});

describe('createProvider with a local model', () => {
  it('builds an Ollama provider that calls local.ollama directly', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ message: { content: 'hi' }, prompt_eval_count: 3, eval_count: 2 }),
    });
    vi.stubGlobal('fetch', fetchFn);
    try {
      const provider = createProvider('qwen', makeConfig(), {}, { local: { ollama: 'http://127.0.0.1:11434/' } });
      const result = await provider.complete({ model: 'qwen', prompt: 'hello' });
      expect(result.text).toBe('hi');
      expect(fetchFn.mock.calls[0]?.[0]).toBe('http://127.0.0.1:11434/api/chat');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('createProvider', () => {
  it('sends an explicit medium effort for Claude requests with no effort', async () => {
    const claude = new FakeProvider([createFakeResponse()]);
    const provider = createProvider('sonnet', makeConfig(), { claude });
    await provider.complete({ model: 'sonnet', prompt: 'review this' });
    expect(claude.requests).toHaveLength(1);
    expect(claude.requests[0]?.effort).toBe('medium');
  });

  it('clamps a high Claude effort to medium', async () => {
    const claude = new FakeProvider([createFakeResponse()]);
    const provider = createProvider('sonnet', makeConfig(), { claude });
    await provider.complete({ model: 'sonnet', prompt: 'review this', effort: 'high' });
    expect(claude.requests[0]?.effort).toBe('medium');
  });

  it('passes a low Claude effort through untouched', async () => {
    const claude = new FakeProvider([createFakeResponse()]);
    const provider = createProvider('sonnet', makeConfig(), { claude });
    await provider.complete({ model: 'sonnet', prompt: 'quick reply', effort: 'low' });
    expect(claude.requests[0]?.effort).toBe('low');
  });

  it('leaves non-Claude effort alone', async () => {
    const opencode = new FakeProvider([createFakeResponse()]);
    const provider = createProvider('muse', makeConfig(), { opencode });
    await provider.complete({ model: 'muse', prompt: 'build this', effort: 'medium' });
    expect(opencode.requests[0]?.effort).toBe('medium');
  });

  it('throws a clear error for an unknown model key', () => {
    expect(() => createProvider('nope', makeConfig())).toThrow(/Unknown model "nope"/);
    expect(() => createProvider('nope', makeConfig())).toThrow(/Known models: /);
  });

  it('throws a clear error for an unknown provider kind', () => {
    const config: RegistryConfig = {
      models: { weird: { provider: 'carrier-pigeon', id: 'pigeon-1' } },
    };
    expect(() => createProvider('weird', config)).toThrow(
      /Unknown provider kind "carrier-pigeon".*Known kinds: claude, opencode, ollama, local-systemone/,
    );
  });

  it('fails calls without a backend instead of touching the network', async () => {
    const provider = createProvider('muse', makeConfig());
    await expect(provider.complete({ model: 'muse', prompt: 'hi' })).rejects.toMatchObject({
      code: 'ProviderError',
    });
  });

  it('falls back to UnimplementedAdapter without compression config for Ollama', async () => {
    const provider = createProvider('qwen', makeConfig());
    await expect(provider.complete({ model: 'qwen', prompt: 'hi' })).rejects.toMatchObject({
      code: 'ProviderError',
      message: /No adapter for provider "ollama"/,
    });
  });

  it('prefers an injected Ollama backend over creating one from compression config', async () => {
    const compression = {
      proxy: 'http://127.0.0.1:8787',
      route: 'all' as const,
      output_shaper: false,
      on_proxy_down: 'restart_then_pause' as const,
    };
    const injected = new FakeProvider([createFakeResponse({ text: 'injected' })]);
    const provider = createProvider('qwen', makeConfig(), { ollama: injected }, { compression });
    const result = await provider.complete({ model: 'qwen', prompt: 'hi' });
    expect(result.text).toBe('injected');
  });
});

describe('createClaudeBackends', () => {
  const models: RegistryConfig['models'] = {
    sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' },
    haiku: { provider: 'claude', id: 'claude-haiku-4-5-20251001' },
    muse: { provider: 'opencode', id: 'opencode/muse-spark-1.3-contributor-free' },
  };

  it('refuses to build a Claude backend without the Headroom proxy', () => {
    expect(() => createClaudeBackends({ models })).toThrow(/compression\.proxy/);
  });

  it('builds one api_key Claude backend, routed through the proxy, for the Claude models only', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key-not-used');
    try {
      const backends = createClaudeBackends({
        models,
        claude_auth: 'api_key',
        compression: { proxy: 'http://127.0.0.1:8787', route: 'all', output_shaper: false, on_proxy_down: 'restart_then_pause' },
      } as RegistryConfig);

      expect(Object.keys(backends)).toEqual(['claude']);
      const client = (backends.claude as unknown as { client: { baseURL: string } }).client;
      expect(client.baseURL).toBe('http://127.0.0.1:8787');
      const known = (backends.claude as unknown as { config: { models: Record<string, unknown> } }).config.models;
      expect(Object.keys(known).sort()).toEqual(['haiku', 'sonnet']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('builds no Claude backend when no model uses Claude', () => {
    const backends = createClaudeBackends({
      models: { muse: models.muse! },
      compression: { proxy: 'http://127.0.0.1:8787', route: 'all', output_shaper: false, on_proxy_down: 'restart_then_pause' },
    } as RegistryConfig);
    expect(backends).toEqual({});
  });
});
