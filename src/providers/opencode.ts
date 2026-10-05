/**
 * Muse Spark adapter (via OpenCode Zen Responses API).
 *
 * Routes every request through the Headroom proxy (plan principle 6). The
 * base URL and API key come from config, never hard-coded. Muse Spark models
 * use the Responses API shape (not Chat Completions, which returns HTTP 500).
 *
 * Error handling maps provider errors, rate limits and timeouts to the
 * provider interface's error types so the escalation ladder can react:
 * - 401: bad/missing API key → RateLimited
 * - 403 FreeTierError: free tier misuse → ProviderError
 * - 429 FreeUsageLimitError: dynamic free quota exhausted → RateLimited with retryAfterMs
 * - 429 rate limit: RPM/TPM exceeded → RateLimited with retryAfterMs from header
 * - Network/timeout: → ProviderError
 */

import type { CompressionConfig, ModelDefinition } from '../config/types.js';
import { parseHeadroomHeaders, type HeadroomStats } from '../savings/index.js';
import { clampClaudeEffort } from './types.js';
import { assertProxyBaseUrl, createModelClient, DEFAULT_CALLER, type ModelClientSettings } from './client-factory.js';
import {
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ProviderMessage,
  type ToolDefinition,
  ProviderError,
} from './types.js';

/**
 * Responses API part: a single message chunk or tool call.
 * The model returns interleaved reasoning and tool calls; we flatten them
 * into a single response (text is aggregated reasoning, toolCalls is extracted).
 */
interface ResponsesPart {
  type: 'text' | 'tool_call' | 'reasoning';
  text?: string;
  name?: string;
  input?: unknown;
  id?: string;
}

/**
 * Responses API response shape (OpenCode Zen).
 * https://docs.openai.com/v1/responses, adapted for Muse via Zen.
 */
export interface OpenCodeResponse {
  parts?: ResponsesPart[];
  stop_reason?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

/**
 * OpenCode Responses API request shape.
 * https://opencode.ai/docs/zen/, /v1/responses endpoint.
 */
interface OpenCodeRequest {
  model: string;
  input: Array<{
    type: 'text' | 'tool_use' | 'tool_result' | 'system';
    text?: string;
    tool_name?: string;
    tool_id?: string;
    content?: string;
  }>;
  reasoning?: {
    effort?: string;
  };
  tools?: Array<{
    name: string;
    description?: string;
    input_schema?: unknown;
  }>;
  tool_choice?: 'auto';
}

/**
 * Muse Spark adapter routing through OpenCode Zen.
 * Sends every request through the Headroom proxy with the base URL from config.
 */
export class OpenCodeProvider implements ModelProvider {
  private readonly client: ModelClientSettings;
  private readonly compression: CompressionConfig;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(
    compression: CompressionConfig,
    private readonly modelDef: ModelDefinition,
    apiKey?: string,
  ) {
    this.compression = compression;
    this.client = createModelClient('opencode', compression);
    this.baseUrl = this.client.baseUrl;
    // Read from env or passed-in value; never hard-coded
    this.apiKey = apiKey ?? (process.env.OPENCODE_API_KEY || '');
    if (!this.apiKey) {
      throw new ProviderError(
        'ProviderError',
        'OpenCode API key not found. Set OPENCODE_API_KEY env or pass it to the provider.',
      );
    }
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    assertProxyBaseUrl(request.caller?.trim() || DEFAULT_CALLER, this.baseUrl, this.compression);
    const modelId = this.modelDef.id;

    // Convert provider messages to Responses input parts
    const input: OpenCodeRequest['input'] = [];
    const messages = request.messages || [];

    // System message if present (first system message is used)
    const systemMsg = messages.find((m: ProviderMessage) => m.role === 'system');
    if (systemMsg) {
      input.push({ type: 'system', text: systemMsg.content });
    }

    // Other messages (user/assistant)
    for (const msg of messages) {
      if (msg.role === 'system') {
        continue; // Already handled above
      }
      input.push({
        type: msg.role === 'user' ? 'text' : 'tool_use',
        text: msg.content,
      });
    }

    // Fallback: if only a prompt string is provided
    if (input.length === 0 && request.prompt) {
      input.push({ type: 'text', text: request.prompt });
    }

    // Map effort values: cap at medium per plan principle 3
    const effort = clampClaudeEffort(request.effort);
    const reasoning = { effort };

    // Convert tool definitions
    const tools = request.tools?.map((tool: ToolDefinition) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));

