/** The gate on `genesis laya mode <kind> live`: that kind's agreement from the shadow report must clear a rate over a minimum sample count. */

import type { LayaReport } from '../commands/laya.js';
import type { ShadowKind, ShadowRow } from './shadow.js';

export interface LiveGateLimits {
  min_agreement: number;
  min_samples: number;
}

export type LiveGateResult = { ok: true } | { ok: false; message: string };

export const DEFAULT_LIVE_MIN_AGREEMENT = 0.9;
export const DEFAULT_LIVE_MIN_SAMPLES = 50;

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

/** Rows the gate reads: shadow-mode pairs only. Live samples belong to the drift watch, not to the case for going live. */
export function gateRows(rows: ShadowRow[]): ShadowRow[] {
  return rows.filter((row) => row.source !== 'live-sample');
}

export function checkLiveGate(report: LayaReport, limits: LiveGateLimits, kind: ShadowKind = 'triage'): LiveGateResult {
  const entry = report.kinds[kind] as LayaReport['kinds'][ShadowKind] | undefined;
  if (!entry || entry.samples === 0 || entry.rate === null) {
    return { ok: false, message: `no ${kind} samples yet; need at least ${limits.min_samples}` };
  }
  if (entry.samples < limits.min_samples) {
    return { ok: false, message: `only ${entry.samples} samples; need at least ${limits.min_samples}` };
  }
  if (entry.rate < limits.min_agreement) {
    return {
      ok: false,
      message: `agreement ${percent(entry.rate)} is below the ${percent(limits.min_agreement)} threshold`,
    };
  }
  return { ok: true };
}
