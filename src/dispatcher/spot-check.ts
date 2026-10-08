/**
 * The seam between live Laya decisions and the drift spot-check (#276). A live decision of a kind is
 * sampled against the cloud model; drift flips that kind, and only that kind, back to shadow.
 */

import { saveConfigPatch } from '../config/index.js';
import type { ProviderError } from '../providers/types.js';

export type LiveKind = 'routing' | 'pass_fail';

/** Config key per kind. The CLI says `passfail`, the shadow report and decision log say `pass_fail`. */
export const MODE_KEYS = {
  triage: 'triage_mode',
  routing: 'routing_mode',
  pass_fail: 'passfail_mode',
} as const;

export interface SpotCheckResult {
  sampled: boolean;
  drifted: boolean;
}

export interface SpotCheck {
  /** Maybe compares Laya's answer with the cloud's (asked only when sampled). Never throws. */
  sample(kind: LiveKind, layaAnswer: string, askCloud: () => Promise<string>): Promise<SpotCheckResult>;
}

/** Samples every `every`th decision per kind and calls it drift when the cloud answers differently. */
export function createSampledSpotCheck(every = 10): SpotCheck {
  const counts: Record<LiveKind, number> = { routing: 0, pass_fail: 0 };
  return {
    async sample(kind, layaAnswer, askCloud) {
      counts[kind] += 1;
      if (counts[kind] % every !== 0) return { sampled: false, drifted: false };
      try {
        return { sampled: true, drifted: (await askCloud()) !== layaAnswer };
      } catch (error) {
        console.warn(`Laya ${kind} spot-check skipped: ${(error as ProviderError).message}`);
        return { sampled: false, drifted: false };
      }
    },
  };
}

/** Tracks which kinds drifted back to shadow in this process and writes the change to the config. */
export class LiveModeGuard {
  private readonly shadowed = new Set<LiveKind>();

  constructor(private readonly configPath?: string) {}

  isShadowed(kind: LiveKind): boolean {
    return this.shadowed.has(kind);
  }

  flipToShadow(kind: LiveKind): void {
    this.shadowed.add(kind);
    if (!this.configPath) return;
    const result = saveConfigPatch(this.configPath, { changes: { local: { laya: { [MODE_KEYS[kind]]: 'shadow' } } } });
    if (!result.ok) {
      console.warn(`Laya ${kind} drifted but the config could not be saved: ${result.errors.map((e) => e.message).join('; ')}`);
    }
  }
}

/** What routing and pass/fail need to decide live. */
export interface LiveDecisions {
  /** Asks the cloud model to pick one of the options; the fallback and the spot-check reference. */
  cloud: (question: string, options: string[]) => Promise<string>;
  spotCheck: SpotCheck;
  guard: LiveModeGuard;
}
