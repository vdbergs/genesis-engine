/** Headroom outage downtime: how long the proxy has been down, from an injected clock. Pure, no WebGL. */

/** Milliseconds down since `since` (epoch ms); 0 when Headroom is up or the clock is behind the start. */
export function downtimeMs(since: number | null, now: () => number = Date.now): number {
  return since === null ? 0 : Math.max(0, now() - since);
}

/** "42s", "3m 05s" or "1h 02m" for a downtime in ms. */
export function formatDowntime(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}
