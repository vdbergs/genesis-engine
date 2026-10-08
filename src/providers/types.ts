/**
 * Model provider interface for Genesis Engine.
 *
 * Every role (worker, reviewer, critic, chores) talks to a model through this
 * interface, so adapters can be swapped by config and the whole orchestrator
 * can be tested without spending tokens. Every call routes through the
 * Headroom proxy (plan principle 6); adapters point at the proxy, never at a
 * model provider directly.
 */

import type { HeadroomStats } from '../savings/index.js';

/** One chat message in a provider request. */
export interface ProviderMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** A tool a model may call during a request. */
export interface ToolDefinition {
  name: string;
  description?: string;
  /** JSON Schema for the tool input. */
  inputSchema?: unknown;
}

/** A tool call the model made. */
export interface ToolCall {
  name: string;
  input: unknown;
  id?: string;
}

/** Token usage reported for one turn. */
export interface TokenUsage {
  input: number;
  output: number;
}

/** Why the model stopped. */
export type StopReason = 'stop' | 'tool_use' | 'max_tokens' | 'aborted';

/** Request sent to a model provider. */
export interface ModelRequest {
  /** Config model key (e.g. `sonnet`, `muse`, `qwen`). */
  model: string;
  /** Chat history; at least one of `messages` or `prompt` must be set. */
  messages?: ProviderMessage[];
  /** Plain-text prompt shorthand for single-shot calls. */
  prompt?: string;
  /**
   * Requested effort. Optional for non-Claude providers. Claude requests are
   * always normalized to an explicit `low`/`medium` value (see
   * `clampClaudeEffort`) before they reach the provider.
   */
  effort?: string;
  tools?: ToolDefinition[];
  signal?: AbortSignal;
  /** Who is calling (ceo, engineer, reviewer...); sent as x-genesis-caller so the proxy can attribute traffic. */
  caller?: string;
  /** Issue number the call works on, when there is one; stored in the Headroom savings ledger. */
  ticket?: number;
}

/** Response returned by a model provider. */
export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  stopReason: StopReason;
  /** Headroom's per-request compression stats, when the adapter could read them from the response. */
  headroom?: HeadroomStats;
}

/** Typed error codes for provider failures. */
export type ProviderErrorCode =
  | 'RateLimited'
  | 'ProxyUnavailable'
  | 'ContextOverflow'
  | 'ProviderError';

/**
 * Typed provider failure. `retryAfterMs` is set when the backend tells us
 * how long to wait (e.g. rate-limit `retry-after`).
 */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly retryAfterMs?: number;

  constructor(
    code: ProviderErrorCode,
    message: string,
    options?: { retryAfterMs?: number; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ProviderError';
    this.code = code;
    if (options?.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
  }
}

/**
 * Single interface every model adapter implements. `complete` resolves one
 * request to one response, or rejects with a {@link ProviderError}.
 */
export interface ModelProvider {
  complete(request: ModelRequest): Promise<ModelResponse>;
}

/** Effort values a Claude request may carry after clamping. */
export type ClaudeEffort = 'low' | 'medium';

/**
 * Claude models that reject the effort parameter: Haiku 4.5 and older. Haiku 5.5 takes it
 * (checked through Headroom on 2026-10-08), so it gets an explicit effort like the rest.
 */
export function rejectsEffort(modelId: string): boolean {
  return /haiku-4|haiku-3|3-5-haiku|3-haiku/i.test(modelId);
}

/**
 * Clamp a requested effort to the Claude cap (plan principle 3: never above
 * medium). Missing effort defaults to `medium` so Claude requests always
 * carry an explicit effort; anything above `medium` (e.g. `high`) is clamped
 * down, and unknown values fall back to `medium`.
 *
 * Local helper: unify with the config loader's `clampEffort` once issue #1
 * lands.
 */
export function clampClaudeEffort(effort: string | undefined): ClaudeEffort {
  // The API has no 'minimal'; the nearest level that doesn't exceed it is 'low'.
  if (effort === 'low' || effort === 'minimal') {
    return 'low';
  }
  return 'medium';
}
