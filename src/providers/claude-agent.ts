/**
 * Claude adapter via the Claude Agent SDK (Claude Code as a library).
 *
 * Authenticates with the local Claude Code login, so Claude roles run on the
 * owner's Max subscription with no `ANTHROPIC_API_KEY`. Every session goes
 * through the Headroom proxy by pointing `ANTHROPIC_BASE_URL` at it
 * (principle 6). Effort is always explicit and clamped to medium
 * (principle 3); Haiku takes no effort. Model IDs come from config only.
 *
 * {@link ClaudeAgentProvider} is the single-shot adapter (reviewer, critic, QA
 * report, CEO chat): one prompt, no tools. The worker session lives in
 * `roles/agentWorker.ts` and shares the helpers exported here.
 */

import { query, type Options, type SDKMessage, type SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeAuth, CompressionConfig } from '../config/types.js';
import { createModelClient, DEFAULT_CALLER, mergeCustomHeaders } from './client-factory.js';
import type { ModelProvider, ModelRequest, ModelResponse, StopReason } from './types.js';
import { clampClaudeEffort, ProviderError, rejectsEffort } from './types.js';

/** The slice of the Agent SDK's `query()` the adapters use; injected for tests. */
export type AgentQuery = (params: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>;

/** The real SDK entry point. */
export const defaultAgentQuery: AgentQuery = (params) => query(params);

/** Config needed by the Agent SDK adapters. */
export interface ClaudeAgentConfig {
  models: Record<string, { id: string }>;
  /** Headroom proxy URL (`compression.proxy`). */
  proxyUrl: string;
  /** Defaults to `subscription`. */
  auth?: ClaudeAuth;
}

export interface ClaudeAgentProviderOptions {
  /** Agent SDK `query`, injected for testing. */
  query?: AgentQuery;
  /** Base environment for the session; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

/** Env vars that would switch Claude Code from the login to pay-per-token billing. */
const API_CREDENTIAL_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

/**
 * Effort option for a model: explicit and clamped to medium for every Claude
 * model except Haiku 4.5 and older, which get none (see {@link rejectsEffort}).
 * Omitted, Sonnet 5.5 would run at its default of high.
 */
export function agentEffortOption(
  modelId: string,
  requested: string | undefined,
): Pick<Options, 'effort'> {
  return rejectsEffort(modelId) ? {} : { effort: clampClaudeEffort(requested) };
}

/**
 * Environment for an Agent SDK session. The SDK replaces the subprocess
 * environment rather than merging, so the base env is spread in. Always points
 * `ANTHROPIC_BASE_URL` at Headroom. In subscription mode the API credentials
 * are removed so a stray key can never make a session bill per token.
 */
export function buildAgentEnv(
  proxyUrl: string,
  auth: ClaudeAuth = 'subscription',
  baseEnv: NodeJS.ProcessEnv = process.env,
  caller?: string,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...baseEnv };
  if (auth === 'subscription') {
    for (const name of API_CREDENTIAL_VARS) {
      delete env[name];
    }
  }
  const compression: CompressionConfig = {
    proxy: proxyUrl,
    route: 'all',
    output_shaper: false,
    on_proxy_down: 'restart_then_pause',
  };
  // Startup check: a base URL the environment already resolved must be the proxy.
  const client = createModelClient('claude', compression, {
    agent: caller?.trim() || DEFAULT_CALLER,
    ...(baseEnv.ANTHROPIC_BASE_URL && { resolvedBaseUrl: baseEnv.ANTHROPIC_BASE_URL }),
  });
  env.ANTHROPIC_BASE_URL = client.baseUrl;
  // Claude Code sends these as extra request headers, so the proxy can attribute the session.
  env.ANTHROPIC_CUSTOM_HEADERS = mergeCustomHeaders(baseEnv.ANTHROPIC_CUSTOM_HEADERS, client.headers(caller));
  return env;
}

/** Look up a config model key's ID; the only source of model IDs. */
export function resolveModelId(config: Pick<ClaudeAgentConfig, 'models'>, modelKey: string): string {
  const entry = config.models[modelKey];
  if (!entry) {
    throw new ProviderError('ProviderError', `Unknown Claude model "${modelKey}" in config`);
  }
  return entry.id;
}

const LOGIN_HINT = 'run `claude` and log in (or `claude auth login`) with the Max subscription';

/** Map an SDK error code or thrown error to a typed {@link ProviderError}. */
export function mapAgentError(error: unknown): ProviderError {
  if (error instanceof ProviderError) {
    return error;
  }
  const text = error instanceof Error ? error.message : String(error);
  if (text.includes('ECONNREFUSED')) {
    return new ProviderError('ProxyUnavailable', 'Could not connect to Headroom proxy', { cause: error });
  }
  switch (text) {
    case 'rate_limit':
      return new ProviderError('RateLimited', 'Claude rate limit reached', { retryAfterMs: 60000 });
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
      return new ProviderError('ProviderError', `Claude Code is not logged in: ${LOGIN_HINT}`);
    case 'account_on_hold':
    case 'billing_error':
      return new ProviderError('ProviderError', `Claude account problem (${text})`);
  }
  return new ProviderError('ProviderError', text, { cause: error });
}

/** Error code carried on an assistant message or API-retry system message, if any. */
export function agentMessageError(message: SDKMessage): string | undefined {
  if (message.type === 'assistant') {
    return message.error;
  }
  if (message.type === 'system' && message.subtype === 'api_retry') {
    return message.error;
  }
  return undefined;
}

/** Input and output tokens from a result message. */
export function resultUsage(result: SDKResultMessage): { input: number; output: number } {
  return { input: result.usage?.input_tokens ?? 0, output: result.usage?.output_tokens ?? 0 };
}

/** A session's prompt-cache reads and writes, and its cost at API prices (cache priced in), from the SDK result. */
export function resultCacheUsage(result: SDKResultMessage): { cacheRead: number; cacheWrite: number; costUsd: number } {
  const usage = (result.usage ?? {}) as { cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  const cost = (result as { total_cost_usd?: unknown }).total_cost_usd;
  return {
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    costUsd: typeof cost === 'number' && Number.isFinite(cost) ? cost : 0,
  };
}

/** Flatten a request into a system prompt and a single user prompt. */
function flattenRequest(request: ModelRequest): { system?: string; prompt: string } {
  if (!request.messages) {
    return { prompt: request.prompt ?? '' };
  }
  const system = request.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const turns = request.messages.filter((m) => m.role !== 'system');
  const prompt =
    turns.length === 1 && turns[0]?.role === 'user'
      ? turns[0].content
      : turns.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n\n');
  return { ...(system && { system }), prompt };
}

/**
 * Single-shot Claude provider on the Agent SDK: one prompt, no tools, text and
 * usage back. Runs on the Claude Code login unless `auth` is `api_key`.
 */
export class ClaudeAgentProvider implements ModelProvider {
  private readonly runQuery: AgentQuery;
  private readonly baseEnv: NodeJS.ProcessEnv;

  constructor(
    private readonly config: ClaudeAgentConfig,
    options: ClaudeAgentProviderOptions = {},
  ) {
    this.runQuery = options.query ?? defaultAgentQuery;
    this.baseEnv = options.env ?? process.env;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    request.signal?.throwIfAborted();
    if (request.tools && request.tools.length > 0) {
      throw new ProviderError(
        'ProviderError',
        'The Agent SDK provider is single-shot with no tools; run workers with runAgentWorker',
      );
    }

    const modelId = resolveModelId(this.config, request.model);
    const { system, prompt } = flattenRequest(request);

    const abortController = new AbortController();
    const onAbort = (): void => abortController.abort(request.signal?.reason);
    request.signal?.addEventListener('abort', onAbort, { once: true });

    const options: Options = {
      model: modelId,
      ...agentEffortOption(modelId, request.effort),
      tools: [],
      maxTurns: 1,
      settingSources: [],
      persistSession: false,
      ...(system && { systemPrompt: system }),
      env: buildAgentEnv(this.config.proxyUrl, this.config.auth, this.baseEnv, request.caller),
      abortController,
    };

    let sessionError: string | undefined;
    try {
      for await (const message of this.runQuery({ prompt, options })) {
        sessionError ??= agentMessageError(message);
        if (message.type !== 'result') {
          continue;
        }
        if (message.subtype !== 'success' || message.is_error) {
          const detail = message.subtype === 'success' ? message.result : message.errors.join('; ');
          throw mapAgentError(sessionError ?? detail);
        }
        const stopReason: StopReason = message.stop_reason === 'max_tokens' ? 'max_tokens' : 'stop';
        return { text: message.result, toolCalls: [], stopReason, usage: resultUsage(message) };
      }
      throw mapAgentError(sessionError ?? 'Agent SDK session ended without a result');
    } catch (error) {
      request.signal?.throwIfAborted();
      throw mapAgentError(error);
    } finally {
      request.signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** Build the Agent SDK provider from the config's Claude models and proxy URL. */
export function createClaudeAgentProvider(
  config: ClaudeAgentConfig,
  options?: ClaudeAgentProviderOptions,
): ClaudeAgentProvider {
  return new ClaudeAgentProvider(config, options);
}