    const openCodeRequest: OpenCodeRequest = {
      model: modelId,
      input,
      reasoning,
      tools,
      tool_choice: 'auto', // Only option supported by Muse
    };

    let response: OpenCodeResponse | undefined;
    let headroom: HeadroomStats = {};
    try {
      const raw = await fetch(`${this.baseUrl}/v1/responses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          ...this.client.headers(request.caller),
        },
        body: JSON.stringify(openCodeRequest),
        signal: request.signal,
      });

      if (!raw.ok) {
        const status = raw.status;
        const text = await raw.text().catch(() => '(no body)');

        if (status === 401) {
          throw new ProviderError('RateLimited', `OpenCode returned 401 (bad/missing API key): ${text}`);
        }

        if (status === 403) {
          const isFreeError = text.includes('FreeTierError');
          if (isFreeError) {
            throw new ProviderError(
              'ProviderError',
              `OpenCode returned 403 FreeTierError (free tier used incorrectly; tool list may have been stripped): ${text}`,
            );
          }
          throw new ProviderError('ProviderError', `OpenCode returned 403: ${text}`);
        }

        if (status === 429) {
          const isFreeUsageError = text.includes('FreeUsageLimitError');
          let retryAfter: number | undefined;

          if (isFreeUsageError) {
            // Free tier: dynamic quota, suggest exponential backoff
            retryAfter = 60_000; // 60 seconds as a default backoff
          } else {
            // Rate limit: check for Retry-After header
            const retryAfterHeader = raw.headers.get('Retry-After');
            if (retryAfterHeader) {
              retryAfter = parseInt(retryAfterHeader, 10) * 1000; // Convert seconds to ms
            }
          }

          throw new ProviderError('RateLimited', `OpenCode returned 429: ${text}`, { retryAfterMs: retryAfter });
        }

        throw new ProviderError('ProviderError', `OpenCode returned ${status}: ${text}`);
      }

      headroom = parseHeadroomHeaders(raw.headers);
      response = (await raw.json()) as OpenCodeResponse;
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ProviderError('ProviderError', 'Request aborted', { cause: error });
      }
      throw new ProviderError('ProviderError', `Failed to call OpenCode: ${error}`, {
        cause: error,
      });
    }

    if (!response) {
      throw new ProviderError('ProviderError', 'OpenCode returned no response');
    }

    // Extract text and tool calls from parts
    let text = '';
    const toolCalls = [];

    if (response.parts) {
      for (const part of response.parts) {
        if (part.type === 'text' || part.type === 'reasoning') {
          if (part.text) {
            text += part.text;
          }
        } else if (part.type === 'tool_call') {
          toolCalls.push({
            name: part.name || '',
            input: part.input,
            id: part.id,
          });
        }
      }
    }

    const promptTokens = response.usage?.input_tokens ?? 0;
    const completionTokens = response.usage?.output_tokens ?? 0;

    // Map stop_reason: OpenCode uses Responses stop reason values
    const stopReasonMap: Record<string, 'stop' | 'tool_use' | 'max_tokens'> = {
      stop: 'stop',
      end_turn: 'stop',
      tool_use: 'tool_use',
      max_tokens: 'max_tokens',
    };

    const stopReason = stopReasonMap[response.stop_reason ?? 'stop'] ?? 'stop';

    return {
      text,
      toolCalls,
      usage: {
        input: promptTokens,
        output: completionTokens,
      },
      stopReason,
      headroom,
    };
  }
}
