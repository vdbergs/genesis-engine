/**
 * The Laya desk as pure state: how many decisions Laya made herself, how many fell back to the
 * cloud model, and the type of the last one. No three.js in here.
 */

export type LayaRole = 'routing' | 'pass_fail' | 'triage';

/** A Laya decision event, as the server sends it. */
export interface LayaDecisionChange {
  factory: string;
  issue: number;
  role: LayaRole;
  fallback: boolean;
  timestamp: number;
}

/** What the desk and the legend call each decision type. */
export const LAYA_ROLE_LABEL: Record<LayaRole, string> = { triage: 'triage', routing: 'routing', pass_fail: 'pass/fail' };

export interface LayaDeskView {
  /** Decisions Laya made locally. */
  local: number;
  /** Decisions that fell back to the cloud model. */
  fallbacks: number;
  /** The type of the last decision, or null before any. */
  lastRole: LayaRole | null;
  /** Whether the last decision was a fallback. */
  lastFallback: boolean;
  /** Counts live decisions only; the mesh flashes when it changes. History never raises it. */
  flashes: number;
}

/** Decisions remembered, so a repeated event for one cannot count twice. */
const REMEMBERED = 1000;

export class LayaDesk {
  private local = 0;
  private fallbacks = 0;
  private lastRole: LayaRole | null = null;
  private lastFallback = false;
  private flashes = 0;
  private readonly seen = new Set<string>();

  /** Count a decision once; `live` ones also flash the desk, history from a snapshot does not. */
  apply(change: LayaDecisionChange, live = true): void {
    const key = `${change.timestamp}|${change.factory}|${change.issue}|${change.role}|${change.fallback}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.seen.size > REMEMBERED) this.seen.delete(this.seen.values().next().value as string);
    if (change.fallback) this.fallbacks++;
    else this.local++;
    this.lastRole = change.role;
    this.lastFallback = change.fallback;
    if (live) this.flashes++;
  }

  view(): LayaDeskView {
    return {
      local: this.local,
      fallbacks: this.fallbacks,
      lastRole: this.lastRole,
      lastFallback: this.lastFallback,
      flashes: this.flashes,
    };
  }
}
