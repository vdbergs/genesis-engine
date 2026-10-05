/**
 * Tests for the Ollama adapter and context tracking.
 *
 * No real Ollama calls: fetch is mocked via a fake, and all responses are
 * scripted. No network access, no real token usage.
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import type { CompressionConfig, ModelDefinition } from '../config/types.js';
import { ContextManager } from './context.js';
import { ContextTracker, OllamaProvider, type OllamaResponse } from './ollama.js';
import { ProviderError } from './types.js';

function makeCompressionConfig(): CompressionConfig {
  return {
    proxy: 'http://127.0.0.1:8787',
    route: 'all',
    output_shaper: false,
    on_proxy_down: 'restart_then_pause',
  };
}

function makeModelDef(id: string, num_ctx: number): ModelDefinition {
  return { provider: 'ollama', id, num_ctx };
}

describe('OllamaProvider', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    (globalThis as unknown as { fetch: typeof mockFetch }).fetch = mockFetch;
  });

  it('sends requests to the proxy base URL', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('qwen3.5:9b', 131072);
    const provider = new OllamaProvider(compression, modelDef);

    const response: OllamaResponse = {
      message: { content: 'hello' },
      prompt_eval_count: 10,
      eval_count: 5,
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'qwen',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:8787/api/chat',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-genesis-caller': 'unknown' },
      }),
    );
  });

  it('sends the model ID from config', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('gemma4:12b', 65536);
    const provider = new OllamaProvider(compression, modelDef);

    const response: OllamaResponse = { message: { content: 'ok' } };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'gemma',
      messages: [{ role: 'user', content: 'test' }],
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.model).toBe('gemma4:12b');
  });

  it('sends num_ctx from config in options', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('qwen3.5:9b', 131072);
    const provider = new OllamaProvider(compression, modelDef);

    const response: OllamaResponse = { message: { content: 'ok' } };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'qwen',
      messages: [{ role: 'user', content: 'test' }],
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.options.num_ctx).toBe(131072);
  });

  it('extracts prompt and completion token counts from the response', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('qwen3.5:9b', 131072);
    const provider = new OllamaProvider(compression, modelDef);

    const response: OllamaResponse = {
      message: { content: 'response text' },
      prompt_eval_count: 42,
      eval_count: 18,
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const result = await provider.complete({
      model: 'qwen',
      messages: [{ role: 'user', content: 'what is x?' }],
    });

    expect(result.usage.input).toBe(42);
    expect(result.usage.output).toBe(18);
  });

  it('defaults token counts to 0 when omitted from response', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('qwen3.5:9b', 131072);
    const provider = new OllamaProvider(compression, modelDef);

    const response: OllamaResponse = {
      message: { content: 'ok' },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const result = await provider.complete({
      model: 'qwen',
      prompt: 'hello',
    });

    expect(result.usage.input).toBe(0);
    expect(result.usage.output).toBe(0);
  });

  it('converts a prompt to a user message', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('gemma4:12b', 65536);
    const provider = new OllamaProvider(compression, modelDef);

    const response: OllamaResponse = { message: { content: 'sure' } };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'gemma',
      prompt: 'do something',
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.messages).toContainEqual({
      role: 'user',
      content: 'do something',
    });
  });

  it('respects AbortSignal', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('qwen3.5:9b', 131072);
    const provider = new OllamaProvider(compression, modelDef);

    const controller = new AbortController();
    controller.abort();

    await expect(
      provider.complete({
        model: 'qwen',
        prompt: 'hello',
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });

  it('throws RateLimited on 429', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('qwen3.5:9b', 131072);
    const provider = new OllamaProvider(compression, modelDef);

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      text: vi.fn().mockResolvedValueOnce('rate limited'),
    });

    const error = await provider
      .complete({
        model: 'qwen',
        prompt: 'hi',
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('RateLimited');
  });

  it('throws ProviderError on other HTTP errors', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('qwen3.5:9b', 131072);
    const provider = new OllamaProvider(compression, modelDef);

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: vi.fn().mockResolvedValueOnce('internal error'),
    });

    const error = await provider
      .complete({
        model: 'qwen',
        prompt: 'hi',
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('ProviderError');
  });

  it('throws ProviderError when fetch fails', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('qwen3.5:9b', 131072);
    const provider = new OllamaProvider(compression, modelDef);

    mockFetch.mockRejectedValueOnce(new Error('connection failed'));

    const error = await provider
      .complete({
        model: 'qwen',
        prompt: 'hi',
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('ProviderError');
  });

  it('throws ProviderError when num_ctx is missing from model config', async () => {
    const compression = makeCompressionConfig();
    const modelDef: ModelDefinition = {
      provider: 'ollama',
      id: 'some-model:7b',
      // num_ctx intentionally omitted
    };
    const provider = new OllamaProvider(compression, modelDef);

    const response: OllamaResponse = { message: { content: 'ok' } };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const error = await provider
      .complete({
        model: 'some-model',
        prompt: 'hello',
      })
      .catch((e) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('ProviderError');
    expect((error as ProviderError).message).toContain('num_ctx');
  });
});

describe('ContextTracker', () => {
  it('requires a positive num_ctx', () => {
    expect(() => new ContextTracker(0)).toThrow();
    expect(() => new ContextTracker(-100)).toThrow();
    expect(() => new ContextTracker(1000)).not.toThrow();
  });

  it('accumulates input and output tokens', () => {
    const tracker = new ContextTracker(10000);
    tracker.recordUsage(100, 50);
    tracker.recordUsage(200, 75);

    expect(tracker.totalTokens).toBe(425);
  });

  it('calculates fullness as total / num_ctx', () => {
    const tracker = new ContextTracker(1000);
    tracker.recordUsage(300, 200);

    expect(tracker.fullness).toBeCloseTo(0.5);
  });

  it('can report fullness > 1.0 when context overflows', () => {
    const tracker = new ContextTracker(100);
    tracker.recordUsage(80, 40);

    expect(tracker.fullness).toBeCloseTo(1.2);
  });

  it('resets accumulated tokens', () => {
    const tracker = new ContextTracker(1000);
    tracker.recordUsage(100, 50);
    expect(tracker.totalTokens).toBe(150);

    tracker.reset();
    expect(tracker.totalTokens).toBe(0);
    expect(tracker.fullness).toBe(0);
  });
});

describe('ContextManager', () => {
  it('requires compact_at in (0, 1]', () => {
    expect(() => new ContextManager('qwen', 0)).toThrow();
    expect(() => new ContextManager('qwen', 1.5)).toThrow();
    expect(() => new ContextManager('qwen', 0.5)).not.toThrow();
    expect(() => new ContextManager('qwen', 1)).not.toThrow();
  });

  it('does not emit compacting when below threshold', () => {
    const manager = new ContextManager('qwen', 0.7);
    const listener = vi.fn();
    manager.on(listener);

    const didCompact = manager.checkCompaction(0.69, 9000);

    expect(didCompact).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('emits compacting when at threshold', () => {
    const manager = new ContextManager('qwen', 0.7);
    const listener = vi.fn();
    manager.on(listener);

    const didCompact = manager.checkCompaction(0.7, 9100);

    expect(didCompact).toBe(true);
    expect(listener).toHaveBeenCalledWith({
      type: 'compacting',
      modelKey: 'qwen',
      fullness: 0.7,
      totalTokens: 9100,
    });
  });

  it('emits compacting when above threshold', () => {
    const manager = new ContextManager('qwen', 0.7);
    const listener = vi.fn();
    manager.on(listener);

    const didCompact = manager.checkCompaction(0.75, 9750);

    expect(didCompact).toBe(true);
    expect(listener).toHaveBeenCalledWith({
      type: 'compacting',
      modelKey: 'qwen',
      fullness: 0.75,
      totalTokens: 9750,
    });
  });

  it('supports multiple listeners', () => {
    const manager = new ContextManager('gemma', 0.7);
    const listener1 = vi.fn();
    const listener2 = vi.fn();
    manager.on(listener1);
    manager.on(listener2);

    manager.checkCompaction(0.75, 1000);

    expect(listener1).toHaveBeenCalled();
    expect(listener2).toHaveBeenCalled();
  });

  it('allows unregistering listeners', () => {
    const manager = new ContextManager('qwen', 0.7);
    const listener = vi.fn();
    manager.on(listener);
    manager.off(listener);

    manager.checkCompaction(0.75, 1000);

    expect(listener).not.toHaveBeenCalled();
  });

  it('silently ignores listener errors', () => {
    const manager = new ContextManager('qwen', 0.7);
    const badListener = vi.fn(() => {
      throw new Error('listener crashed');
    });
    const goodListener = vi.fn();
    manager.on(badListener);
    manager.on(goodListener);

    expect(() => {
      manager.checkCompaction(0.75, 1000);
    }).not.toThrow();

    expect(badListener).toHaveBeenCalled();
    expect(goodListener).toHaveBeenCalled();
  });

  it('emits cleared event', () => {
    const manager = new ContextManager('qwen', 0.7);
    const listener = vi.fn();
    manager.on(listener);

    manager.clearForNewIssue();

    expect(listener).toHaveBeenCalledWith({
      type: 'cleared',
      modelKey: 'qwen',
      reason: 'issue_done',
    });
  });

  it('provides context event data for handoff note generation', () => {
    const manager = new ContextManager('gemma', 0.7);
    const events: Array<{ type: string; context: string }> = [];

    manager.on((event) => {
      if (event.type === 'compacting') {
        events.push({
          type: 'compacting',
          context: `fullness=${event.fullness}, tokens=${event.totalTokens}`,
        });
      }
    });

    manager.checkCompaction(0.72, 9360);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('compacting');
    expect(events[0].context).toBe('fullness=0.72, tokens=9360');
  });
});
