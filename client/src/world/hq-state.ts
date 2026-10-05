/**
 * Pure mapping from world state to what HQ shows: the CEO's pose, the fuel
 * gauge colour and whether the Headroom baler runs. No three.js in here.
 */

import type { AlertLevel, Factory, Usage } from '@world/types';

export type CeoState = 'idle' | 'ringing' | 'phone-out' | 'texting';

/** How long the phone rings after a `usage_alert`. */
export const RING_MS = 6000;

/**
 * The CEO's pose. Waiting on the CEO beats a ringing phone, which beats texting
 * about a factory that needs them; otherwise they stand idle.
 */
export function ceoState(
  usage: Usage | null,
  factories: readonly Pick<Factory, 'nameplate'>[],
  ringing: boolean,
): CeoState {
  if (usage?.awaitingCEO) return 'phone-out';
  if (ringing) return 'ringing';
  if (factories.some((f) => f.nameplate === 'needs-you')) return 'texting';
  return 'idle';
}

/** Gauge state follows the weekly meter's alert level; no usage reads as green. */
export function gaugeState(usage: Usage | null): AlertLevel {
  return usage?.alertLevel ?? 'green';
}

/** The baler runs while the proxy is healthy and has saved tokens today. */
export function balerRunning(proxyHealthy: boolean, usage: Usage | null): boolean {
  return proxyHealthy && (usage?.headroomTokensSavedToday ?? 0) > 0;
}
