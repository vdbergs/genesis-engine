/**
 * Laya fallback: a cached health probe on the Ollama endpoint and a guard around the Laya decider.
 * While Ollama is unreachable, or a Laya call fails, the guard throws a ProviderError so callers
 * take their cloud path (the Headroom-routed cloud decider); it emits one event when fallback
 * starts and one when Laya recovers.
 */

import type { GenesisConfig, LayaConfig } from '../config/types.js';
import type { Event, FallbackReason } from '../events/types.js';
import { createLocalModelClient } from '../providers/client-factory.js';
import {
  LayaInvalidOutputError,
  LayaUnreachableError,
  type LayaAnswer,
  type LayaDecider,
  type LayaQuestion,
} from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';

export const PROBE_TTL_MS = 30_000;
export const DEFAULT_PROBE_TIMEOUT_MS = 2000;

const TIMEOUT_PREFIX = 'Laya timed out after';

export const DEFAULT_DECISION_TIMEOUT_MS = { triage: 10_000, routing: 10_000, pass_fail: 20_000 } as const;

/** The time limit for one decision type: its configured value, else the default. */
export function decisionTimeoutMs(
  settings: Pick<LayaConfig, 'decision_timeout_ms'>,
  decision: keyof typeof DEFAULT_DECISION_TIMEOUT_MS,
): number {
  return settings.decision_timeout_ms?.[decision] ?? DEFAULT_DECISION_TIMEOUT_MS[decision];
}

/** Laya ran past its per-decision time limit and was cancelled. */
export class LayaTimeoutError extends ProviderError {
  constructor(timeoutMs: number, decision: string) {
    super('ProviderError', `${TIMEOUT_PREFIX} ${timeoutMs}ms (${decision})`);
  }
}

/** Why a fallback happened, read back from a logged reason text. */
export function fallbackCause(reason: string): 'timeout' | 'unreachable' {
  return reason.startsWith(TIMEOUT_PREFIX) ? 'timeout' : 'unreachable';
}

export type { FallbackReason };

export const FALLBACK_REASONS: readonly FallbackReason[] = ['unreachable', 'invalid_output', 'spot_check_drift', 'cold-start', 'other'];

/** Why a failed Laya call was replaced, by the type of its error; timeouts and anything unknown are `other`. */
export function classifyFallback(error: unknown): FallbackReason {
  if (error instanceof LayaInvalidOutputError) return 'invalid_output';
  if (error instanceof LayaUnreachableError) return 'unreachable';
  return 'other';
}

export type DecisionSource = 'laya' | 'cloud-fallback';

export interface ProbeResult {
  ok: boolean;
  reason: string;
  /** Why the probe failed; a probe that could not reach Ollama leaves it out. */
  fallbackReason?: FallbackReason;
}

export interface OllamaProbe {
  check(): Promise<ProbeResult>;
  /** Cache a failure (a Laya call failed although the endpoint answered) until the TTL passes. */
  markFailed(reason: string, fallbackReason?: FallbackReason): void;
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
    markFailed(reason, fallbackReason) {
      cached = { result: { ok: false, reason, ...(fallbackReason && { fallbackReason }) }, at: now() };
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
  settings: Pick<LayaConfig, 'fallback' | 'decision_timeout_ms'>;
  eventLog?: { record(event: Event): void };
  factory?: string;
  warmup?: { isWarm(): boolean };
}

/** Run one Laya call, cancelling it and throwing a LayaTimeoutError when it passes the limit. */
async function decideWithin(inner: LayaDecider, question: LayaQuestion, limitMs: number): Promise<LayaAnswer> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new LayaTimeoutError(limitMs, question.decision));
    }, limitMs);
  });
  try {
    return await Promise.race([inner.decide(question, { signal: controller.signal }), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

export function createLayaFallback(options: LayaFallbackOptions): LayaFallbackGuard {
  const { probe, eventLog, factory = 'genesis' } = options;
  const enabled = options.settings.fallback?.enabled !== false;
  let inFallback = false;

  const emit = (phase: 'started' | 'recovered', reason?: string, cause?: 'timeout' | 'unreachable', fallbackReason?: FallbackReason): void => {
    eventLog?.record({ kind: 'laya_fallback', factory, phase, reason, cause, fallbackReason, timestamp: Date.now() });
  };
  const failed = (reason: string, cause: 'timeout' | 'unreachable', fallbackReason: FallbackReason): void => {
    if (!enabled || inFallback) return;
    inFallback = true;
    // Until warm-up finishes a slow or missing answer is a cold start, not a real fault.
    const cold = options.warmup !== undefined && !options.warmup.isWarm() && (fallbackReason === 'other' || fallbackReason === 'unreachable');
    emit('started', reason, cause, cold ? 'cold-start' : fallbackReason);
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
            const message = enabled ? health.reason : `${health.reason} and local.laya.fallback.enabled is false`;
            const fallbackReason = health.fallbackReason ?? 'unreachable';
            failed(health.reason, 'unreachable', fallbackReason);
            // A cached failure keeps the reason it was cached with, so one invalid answer is not counted as unreachable.
            throw fallbackReason === 'invalid_output'
              ? new LayaInvalidOutputError(message)
              : fallbackReason === 'unreachable'
                ? new LayaUnreachableError(message)
                : new ProviderError('ProviderError', message);
          }
          try {
            const answer = await decideWithin(inner, question, decisionTimeoutMs(options.settings, question.decision));
            succeeded();
            return answer;
          } catch (error) {
            if (error instanceof LayaTimeoutError) {
              // Ollama is up, only slow: do not short-circuit the next decision.
              failed(error.message, 'timeout', 'other');
            } else if (error instanceof ProviderError) {
              const fallbackReason = classifyFallback(error);
              probe.markFailed(error.message, fallbackReason);
              failed(error.message, 'unreachable', fallbackReason);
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
  extra: { eventLog?: LayaFallbackOptions['eventLog']; factory?: string; probe?: OllamaProbe; warmup?: { isWarm(): boolean } } = {},
): LayaFallbackGuard {
  const settings = config.local.laya ?? {};
  const probe =
    extra.probe ??
    createOllamaProbe({
      url: createLocalModelClient(config.local).ollamaUrl,
      timeoutMs: config.local.laya?.probe_timeout_ms,
    });
  return createLayaFallback({ probe, settings, eventLog: extra.eventLog, factory: extra.factory, warmup: extra.warmup });
}
