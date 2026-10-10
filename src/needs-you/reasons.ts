/**
 * Reason codes for needs-you events: why the factory asked for the owner.
 * The single source for raising sites, the `genesis check` line and the CEO health input.
 */

export const NEEDS_YOU_REASONS = [
  'drift',
  'check-failed-3x',
  'plan-rejected',
  'limit-hit',
  'ladder-exhausted',
  'flight-grounded',
  'worker-stalled',
  'headroom-down',
  'chief-engineer',
  'owner-review',
  'owner-signoff',
  'board-snapshot-failed',
  'main-checkout-moved',
  'restart-rolled-back',
  'startup-failed',
  'supervisor-crashed',
  'other',
] as const;

export type NeedsYouReason = (typeof NEEDS_YOU_REASONS)[number];

export function isNeedsYouReason(value: unknown): value is NeedsYouReason {
  return typeof value === 'string' && (NEEDS_YOU_REASONS as readonly string[]).includes(value);
}

/** Throws unless `value` is a known reason code. */
export function assertNeedsYouReason(value: unknown): asserts value is NeedsYouReason {
  if (!isNeedsYouReason(value)) {
    throw new Error(`needs-you needs a reason code (one of ${NEEDS_YOU_REASONS.join(', ')}), got ${JSON.stringify(value)}`);
  }
}

/** Logs a warning naming the caller when a needs-you is raised with the fallback reason 'other'. */
export function warnIfOtherReason(caller: string, reason: string): void {
  if (reason === 'other') console.warn(`needs-you raised with reason 'other' by ${caller}`);
}

/** The most common reasons, highest count first, ties by name. */
export function topNeedsYouReasons(byReason: Record<string, number>, limit = 3): Array<[string, number]> {
  return Object.entries(byReason)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}
