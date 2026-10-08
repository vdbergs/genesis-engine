/**
 * Fail-closed gate for model calls (principle 6: everything goes through Headroom).
 *
 * Before each call the gate reads the proxy health. When it is down, the call
 * waits and retries with bounded backoff; when retries run out it throws a
 * `ProxyUnavailable` "Headroom unavailable" error. There is no fallback to a
 * direct provider URL: the only URL this module touches is the proxy's own
 * health endpoint, built by `checkHealth`.
 *
 * Every retry, recovery and final failure is written to the run log as a
 * `headroom_blocked` event with a reason (metadata only, never prompts).
 */

import type { Event } from '../events/types.js';
import { checkHealth } from './headroom.js';
import { type ModelProvider, type ModelRequest, type ModelResponse, ProviderError } from './types.js';

/** Default number of health reads before the call fails. */
export const DEFAULT_HEALTH_ATTEMPTS = 5;

/** Default upper bound on a single wait between health reads, in milliseconds. */
export const DEFAULT_HEALTH_MAX_WAIT_MS = 30000;

/** First backoff wait, in milliseconds; doubles per retry up to the maximum. */
const BASE_WAIT_MS = 500;

export interface HeadroomGateOptions {
  /** Proxy base URL (`compression.proxy`); used by the default health check. */
  proxyUrl: string;
  /** Health read; defaults to `checkHealth(proxyUrl)`. */
  check?: () => Promise<boolean>;
  /** Wait between reads; defaults to a timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Run log sink (the `EventLog`). */
  events?: { record(event: Event): void };
  /** Health reads before giving up (default {@link DEFAULT_HEALTH_ATTEMPTS}). */
  attempts?: number;
  /** Maximum single wait in milliseconds (default {@link DEFAULT_HEALTH_MAX_WAIT_MS}). */
  maxWaitMs?: number;
  /** Clock for event timestamps. */
  now?: () => number;
}

export class HeadroomGate {
  private readonly check: () => Promise<boolean>;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly attempts: number;
  private readonly maxWaitMs: number;
  private readonly now: () => number;

  constructor(private readonly options: HeadroomGateOptions) {
    this.check = options.check ?? (() => checkHealth(options.proxyUrl));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.attempts = Math.max(1, options.attempts ?? DEFAULT_HEALTH_ATTEMPTS);
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_HEALTH_MAX_WAIT_MS;
    this.now = options.now ?? Date.now;
  }

  /** Resolves when the proxy is healthy; throws `ProxyUnavailable` after the retries run out. */
  async ensureHealthy(caller?: string): Promise<void> {
    let retried = false;
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      let reason = 'health check reported the proxy down';
      let healthy = false;
      try {
        healthy = await this.check();
      } catch (error) {
        reason = `health check failed: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (healthy) {
        if (retried) this.log({ outcome: 'recovered', reason: 'proxy healthy again', attempt, waitMs: 0, caller });
        return;
      }
      if (attempt === this.attempts) {
        this.log({ outcome: 'failed', reason, attempt, waitMs: 0, caller });
        throw new ProviderError(
          'ProxyUnavailable',
          `Headroom unavailable: proxy still unhealthy after ${this.attempts} health checks (${reason}); not calling any provider directly`,
        );
      }
      const waitMs = Math.min(BASE_WAIT_MS * 2 ** (attempt - 1), this.maxWaitMs);
      this.log({ outcome: 'retry', reason, attempt, waitMs, caller });
      retried = true;
      await this.sleep(waitMs);
    }
  }

  private log(fields: {
    outcome: 'retry' | 'recovered' | 'failed';
    reason: string;
    attempt: number;
    waitMs: number;
    caller?: string;
  }): void {
    this.options.events?.record({ kind: 'headroom_blocked', ...fields, timestamp: this.now() });
  }
}

/** Build the gate from `compression` (proxy URL and `health_retry`), logging to the run log. */
export function headroomGateFromConfig(
  compression: { proxy: string; health_retry?: { attempts: number; max_wait_ms: number } },
  events?: { record(event: Event): void },
): HeadroomGate {
  return new HeadroomGate({
    proxyUrl: compression.proxy,
    events,
    attempts: compression.health_retry?.attempts,
    maxWaitMs: compression.health_retry?.max_wait_ms,
  });
}

/** Decorator: checks Headroom health before every call and never reaches the inner provider while it is down. */
export class HeadroomGateProvider implements ModelProvider {
  constructor(
    private readonly inner: ModelProvider,
    private readonly gate: HeadroomGate,
  ) {}

  async complete(request: ModelRequest): Promise<ModelResponse> {
    await this.gate.ensureHealthy(request.caller);
    return this.inner.complete(request);
  }
}
