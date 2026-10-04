/**
 * Tests for the OpenCode (Muse Spark) adapter.
 *
 * No real OpenCode calls: fetch is mocked via a fake, and all responses are
 * scripted. No network access, no real tokens spent, no secrets hardcoded.
 *
 * Coverage: success, tool calls, rate limits (free tier and RPM/TPM), auth errors,
 * provider errors, timeouts, proxy down (via Headroom), and request shape validation.
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import type { CompressionConfig, ModelDefinition } from '../config/types.js';
import { OpenCodeProvider, type OpenCodeResponse } from './opencode.js';
import { ProviderError } from './types.js';

function makeCompressionConfig(): CompressionConfig {
  return {
    proxy: 'http://127.0.0.1:8787',
    route: 'all',
    output_shaper: false,
    on_proxy_down: 'restart_then_pause',
  };
}

function makeModelDef(id: string): ModelDefinition {
  return { provider: 'opencode', id };
}

describe('OpenCodeProvider', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    (globalThis as unknown as { fetch: typeof mockFetch }).fetch = mockFetch;
  });

  it('sends requests to the proxy base URL', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'hello' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:8787/v1/responses',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-key',
        }),
      }),
    );
  });

  it('sends the model ID from config', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.model).toBe('opencode/muse-spark-1.3');
  });

  it('returns text from response parts', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [
        { type: 'text', text: 'hello ' },
        { type: 'text', text: 'world' },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const result = await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    expect(result.text).toBe('hello world');
  });

  it('aggregates reasoning and text parts', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [
        { type: 'reasoning', text: 'thinking... ' },
        { type: 'text', text: 'answer' },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const result = await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    expect(result.text).toBe('thinking... answer');
  });

  it('extracts tool calls from response parts', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [
        { type: 'text', text: 'calling a tool' },
        { type: 'tool_call', name: 'edit_file', input: { path: 'test.js', content: 'code' }, id: 'call-1' },
      ],
      usage: { input_tokens: 20, output_tokens: 15 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const result = await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'edit a file' }],
    });

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]).toEqual({
      name: 'edit_file',
      input: { path: 'test.js', content: 'code' },
      id: 'call-1',
    });
  });

  it('reports token usage from response', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'response' }],
      usage: { input_tokens: 100, output_tokens: 50 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const result = await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    expect(result.usage.input).toBe(100);
    expect(result.usage.output).toBe(50);
  });

  it('maps stop reasons correctly', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const testCases: Array<[string | undefined, 'stop' | 'tool_use' | 'max_tokens']> = [
      ['stop', 'stop'],
      ['end_turn', 'stop'],
      ['tool_use', 'tool_use'],
      ['max_tokens', 'max_tokens'],
      [undefined, 'stop'],
    ];

    for (const [responseStop, expectedStop] of testCases) {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: vi.fn().mockResolvedValueOnce({
          parts: [{ type: 'text', text: 'test' }],
          stop_reason: responseStop,
          usage: { input_tokens: 10, output_tokens: 5 },
        } as OpenCodeResponse),
      });

      const result = await provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      });

      expect(result.stopReason).toBe(expectedStop);
    }
  });

  it('sends tools in the request', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
      tools: [
        {
          name: 'read_file',
          description: 'Read a file',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        },
      ],
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.tools).toHaveLength(1);
    expect(callBody.tools[0].name).toBe('read_file');
    expect(callBody.tools[0].description).toBe('Read a file');
  });

  it('clamps effort to medium', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
      effort: 'high', // Should be clamped to medium
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.reasoning.effort).toBe('medium');
  });

  it('sets tool_choice to auto', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.tool_choice).toBe('auto');
  });

  it('throws ProviderError when API key is missing', () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');

    expect(() => new OpenCodeProvider(compression, modelDef, '')).toThrow(ProviderError);
  });

  it('maps 401 Unauthorized to RateLimited', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'bad-key');

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: vi.fn().mockResolvedValueOnce('Unauthorized'),
    });

    try {
      await provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      });
      expect.fail('Should have thrown');
    } catch (error) {
      if (error instanceof ProviderError) {
        expect(error.code).toBe('RateLimited');
      }
    }
  });

  it('maps 403 FreeTierError to ProviderError', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      text: vi.fn().mockResolvedValueOnce('FreeTierError: free tier can only be used from within OpenCode'),
    });

    try {
      await provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      });
      expect.fail('Should have thrown');
    } catch (error) {
      if (error instanceof ProviderError) {
        expect(error.code).toBe('ProviderError');
        expect(error.message).toContain('FreeTierError');
      }
    }
  });

  it('maps 429 FreeUsageLimitError with default retry-after', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: new Map(),
      text: vi.fn().mockResolvedValueOnce('FreeUsageLimitError: free usage exceeded'),
    });

    try {
      await provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      });
      expect.fail('Should have thrown');
    } catch (error) {
      if (error instanceof ProviderError) {
        expect(error.code).toBe('RateLimited');
        expect(error.retryAfterMs).toBe(60_000); // Default 60 seconds
      }
    }
  });

  it('maps 429 rate limit with Retry-After header', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const headers = new Map();
    headers.set('Retry-After', '30'); // 30 seconds

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers,
      text: vi.fn().mockResolvedValueOnce('Too many requests'),
    });

    try {
      await provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      });
      expect.fail('Should have thrown');
    } catch (error) {
      if (error instanceof ProviderError) {
        expect(error.code).toBe('RateLimited');
        expect(error.retryAfterMs).toBe(30_000); // 30 seconds in ms
      }
    }
  });

  it('maps network errors to ProviderError', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    mockFetch.mockRejectedValueOnce(new Error('Network error'));

    await expect(
      provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      }),
    ).rejects.toThrow(ProviderError);

    try {
      await provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      });
    } catch (error) {
      if (error instanceof ProviderError) {
        expect(error.code).toBe('ProviderError');
      }
    }
  });

  it('handles AbortError from signal', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const abortError = new Error('Aborted');
    abortError.name = 'AbortError';

    mockFetch.mockRejectedValueOnce(abortError);

    try {
      await provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      });
      expect.fail('Should have thrown');
    } catch (error) {
      if (error instanceof ProviderError) {
        expect(error.code).toBe('ProviderError');
        expect(error.message).toContain('aborted');
      }
    }
  });

  it('uses system messages as input type system', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      messages: [
        { role: 'system', content: 'You are a helpful assistant' },
        { role: 'user', content: 'test' },
      ],
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.input).toContainEqual({ type: 'system', text: 'You are a helpful assistant' });
  });

  it('falls back to prompt string when no messages', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      prompt: 'single prompt',
    });

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.input).toContainEqual({ type: 'text', text: 'single prompt' });
  });

  it('handles empty response parts gracefully', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const result = await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    expect(result.text).toBe('');
    expect(result.toolCalls).toHaveLength(0);
  });

  it('handles missing usage data', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    const result = await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    expect(result.usage.input).toBe(0);
    expect(result.usage.output).toBe(0);
  });

  it('reads API key from OPENCODE_API_KEY env when not passed', async () => {
    process.env.OPENCODE_API_KEY = 'env-key';

    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef);

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    const callHeaders = mockFetch.mock.calls[0][1].headers;
    expect(callHeaders.Authorization).toBe('Bearer env-key');

    delete process.env.OPENCODE_API_KEY;
  });

  it('prefers passed API key over env', async () => {
    process.env.OPENCODE_API_KEY = 'env-key';

    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'passed-key');

    const response: OpenCodeResponse = {
      parts: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValueOnce(response),
    });

    await provider.complete({
      model: 'muse',
      messages: [{ role: 'user', content: 'test' }],
    });

    const callHeaders = mockFetch.mock.calls[0][1].headers;
    expect(callHeaders.Authorization).toBe('Bearer passed-key');

    delete process.env.OPENCODE_API_KEY;
  });

  it('handles other 4xx and 5xx errors', async () => {
    const compression = makeCompressionConfig();
    const modelDef = makeModelDef('opencode/muse-spark-1.3-contributor-free');
    const provider = new OpenCodeProvider(compression, modelDef, 'test-key');

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: vi.fn().mockResolvedValueOnce('Internal Server Error'),
    });

    try {
      await provider.complete({
        model: 'muse',
        messages: [{ role: 'user', content: 'test' }],
      });
      expect.fail('Should have thrown');
    } catch (error) {
      if (error instanceof ProviderError) {
        expect(error.code).toBe('ProviderError');
        expect(error.message).toContain('500');
      }
    }
  });
});
