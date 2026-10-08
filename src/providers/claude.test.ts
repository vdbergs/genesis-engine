/**
 * Tests for the Claude provider via the Anthropic SDK.
 *
 * Every test injects a fake SDK client to avoid spending tokens.
 */

import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@anthropic-ai/sdk/resources/messages.mjs';
import { ClaudeProvider, createClaudeProvider, type ClaudeProviderConfig, type ClaudeRateLimitWarning } from './claude.js';
import { ProviderError } from './types.js';

/** A fake SDK response; only the fields the provider reads are filled in. */
function createFakeMessage(overrides: Record<string, unknown> = {}): Message {
  return {
    id: 'msg-123',
    type: 'message',
    role: 'assistant',
    content: [{ type: 'text', text: 'test response' }],
    model: 'claude-sonnet-5-5',
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 5 },
    ...overrides,
  } as unknown as Message;
}

function createTestConfig(): ClaudeProviderConfig {
  return {
    models: {
      sonnet: { id: 'claude-sonnet-5-5' },
      haiku: { id: 'claude-haiku-4-5-20251001' },
      opus: { id: 'claude-opus-5-5' },
    },
  };
}

function fakeClient(create = vi.fn().mockResolvedValue(createFakeMessage())) {
  return { client: { messages: { create } } as unknown as Anthropic, create };
}

function rateLimitError(retryAfterSeconds: string) {
  return new Anthropic.RateLimitError(429, undefined, 'Rate limited', new Headers({ 'retry-after': retryAfterSeconds }));
}

