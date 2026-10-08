/**
 * The one place model clients get their base URL and attribution headers
 * (plan principle 6: every cloud model call goes through Headroom).
 *
 * Cloud providers build their connection details here, from `compression.proxy`;
 * local models are called directly at `local.ollama`. Direct provider hostnames must not appear anywhere else
 * in `src`; `tests/no-direct-provider-hosts.test.ts` enforces that.
 */

import type { CompressionConfig, LocalConfig, ModelProvider } from '../config/types.js';
import { normalizeProxyUrl, proxyBaseUrl } from './headroom.js';

/** Request header that names the caller so the proxy can attribute traffic. */
export const CALLER_HEADER = 'x-genesis-caller';

/** Caller recorded when a call site names none, so the header is never empty. */
export const DEFAULT_CALLER = 'unknown';

/** Connection details a model client needs. */
export interface ModelClientSettings {
  /** The Headroom proxy base URL. */
  baseUrl: string;
  /** Headers every request must carry, including the caller. */
  headers(caller?: string): Record<string, string>;
}

export interface ModelClientOptions {
  /** Agent the client is for; named in the error when the check fails. */
  agent?: string;
  /** Base URL the agent resolved on its own; must equal the proxy or startup is refused. */
  resolvedBaseUrl?: string;
}

/** Headers naming the caller; an empty or missing caller becomes {@link DEFAULT_CALLER}. */
export function callerHeaders(caller?: string): Record<string, string> {
  const name = caller?.trim();
  if (!name) {
    console.warn(`Model call without a caller; ${CALLER_HEADER} falls back to "${DEFAULT_CALLER}"`);
  }
  return { [CALLER_HEADER]: name || DEFAULT_CALLER };
}

/**
 * Merge `headers` into an existing `ANTHROPIC_CUSTOM_HEADERS` value (one
 * `Name: value` per line), keeping what is already set. A header already
 * present under the same name is replaced.
 */
export function mergeCustomHeaders(existing: string | undefined, headers: Record<string, string>): string {
  const names = new Set(Object.keys(headers).map((name) => name.toLowerCase()));
  const kept = (existing ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !names.has(line.split(':')[0]?.trim().toLowerCase() ?? ''));
  return [...kept, ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)].join('\n');
}

/**
 * Startup check: logs an error and throws when `baseUrl` is not the Headroom proxy.
 *
 * @throws Error naming the agent.
 */
export function assertProxyBaseUrl(agent: string, baseUrl: string, compression: Pick<CompressionConfig, 'proxy'>): void {
  const proxy = normalizeProxyUrl(compression.proxy);
  let actual: string;
  try {
    actual = normalizeProxyUrl(baseUrl);
  } catch {
    actual = baseUrl;
  }
  if (actual !== proxy) {
    const message = `Agent "${agent}" refused to start: base URL ${baseUrl} is not the Headroom proxy ${proxy}`;
    console.error(message);
    throw new Error(message);
  }
}

/**
 * Build client settings for a cloud provider kind: the configured proxy URL.
 *
 * @throws Error when `resolvedBaseUrl` bypasses the proxy or the proxy URL is invalid.
 */
export function createModelClient(
  kind: ModelProvider,
  compression: CompressionConfig,
  options: ModelClientOptions = {},
): ModelClientSettings {
  const baseUrl = proxyBaseUrl(compression, kind);
  if (options.resolvedBaseUrl !== undefined) {
    assertProxyBaseUrl(options.agent ?? kind, options.resolvedBaseUrl, compression);
  }
  return { baseUrl, headers: callerHeaders };
}

/** Connection details for local models, which skip Headroom. */
export interface LocalModelClient {
  /** The Ollama base URL, without a trailing slash. */
  ollamaUrl: string;
}

/** Build the client settings for local models from `local.ollama`. */
export function createLocalModelClient(local: LocalConfig): LocalModelClient {
  return { ollamaUrl: local.ollama.trim().replace(/\/+$/, '') };
}
