/**
 * Laya fallback: a cached health probe on the Ollama endpoint and a guard around the Laya decider.
 * While Ollama is unreachable, or a Laya call fails, the guard throws a ProviderError so callers
 * take their cloud path (the Headroom-routed cloud decider); it emits one event when fallback
 * starts and one when Laya recovers.
 */

import type { GenesisConfig, LayaConfig } from '../config/types.js';
import type { Event } from '../events/types.js';
import { createLocalModelClient } from '../providers/client-factory.js';
import type { LayaAnswer, LayaDecider, LayaQuestion } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';

export const PROBE_TTL_MS = 30_000;
export const DEFAULT_PROBE_TIMEOUT_MS = 2000;

export type DecisionSource = 'laya' | 'cloud-fallback';

export interface ProbeResult {
  ok: boolean;
  reason: string;
}

export interface OllamaProbe {
  check(): Promise<ProbeResult>;
  /** Cache a failure (a Laya call failed although the endpoint answered) until the TTL passes. */
  markFailed(reason: string): void;
}

export interface OllamaProbeOptions {
  /** Ollama base URL; `/api/tags` is requested. */
  url: string;
  timeoutMs?: number;
  ttlMs?: number;
  fetchFn?: (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok?: boolean; status?: number }>;
  now?: () => number;
}

export function createOllamaProbe(options: OllamaProbeOptions): OllamaProbe {
  const base = options.url.trim().replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const ttlMs = options.ttlMs ?? PROBE_TTL_MS;
  const now = options.now ?? Date.now;
  const fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
  let cached: { result: ProbeResult; at: number } | undefined;
  let inFlight: Promise<ProbeResult> | undefined;

  const run = async (): Promise<ProbeResult> => {
    let result: ProbeResult;
    try {
      const response = await fetchFn(`${base}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
      result = response.ok === true
        ? { ok: true, reason: '' }
        : { ok: false, reason: `Ollama at ${base} answered ${response.status ?? 'with an error'}` };
    } catch (error) {
      result = { ok: false, reason: `Ollama unreachable at ${base} (${error instanceof Error ? error.message : String(error)})` };
    }
    cached = { result, at: now() };
    return result;
  };

  return {
    async check() {
      if (cached && now() - cached.at < ttlMs) return cached.result;
      inFlight ??= run().finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
    markFailed(reason) {
      cached = { result: { ok: false, reason }, at: now() };
    },
  };
}

export interface LayaFallbackGuard {
  /** Whether a failed Laya may be replaced by the cloud model. */
  readonly enabled: boolean;
  /** A decider that fails fast with a ProviderError while Ollama is down, and reports outcomes. */
  wrap(inner: LayaDecider): LayaDecider;
}

export interface LayaFallbackOptions {
  probe: OllamaProbe;
  settings: Pick<LayaConfig, 'fallback'>;
  eventLog?: { record(event: Event): void };
  factory?: string;
}

export function createLayaFallback(options: LayaFallbackOptions): LayaFallbackGuard {
  const { probe, eventLog, factory = 'genesis' } = options;
  const enabled = options.settings.fallback?.enabled !== false;
  let inFallback = false;

  const emit = (phase: 'started' | 'recovered', reason?: string): void => {
    eventLog?.record({ kind: 'laya_fallback', factory, phase, reason, timestamp: Date.now() });
  };
  const failed = (reason: string): void => {
    if (!enabled || inFallback) return;
    inFallback = true;
    emit('started', reason);
  };
  const succeeded = (): void => {
    if (!inFallback) return;
    inFallback = false;
    emit('recovered');
  };

  return {
    enabled,
    wrap(inner) {
      return {
        async decide(question: LayaQuestion): Promise<LayaAnswer> {
          const health = await probe.check();
          if (!health.ok) {
            failed(health.reason);
            throw new ProviderError(
              'ProviderError',
              enabled ? health.reason : `${health.reason} and local.laya.fallback.enabled is false`,
            );
          }
          try {
            const answer = await inner.decide(question);
            succeeded();
            return answer;
          } catch (error) {
            if (error instanceof ProviderError) {
              probe.markFailed(error.message);
              failed(error.message);
            }
            throw error;
          }
        },
      };
    },
  };
}

/** The guard for a config: it probes `local.ollama`. */
export function createLayaFallbackFor(
  config: GenesisConfig,
  extra: { eventLog?: LayaFallbackOptions['eventLog']; factory?: string; probe?: OllamaProbe } = {},
): LayaFallbackGuard {
  const settings = config.local.laya ?? {};
  const probe =
    extra.probe ??
    createOllamaProbe({
      url: createLocalModelClient(config.local).ollamaUrl,
      timeoutMs: config.local.laya?.probe_timeout_ms,
    });
  return createLayaFallback({ probe, settings, eventLog: extra.eventLog, factory: extra.factory });
}
