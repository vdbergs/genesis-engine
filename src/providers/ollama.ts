/**
 * Ollama adapter for local models (Gemma, Qwen).
 *
 * Ollama runs on a configured context size and silently cuts old tokens when
 * full, so the harness tracks context usage from every response and compacts
 * at 70% via {@link ContextManager}. Every request routes through the
 * Headroom proxy (plan principle 6); the base URL comes from config, never
 * hard-coded.
 */

import type { CompressionConfig, ModelDefinition } from '../config/types.js';
import { parseHeadroomHeaders, type HeadroomStats } from '../savings/index.js';
import { assertProxyBaseUrl, createModelClient, DEFAULT_CALLER, type ModelClientSettings } from './client-factory.js';
import {
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ProviderMessage,
  ProviderError,
} from './types.js';

/**
 * Minimal shape of an Ollama chat response with token counts.
 *
 * The chat endpoint returns cumulative token usage: `prompt_eval_count` is
 * the number of tokens in the current prompt (not cached), and `eval_count`
 * is the tokens generated in the response.
 */
export interface OllamaResponse {
  message?: { content?: string };
  created_at?: string;
  done?: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
}

/**
 * Ollama chat request shape.
 */
interface OllamaChatRequest {
  model: string;
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  stream?: boolean;
  options?: {
    num_ctx: number;
  };
}

/**
 * Ollama adapter. Routes every request through the Headroom proxy and extracts
 * token counts from each response so {@link ContextManager} knows when to compact.
 */
export class OllamaProvider implements ModelProvider {
  private readonly client: ModelClientSettings;
  private readonly compression: CompressionConfig;
  private readonly baseUrl: string;

  constructor(
    compression: CompressionConfig,
    private readonly modelDef: ModelDefinition,
  ) {
    this.compression = compression;
    this.client = createModelClient('ollama', compression);
    this.baseUrl = this.client.baseUrl;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    assertProxyBaseUrl(request.caller?.trim() || DEFAULT_CALLER, this.baseUrl, this.compression);
    const modelId = this.modelDef.id;
    const messages = request.messages || [];
    if (messages.length === 0 && request.prompt) {
      messages.push({ role: 'user', content: request.prompt });
    }

    const numCtx = this.modelDef.num_ctx;
    if (numCtx === undefined) {
      throw new ProviderError(
        'ProviderError',
        'Ollama provider requires num_ctx in model config',
      );
    }

    const ollamaRequest: OllamaChatRequest = {
      model: modelId,
      messages: messages.map((m: ProviderMessage) => ({
        role: m.role as 'user' | 'assistant' | 'system',
        content: m.content,
      })),
      stream: false,
      options: {
        num_ctx: numCtx,
      },
    };

    let response: OllamaResponse | undefined;
    let headroom: HeadroomStats = {};
    try {
      const raw = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.client.headers(request.caller) },
        body: JSON.stringify(ollamaRequest),
        signal: request.signal,
      });

      if (!raw.ok) {
        const status = raw.status;
        const text = await raw.text().catch(() => '(no body)');
        if (status === 429) {
          throw new ProviderError('RateLimited', `Ollama returned 429: ${text}`);
        }
        throw new ProviderError(
          'ProviderError',
          `Ollama returned ${status}: ${text}`,
        );
      }

      headroom = parseHeadroomHeaders(raw.headers);
      response = (await raw.json()) as OllamaResponse;
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ProviderError('ProviderError', 'Request aborted', { cause: error });
      }
      throw new ProviderError('ProviderError', `Failed to call Ollama: ${error}`, {
        cause: error,
      });
    }

    if (!response) {
      throw new ProviderError('ProviderError', 'Ollama returned no response');
    }

    const text = response.message?.content ?? '';
    const promptTokens = response.prompt_eval_count ?? 0;
    const completionTokens = response.eval_count ?? 0;

    return {
      text,
      toolCalls: [],
      usage: {
        input: promptTokens,
        output: completionTokens,
      },
      stopReason: 'stop',
      headroom,
    };
  }
}

/**
 * Track context fullness for a single Ollama session.
 *
 * Accumulates prompt and completion tokens, then compares against the model's
 * configured `num_ctx` to yield a fullness fraction.
 */
export class ContextTracker {
  private accumulatedInput = 0;
  private accumulatedOutput = 0;

  constructor(private readonly numCtx: number) {
    if (numCtx <= 0) {
      throw new Error(`num_ctx must be positive, got ${numCtx}`);
    }
  }

  /** Record tokens from one response. */
  recordUsage(input: number, output: number): void {
    this.accumulatedInput += input;
    this.accumulatedOutput += output;
  }

  /** Current fraction of context used (0.0 to 1.0+). */
  get fullness(): number {
    return (this.accumulatedInput + this.accumulatedOutput) / this.numCtx;
  }

  /** Total tokens accumulated (input + output). */
  get totalTokens(): number {
    return this.accumulatedInput + this.accumulatedOutput;
  }

  /** Reset for a new session. */
  reset(): void {
    this.accumulatedInput = 0;
    this.accumulatedOutput = 0;
  }
}
