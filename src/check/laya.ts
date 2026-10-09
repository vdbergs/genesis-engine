/**
 * The Laya line for `genesis check`: per decision type (triage, routing, pass/fail) the mode, the
 * 24-hour agreement with the cloud model, and the cloud fallbacks caused by Ollama being unreachable.
 * Agreement comes from the shadow rows; fallbacks from the live triage table and the event log.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GenesisConfig } from '../config/index.js';
import { FALLBACK_REASONS, type FallbackReason } from '../dispatcher/fallback.js';
import { ShadowStore, type LiveRecord, type ShadowKind, type ShadowRow } from '../dispatcher/shadow.js';
import { MODE_KEYS } from '../dispatcher/spot-check.js';
import type { CheckResult } from './index.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MIN_AGREEMENT = 0.9;
/** The reasons `OllamaProbe` gives when Ollama cannot be reached or does not answer properly. */
const OLLAMA_DOWN = /Ollama (unreachable at|at \S+ answered)/;
/** The reason the fallback guard gives when Laya runs past its per-decision time limit. */
const LAYA_TIMEOUT = /^Laya timed out after/;

const KINDS: ShadowKind[] = ['triage', 'routing', 'pass_fail'];
const LABELS: Record<ShadowKind, string> = { triage: 'triage', routing: 'routing', pass_fail: 'pass/fail' };

export interface LayaDecisionEvent {
  role: string;
  fallback: boolean;
  detail: string;
  fallbackReason?: FallbackReason;
  timestamp: number;
}

export interface LayaLogs {
  rows: ShadowRow[];
  live: LiveRecord[];
  decisions: LayaDecisionEvent[];
}

export interface LayaKindStatus {
  mode: 'shadow' | 'live';
  /** Agreement (0 to 1) over the window; null when there are no samples. */
  agreement: number | null;
  samples: number;
  /** All cloud fallbacks: timeouts plus unreachable. */
  fallbacks: number;
  timeouts: number;
  unreachable: number;
  /** Fallbacks (and drops back to shadow after a spot check) by their recorded reason. */
  reasons: Record<FallbackReason, number>;
}

export type LayaStatus = Record<ShadowKind, LayaKindStatus>;

function readDecisionEvents(eventsDir: string, nowMs: number): LayaDecisionEvent[] {
  const days = new Set([nowMs - DAY_MS, nowMs].map((ms) => new Date(ms).toISOString().split('T')[0]));
  const found: LayaDecisionEvent[] = [];
  for (const day of days) {
    const file = join(eventsDir, `events.${day}.jsonl`);
    if (!existsSync(file)) {
      continue;
    }
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      try {
        const event = JSON.parse(line) as Partial<LayaDecisionEvent> & { kind?: string };
        if (event.kind === 'laya_decision' && typeof event.timestamp === 'number' && typeof event.role === 'string') {
          found.push({
            role: event.role,
            fallback: event.fallback === true,
            detail: String(event.detail ?? ''),
            ...(FALLBACK_REASONS.includes(event.fallbackReason as FallbackReason) && {
              fallbackReason: event.fallbackReason,
            }),
            timestamp: event.timestamp,
          });
        }
      } catch {
        // A blank or malformed line is skipped.
      }
    }
  }
  return found;
}

/**
 * Read the shadow rows, live decisions and Laya decision events. Returns null when the shadow
 * database is missing or unreadable.
 */
export function readLayaLogs(dbPath: string, eventsDir: string, nowMs: number = Date.now()): LayaLogs | null {
  if (!existsSync(dbPath)) {
    return null;
  }
  try {
    const store = new ShadowStore(dbPath);
    try {
      return { rows: store.rows(), live: store.liveDecisions(), decisions: readDecisionEvents(eventsDir, nowMs) };
    } finally {
      store.close();
    }
  } catch {
    return null;
  }
}

function modeOf(config: GenesisConfig, kind: ShadowKind): LayaKindStatus['mode'] {
  return config.local.laya?.[MODE_KEYS[kind]] ?? 'shadow';
}

