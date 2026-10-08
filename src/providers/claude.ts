/**
 * Claude adapter via the Anthropic Agent SDK.
 *
 * Routes all Claude requests through the Headroom proxy (principle 6).
 * Always sends effort explicitly, clamped to medium (principle 3).
 * Maps SDK errors to typed ProviderError codes, and captures rate-limit
 * warnings to expose usage percentages.
 */

import Anthropic, { APIConnectionError, APIError, RateLimitError } from '@anthropic-ai/sdk';
import type { Message, Tool } from '@anthropic-ai/sdk/resources/messages.mjs';
import { assertProxyBaseUrl, callerHeaders, DEFAULT_CALLER } from './client-factory.js';
import type { ModelProvider, ModelRequest, ModelResponse, StopReason, ToolCall } from './types.js';
import { clampClaudeEffort, ProviderError, rejectsEffort } from './types.js';

export interface ClaudeProviderOptions {
  /** Anthropic SDK client, injected for testing. */
  client?: Anthropic;
  /** Headroom proxy URL; when set, each call checks the client's base URL is this proxy. */
  proxyUrl?: string;
  /** Called when the SDK emits a rate-limit warning. */
  onRateLimitWarning?: (event: ClaudeRateLimitWarning) => void;
}

/** Rate-limit warning with optional usage percentages. */
export interface ClaudeRateLimitWarning {
  type: 'rate_limit_warning';
  retryAfterMs: number;
  /** Usage percentages from the warning event, if present. */
  usagePercentage?: {
    requestTokens?: number;
    tokens?: number;
  };
}

/** Config needed by the Claude provider to map model keys to IDs. */
export interface ClaudeProviderConfig {
  models: Record<string, { id: string }>;
}

/**
 * Claude provider for Genesis Engine.
 *
 * Talks to Claude through the Anthropic SDK, routing all requests through
 * the Headroom proxy. Handles effort clamping, error mapping, and token
 * counting per turn.
 */
export class ClaudeProvider implements ModelProvider {
  private readonly client: Anthropic;
  private readonly config: ClaudeProviderConfig;
  private readonly proxyUrl?: string;
  private readonly onRateLimitWarning?: (event: ClaudeRateLimitWarning) => void;

  constructor(client: Anthropic, config: ClaudeProviderConfig, options: ClaudeProviderOptions = {}) {
    this.client = client;
    this.config = config;
    this.proxyUrl = options.proxyUrl;
    this.onRateLimitWarning = options.onRateLimitWarning;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    request.signal?.throwIfAborted();
    if (this.proxyUrl) {
      assertProxyBaseUrl(request.caller?.trim() || DEFAULT_CALLER, this.client.baseURL, { proxy: this.proxyUrl });
    }

    const modelEntry = this.config.models[request.model];
    if (!modelEntry) {
      throw new ProviderError(
        'ProviderError',
        `Unknown Claude model "${request.model}" in config`,
      );
    }

    const messages = request.messages ?? [{ role: 'user' as const, content: request.prompt ?? '' }];

    const tools: Tool[] | undefined = request.tools?.map((tool) => {
      const inputSchema = (tool.inputSchema || { type: 'object', properties: {} }) as Tool.InputSchema;
      return {
        name: tool.name,
        description: tool.description || '',
        input_schema: inputSchema,
      };
    });

    const model = modelEntry.id;
    // Haiku 4.5 and older reject the effort parameter. Every other Claude model gets an
    // explicit effort, clamped to medium: omitted, Sonnet 5.5 would run at its
    // API default of high. Thinking is left adaptive (the default); fixed
    // budget_tokens is rejected by Opus 5.5 and Sonnet 5.5.
    const noEffort = rejectsEffort(model);

    try {
      const response = await this.client.messages.create({
        model,
        max_tokens: 16000,
        messages: messages as Parameters<typeof this.client.messages.create>[0]['messages'],
        ...(tools && { tools }),
        ...(!noEffort && { output_config: { effort: clampClaudeEffort(request.effort) } }),
      }, { headers: callerHeaders(request.caller) });

      return this.mapResponse(response);
    } catch (error) {
      throw this.mapError(error);
    }
  }

  private mapResponse(message: Message): ModelResponse {
    const toolCalls: ToolCall[] = [];
    let text = '';

    for (const block of message.content) {
      if (block.type === 'text') {
        text += block.text;
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: block.name,
          input: block.input,
        });
      }
    }

    const stopReason = this.mapStopReason(message.stop_reason);
    const usage = {
      input: message.usage.input_tokens,
      output: message.usage.output_tokens,
    };

    return {
      text,
      toolCalls,
      stopReason,
      usage,
    };
  }

  private mapStopReason(stopReason: string | null): StopReason {
    switch (stopReason) {
      case 'end_turn':
        return 'stop';
      case 'tool_use':
        return 'tool_use';
      case 'max_tokens':
        return 'max_tokens';
      default:
        return 'stop';
    }
  }

  private mapError(error: unknown): ProviderError {
    if (error instanceof RateLimitError) {
      const retryAfterMs = this.extractRetryAfter(error);
      this.onRateLimitWarning?.({
        type: 'rate_limit_warning',
        retryAfterMs,
      });
      return new ProviderError('RateLimited', error.message, { retryAfterMs });
    }

    if (error instanceof APIConnectionError) {
      if (error.message.includes('ECONNREFUSED')) {
        return new ProviderError('ProxyUnavailable', 'Could not connect to Headroom proxy', { cause: error });
      }
      return new ProviderError('ProviderError', error.message, { cause: error });
    }

    if (error instanceof APIError) {
      return new ProviderError('ProviderError', error.message, { cause: error });
    }

    if (error instanceof ProviderError) {
      return error;
    }

    return new ProviderError('ProviderError', String(error), { cause: error });
  }

  private extractRetryAfter(error: RateLimitError): number {
    const retryAfter = error.headers?.get('retry-after');
    if (retryAfter) {
      const seconds = parseInt(retryAfter, 10);
      if (!isNaN(seconds)) {
        return seconds * 1000;
      }
    }
    return 60000;
  }
}

/**
 * Build a Claude provider with the base URL and config.
 *
 * @param config the config with all model definitions
 * @param proxyUrl the Headroom proxy base URL
 * @param options optional SDK client injection and event callbacks
 */
export function createClaudeProvider(
  config: ClaudeProviderConfig,
  proxyUrl: string,
  options?: ClaudeProviderOptions,
): ClaudeProvider {
  const client = options?.client ?? new Anthropic({ baseURL: proxyUrl });
  return new ClaudeProvider(client, config, { ...options, proxyUrl });
}
