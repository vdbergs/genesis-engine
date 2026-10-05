import type { WorldEvent } from '@world/types';

export type UsageAlert = Extract<WorldEvent, { kind: 'usage_alert' }>;

/**
 * The newest `usage_alert` that arrived live after `since`. Alerts that came in
 * the snapshot (at or before `generatedAt`) are history, not news.
 */
export function freshAlert(
  snapshot: { generatedAt: number; events: readonly WorldEvent[] },
  since: number,
): UsageAlert | null {
  const after = Math.max(since, snapshot.generatedAt);
  let newest: UsageAlert | null = null;
  for (const e of snapshot.events) {
    if (e.kind !== 'usage_alert' || e.timestamp <= after) continue;
    if (!newest || e.timestamp > newest.timestamp) newest = e;
  }
  return newest;
}

const alertKey = (a: UsageAlert): string => `${a.level}\u0000${a.message}`;

/**
 * Decides when the HUD toast shows. Each live alert is seen once, however the
 * feed is reloaded or capped; an alert the CEO dismissed stays dismissed when the
 * same level and message come round again.
 */
export class AlertTracker {
  private seenAt = -Infinity;
  private readonly dismissed = new Set<string>();

  /** The alert to show for this snapshot, or null if there is nothing new to show. */
  next(snapshot: { generatedAt: number; events: readonly WorldEvent[] }): UsageAlert | null {
    const alert = freshAlert(snapshot, this.seenAt);
    if (!alert) return null;
    this.seenAt = alert.timestamp;
    return this.dismissed.has(alertKey(alert)) ? null : alert;
  }

  dismiss(alert: UsageAlert): void {
    this.dismissed.add(alertKey(alert));
  }
}
