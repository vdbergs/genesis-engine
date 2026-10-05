/**
 * The one place model clients get their base URL and attribution headers
 * (plan principle 6: every model call goes through Headroom).
 *
 * Every provider (cloud and local) builds its connection details here, from
 * `compression.proxy`. Direct provider hostnames must not appear anywhere else
 * in `src`; `tests/no-direct-provider-hosts.test.ts` enforces that.
 */

import type { CompressionConfig, ModelProvider } from '../config/types.js';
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
  return { [CALLER_HEADER]: caller?.trim() || DEFAULT_CALLER };
}

/**
 * Startup check: logs an error and throws when `baseUrl` is not the Headroom proxy.
 *
 * @throws Error naming the agent.
 */
export function assertProxyBaseUrl(agent: string, baseUrl: string, compression: CompressionConfig): void {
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
 * Build client settings for a provider kind. Cloud and local kinds alike get
 * the configured proxy URL.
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