describe('ClaudeProvider', () => {
  it('sends the configured model ID and a sensible max_tokens', async () => {
    const { client, create } = fakeClient();
    await new ClaudeProvider(client, createTestConfig()).complete({ model: 'sonnet', prompt: 'hello' });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'claude-sonnet-5-5', max_tokens: 16000, messages: expect.any(Array) }),
      { headers: { 'x-genesis-caller': 'unknown' } },
    );
  });

  it.each([
    ['sonnet', undefined, 'medium'],
    ['opus', undefined, 'medium'],
    ['sonnet', 'high', 'medium'],
    ['opus', 'max', 'medium'],
    ['sonnet', 'medium', 'medium'],
    ['sonnet', 'low', 'low'],
    ['opus', 'minimal', 'low'],
  ])('sends %s an explicit output_config.effort (requested %s -> %s)', async (model, requested, expected) => {
    const { client, create } = fakeClient();
    await new ClaudeProvider(client, createTestConfig()).complete({ model, prompt: 'test', effort: requested });

    const params = create.mock.calls[0]?.[0];
    expect(params.output_config).toEqual({ effort: expected });
  });

  it('never sends a fixed thinking budget (rejected by Opus 5.5 and Sonnet 5.5)', async () => {
    const { client, create } = fakeClient();
    const provider = new ClaudeProvider(client, createTestConfig());
    await provider.complete({ model: 'sonnet', prompt: 'test', effort: 'high' });
    await provider.complete({ model: 'opus', prompt: 'test' });

    for (const [params] of create.mock.calls) {
      expect(params).not.toHaveProperty('thinking');
    }
  });

  it('sends no effort for Haiku 4.5, which rejects the parameter', async () => {
    const { client, create } = fakeClient();
    await new ClaudeProvider(client, createTestConfig()).complete({ model: 'haiku', prompt: 'test', effort: 'medium' });

    const params = create.mock.calls[0]?.[0];
    expect(params).not.toHaveProperty('output_config');
    expect(params).not.toHaveProperty('thinking');
  });

  it('sends effort, clamped to medium, for Haiku 5.5', async () => {
    const { client, create } = fakeClient();
    const config = { models: { ...createTestConfig().models, haiku: { id: 'claude-haiku-5-5' } } };
    await new ClaudeProvider(client, config).complete({ model: 'haiku', prompt: 'test', effort: 'high' });

    expect(create.mock.calls[0]?.[0]).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'medium' } });
  });

  it('maps SDK rate-limit errors to RateLimited with retry-after', async () => {
    const { client } = fakeClient(vi.fn().mockRejectedValue(rateLimitError('30')));
    const error = await new ClaudeProvider(client, createTestConfig())
      .complete({ model: 'sonnet', prompt: 'test' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('RateLimited');
    expect((error as ProviderError).retryAfterMs).toBe(30000);
  });

  it('handles other API errors gracefully', async () => {
    const { client } = fakeClient(vi.fn().mockRejectedValue(new Error('Internal server error')));
    await expect(new ClaudeProvider(client, createTestConfig()).complete({ model: 'sonnet', prompt: 'test' })).rejects.toMatchObject({
      code: 'ProviderError',
    });
  });

  it('maps connection refused to ProxyUnavailable', async () => {
    const error = new Anthropic.APIConnectionError({ message: 'ECONNREFUSED: Connection refused' });
    const { client } = fakeClient(vi.fn().mockRejectedValue(error));
    await expect(new ClaudeProvider(client, createTestConfig()).complete({ model: 'sonnet', prompt: 'test' })).rejects.toMatchObject({
      code: 'ProxyUnavailable',
    });
  });

  it('records token usage', async () => {
    const { client } = fakeClient(vi.fn().mockResolvedValue(createFakeMessage({ usage: { input_tokens: 100, output_tokens: 50 } })));
    const response = await new ClaudeProvider(client, createTestConfig()).complete({ model: 'sonnet', prompt: 'test' });

    expect(response.usage.input).toBe(100);
    expect(response.usage.output).toBe(50);
  });

  it('reports rate-limit warnings to the callback', async () => {
    const warnings: ClaudeRateLimitWarning[] = [];
    const { client } = fakeClient(vi.fn().mockRejectedValue(rateLimitError('10')));
    const provider = new ClaudeProvider(client, createTestConfig(), { onRateLimitWarning: (w) => warnings.push(w) });

    await provider.complete({ model: 'sonnet', prompt: 'test' }).catch(() => undefined);

    expect(warnings).toEqual([{ type: 'rate_limit_warning', retryAfterMs: 10000 }]);
  });

  it('handles tool calls in responses', async () => {
    const { client } = fakeClient(
      vi.fn().mockResolvedValue(
        createFakeMessage({
          content: [
            { type: 'text', text: 'I will call the tool' },
            { type: 'tool_use', id: 'tool-1', name: 'read_file', input: { path: '/test' } },
          ],
        }),
      ),
    );
    const response = await new ClaudeProvider(client, createTestConfig()).complete({
      model: 'sonnet',
      prompt: 'test',
      tools: [{ name: 'read_file', description: 'Read a file' }],
    });

    expect(response.text).toBe('I will call the tool');
    expect(response.toolCalls).toEqual([{ id: 'tool-1', name: 'read_file', input: { path: '/test' } }]);
  });

  it('maps stop reasons correctly', async () => {
    const create = vi.fn();
    const provider = new ClaudeProvider(fakeClient(create).client, createTestConfig());

    for (const [api, ours] of [
      ['end_turn', 'stop'],
      ['tool_use', 'tool_use'],
      ['max_tokens', 'max_tokens'],
    ] as const) {
      create.mockResolvedValue(createFakeMessage({ stop_reason: api }));
      expect((await provider.complete({ model: 'sonnet', prompt: 'test' })).stopReason).toBe(ours);
    }
  });

  it('fails clearly for unknown model keys', async () => {
    const { client } = fakeClient();
    await expect(new ClaudeProvider(client, createTestConfig()).complete({ model: 'unknown', prompt: 'test' })).rejects.toMatchObject({
      code: 'ProviderError',
    });
  });
});

describe('createClaudeProvider', () => {
  it('uses an injected client', () => {
    const { client } = fakeClient();
    expect(createClaudeProvider(createTestConfig(), 'http://127.0.0.1:8787', { client })).toBeInstanceOf(ClaudeProvider);
  });
});
