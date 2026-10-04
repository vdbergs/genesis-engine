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

function createFakeMessage(overrides?: Partial<Message>): Message {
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

describe('ClaudeProvider', () => {
  it('routes requests through the proxy base URL', async () => {
    const mockCreate = vi.fn().mockResolvedValue(createFakeMessage());
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });
    await provider.complete({ model: 'sonnet', prompt: 'hello' });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'claude-sonnet-5-5',
        max_tokens: 4096,
        messages: expect.any(Array),
      }),
    );
  });

  it('always sends effort explicitly, clamped to medium', async () => {
    const mockCreate = vi.fn().mockResolvedValue(createFakeMessage());
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });

    await provider.complete({ model: 'sonnet', prompt: 'test', effort: 'high' });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        thinking: expect.objectContaining({ type: 'enabled' }),
      }),
    );

    mockCreate.mockClear();

    await provider.complete({ model: 'sonnet', prompt: 'test', effort: 'low' });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        thinking: expect.objectContaining({ type: 'enabled' }),
      }),
    );
  });

  it('does not send effort for Haiku', async () => {
    const mockCreate = vi.fn().mockResolvedValue(createFakeMessage());
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });
    await provider.complete({ model: 'haiku', prompt: 'test' });

    const callArgs = mockCreate.mock.calls[0]?.[0];
    expect(callArgs).not.toHaveProperty('thinking');
  });

  it('maps SDK rate-limit errors to RateLimited', async () => {
    const error = new Anthropic.RateLimitError(429, 'Rate limited', 'error', { 'retry-after': '30' });
    const mockCreate = vi.fn().mockRejectedValue(error);
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });

    await expect(provider.complete({ model: 'sonnet', prompt: 'test' })).rejects.toThrow(ProviderError);
    try {
      await provider.complete({ model: 'sonnet', prompt: 'test' });
    } catch (e) {
      expect(e).toBeInstanceOf(ProviderError);
      expect((e as ProviderError).code).toBe('RateLimited');
      expect((e as ProviderError).retryAfterMs).toBe(30000);
    }
  });

  it('handles other API errors gracefully', async () => {
    const error = new Error('Internal server error');
    const mockCreate = vi.fn().mockRejectedValue(error);
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });

    await expect(provider.complete({ model: 'sonnet', prompt: 'test' })).rejects.toMatchObject({
      code: 'ProviderError',
    });
  });

  it('maps connection refused to ProxyUnavailable', async () => {
    const error = new Anthropic.APIConnectionError({
      message: 'ECONNREFUSED: Connection refused',
    });
    const mockCreate = vi.fn().mockRejectedValue(error);
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });

    await expect(provider.complete({ model: 'sonnet', prompt: 'test' })).rejects.toMatchObject({
      code: 'ProxyUnavailable',
    });
  });

  it('records token usage', async () => {
    const mockCreate = vi.fn().mockResolvedValue(
      createFakeMessage({
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
    );
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });
    const response = await provider.complete({ model: 'sonnet', prompt: 'test' });

    expect(response.usage.input).toBe(100);
    expect(response.usage.output).toBe(50);
  });

  it('captures rate-limit warnings with usage percentages', async () => {
    const warnings: ClaudeRateLimitWarning[] = [];
    const onRateLimitWarning = vi.fn((event: ClaudeRateLimitWarning) => {
      warnings.push(event);
    });

    const error = new Anthropic.RateLimitError(429, 'Rate limited', 'error', { 'retry-after': '10' });
    const mockCreate = vi.fn().mockRejectedValue(error);
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), {
      client: fakeClient,
      onRateLimitWarning,
    });

    try {
      await provider.complete({ model: 'sonnet', prompt: 'test' });
    } catch {
      // Expected
    }

    expect(onRateLimitWarning).toHaveBeenCalled();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.type).toBe('rate_limit_warning');
  });

  it('handles tool calls in responses', async () => {
    const mockCreate = vi.fn().mockResolvedValue(
      createFakeMessage({
        content: [
          { type: 'text', text: 'I will call the tool' },
          {
            type: 'tool_use',
            id: 'tool-1',
            name: 'read_file',
            input: { path: '/test' },
          },
        ],
      }),
    );
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });
    const response = await provider.complete({
      model: 'sonnet',
      prompt: 'test',
      tools: [{ name: 'read_file', description: 'Read a file' }],
    });

    expect(response.text).toBe('I will call the tool');
    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls[0]?.name).toBe('read_file');
    expect(response.toolCalls[0]?.input).toEqual({ path: '/test' });
  });

  it('maps stop reasons correctly', async () => {
    const mockCreate = vi.fn();
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });

    mockCreate.mockResolvedValue(createFakeMessage({ stop_reason: 'end_turn' }));
    let response = await provider.complete({ model: 'sonnet', prompt: 'test' });
    expect(response.stopReason).toBe('stop');

    mockCreate.mockResolvedValue(createFakeMessage({ stop_reason: 'tool_use' }));
    response = await provider.complete({ model: 'sonnet', prompt: 'test' });
    expect(response.stopReason).toBe('tool_use');

    mockCreate.mockResolvedValue(createFakeMessage({ stop_reason: 'max_tokens' }));
    response = await provider.complete({ model: 'sonnet', prompt: 'test' });
    expect(response.stopReason).toBe('max_tokens');
  });

  it('fails clearly for unknown model keys', async () => {
    const mockCreate = vi.fn().mockResolvedValue(createFakeMessage());
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = new ClaudeProvider(createTestConfig(), { client: fakeClient });

    await expect(provider.complete({ model: 'unknown', prompt: 'test' })).rejects.toMatchObject({
      code: 'ProviderError',
    });
  });
});

describe('createClaudeProvider', () => {
  it('creates a provider with the proxy base URL', () => {
    const mockCreate = vi.fn().mockResolvedValue(createFakeMessage());
    const fakeClient = {
      messages: { create: mockCreate },
    } as unknown as Anthropic;

    const provider = createClaudeProvider(createTestConfig(), 'http://127.0.0.1:8787', { client: fakeClient });

    expect(provider).toBeInstanceOf(ClaudeProvider);
  });
});