/** Mode, 24-hour agreement and Ollama-down fallbacks for each decision type. */
export function buildLayaLine(config: GenesisConfig, logs: LayaLogs | null, nowMs: number = Date.now()): LayaStatus {
  const since = nowMs - DAY_MS;
  const recent = (iso: string | undefined): boolean => iso !== undefined && Date.parse(iso) >= since;
  const status = {} as LayaStatus;
  for (const kind of KINDS) {
    const compared = (logs?.rows ?? []).filter(
      (row) => (row.kind ?? 'triage') === kind && recent(row.createdAt) && row.agreed !== null,
    );
    const agreed = compared.filter((row) => row.agreed).length;
    const reasons =
      kind === 'triage'
        ? (logs?.live ?? []).filter((live) => live.fallback && recent(live.createdAt)).map((live) => live.reason ?? '')
        : (logs?.decisions ?? [])
            .filter((event) => event.role === kind && event.fallback && event.timestamp >= since)
            .map((event) => event.detail);
    const timeouts = reasons.filter((reason) => LAYA_TIMEOUT.test(reason)).length;
    const unreachable = reasons.filter((reason) => OLLAMA_DOWN.test(reason)).length;
    // Without a recorded reason (older data) the text of the fallback decides.
    const legacy = (reason: string): FallbackReason => (OLLAMA_DOWN.test(reason) ? 'unreachable' : 'other');
    const counted: { stored?: FallbackReason; text: string }[] =
      kind === 'triage'
        ? [
            ...(logs?.live ?? [])
              .filter((live) => live.fallback && recent(live.createdAt))
              .map((live) => ({ stored: live.fallbackReason, text: live.reason ?? '' })),
            ...(logs?.decisions ?? [])
              .filter((event) => event.role === kind && event.fallbackReason === 'spot_check_drift' && event.timestamp >= since)
              .map((event) => ({ stored: event.fallbackReason, text: event.detail })),
          ]
        : (logs?.decisions ?? [])
            .filter(
              (event) =>
                event.role === kind && (event.fallback || event.fallbackReason === 'spot_check_drift') && event.timestamp >= since,
            )
            .map((event) => ({ stored: event.fallbackReason, text: event.detail }));
    const byReason = Object.fromEntries(FALLBACK_REASONS.map((reason) => [reason, 0])) as Record<FallbackReason, number>;
    for (const entry of counted) byReason[entry.stored ?? legacy(entry.text)] += 1;
    status[kind] = {
      mode: modeOf(config, kind),
      agreement: compared.length > 0 ? agreed / compared.length : null,
      samples: compared.length,
      fallbacks: timeouts + unreachable,
      timeouts,
      unreachable,
      reasons: byReason,
    };
  }
  return status;
}

function describe(kind: ShadowKind, status: LayaKindStatus, low: boolean): string {
  const label = `${low ? '⚠ ' : ''}${LABELS[kind]} ${status.mode}`;
  const total = FALLBACK_REASONS.reduce((sum, reason) => sum + status.reasons[reason], 0);
  const breakdown =
    total > 0 ? `; fallbacks: ${FALLBACK_REASONS.map((reason) => `${status.reasons[reason]} ${reason}`).join(', ')}` : '';
  if (status.agreement === null) {
    return `${label}, no data${breakdown}`;
  }
  return `${label} ${Math.round(status.agreement * 100)}% (${status.samples} samples, ${status.unreachable} unreachable, ${status.timeouts} timeouts${breakdown})`;
}

/** The message and whether any decision type's agreement is below the threshold. */
export function formatLayaLine(status: LayaStatus, minAgreement: number): { message: string; low: boolean } {
  const isLow = (kind: ShadowKind): boolean => {
    const agreement = status[kind].agreement;
    return agreement !== null && agreement < minAgreement;
  };
  const message = KINDS.map((kind) => describe(kind, status[kind], isLow(kind))).join(' | ');
  return { message, low: KINDS.some(isLow) };
}

/**
 * The Laya check. A low agreement rate is a non-ok warning that never fails the whole check, and
 * missing or unreadable logs report 'no data'.
 */
export function checkLaya(
  config: GenesisConfig,
  paths: { dbPath: string; eventsDir: string },
  nowMs: number = Date.now(),
): CheckResult {
  const laya = config.local.laya;
  if (!laya) {
    return { ok: true, message: 'not set up' };
  }
  const logs = readLayaLogs(paths.dbPath, paths.eventsDir, nowMs);
  const { message, low } = formatLayaLine(buildLayaLine(config, logs, nowMs), laya.live_min_agreement ?? DEFAULT_MIN_AGREEMENT);
  return low ? { ok: false, warn: true, message } : { ok: true, message };
}
