/**
 * Mechanic markers: which of review, rescue, cleaning, needs-you and limit are showing right
 * now, derived from the recent factory events, the factories, the board and the usage.
 * Pure: the greybox mesh draws whatever this returns. Replaying `events` oldest first gives the state.
 */
import type { Factory, Usage, WorldEvent } from '@world/types';
import type { BoardData } from '../data/board-api';
import { atPress } from './review-press';

export type MarkerKind = 'review' | 'rescue' | 'cleaning' | 'needs-you' | 'limit';

/** What each state is drawn as, and its text label. */
export const MARKER_KINDS: Record<MarkerKind, { figure: string; label: string }> = {
  review: { figure: 'reviewer', label: 'Review' },
  rescue: { figure: 'tow-truck', label: 'Rescue' },
  cleaning: { figure: 'sweeper', label: 'Cleaning' },
  'needs-you': { figure: 'flag', label: 'Needs you' },
  limit: { figure: 'barrier', label: 'Limit' },
};

/** Reason codes a needs-you marker can show; anything else (or none) reads as `unknown`. */
export const NEEDS_YOU_REASONS = ['unknown', 'rounds-exhausted', 'approval', 'conflict', 'drift', 'owner-review'] as const;
export type NeedsYouReason = (typeof NEEDS_YOU_REASONS)[number];

const reasonOf = (reason: string | undefined): NeedsYouReason =>
  NEEDS_YOU_REASONS.find((r) => r === reason) ?? 'unknown';

export const HQ_ANCHOR = 'hq';

export interface Marker {
  kind: MarkerKind;
  /** `'hq'` or a factory id. */
  anchor: string;
  /** Needs-you: how many tickets wait on the owner. */
  count?: number;
  /** Needs-you: the reason code of the latest needs-you event still in the events. */
  reason?: NeedsYouReason;
}

export interface MarkerInput {
  /** Oldest first. */
  events: readonly WorldEvent[];
  factories: readonly Factory[];
  board: BoardData | null;
  usage: Usage | null;
}

const issueKey = (factory: string, issue: number): string => `${factory}#${issue}`;

/**
 * One marker per kind and anchor, so a busy town does not fill with figures.
 * Review is anchored at HQ, rescue, cleaning and limit at the factory, needs-you at HQ.
 */
export function activeMarkers({ events, factories, board, usage }: MarkerInput): Marker[] {
  const reviews = new Set<string>(); // factory#issue
  const rescues = new Set<string>(); // factory#issue
  const cleaning = new Set<string>(); // factory
  const limits = new Set<string>(); // factory
  const reviewed = new Set<string>(); // factory#issue whose review ended in the events
  const needsYou = new Map<string, NeedsYouReason>(); // factory#issue -> latest reason
  const known = new Set(factories.map((f) => f.id));
  for (const e of events) {
    switch (e.kind) {
      case 'verdict':
        reviews.delete(issueKey(e.factory, e.issue));
        reviewed.add(issueKey(e.factory, e.issue));
        break;
      case 'escalation':
        rescues.add(issueKey(e.factory, e.issue));
        break;
      case 'needs_you':
        needsYou.delete(issueKey(e.factory, e.issue)); // re-insert so the last entry is the newest event
        needsYou.set(issueKey(e.factory, e.issue), reasonOf(e.reason));
        rescues.delete(issueKey(e.factory, e.issue));
        reviews.delete(issueKey(e.factory, e.issue));
        reviewed.add(issueKey(e.factory, e.issue));
        break;
      case 'issue_finished':
        needsYou.delete(issueKey(e.factory, e.issue));
        rescues.delete(issueKey(e.factory, e.issue));
        reviews.delete(issueKey(e.factory, e.issue));
        reviewed.add(issueKey(e.factory, e.issue));
        break;
      case 'compact':
        cleaning.add(e.factory);
        break;
      case 'clear':
        cleaning.delete(e.factory);
        break;
      case 'limit_reached':
        limits.add(e.factory);
        break;
      case 'factory_opened':
        limits.delete(e.factory);
        break;
    }
  }
  // Agents in the snapshot also show the mechanic: a reviewer or rescue at work whose start event has scrolled away.
  for (const f of factories) {
    for (const zone of f.zones) {
      for (const a of zone.agents) {
        if (a.currentIssue === null) continue;
        if (atPress(a)) {
          if (!reviewed.has(issueKey(f.id, a.currentIssue))) reviews.add(issueKey(f.id, a.currentIssue));
        }
        else if (a.role === 'rescue-senior' || a.role === 'rescue-chief') rescues.add(issueKey(f.id, a.currentIssue));
        else if (a.role === 'cleaning-crew') cleaning.add(f.id);
      }
    }
  }
  const out: Marker[] = [];
  if (reviews.size > 0) out.push({ kind: 'review', anchor: HQ_ANCHOR });
  const rescued = new Set([...rescues].map((k) => k.slice(0, k.lastIndexOf('#'))));
  for (const factory of rescued) if (known.has(factory)) out.push({ kind: 'rescue', anchor: factory });
  for (const factory of cleaning) if (known.has(factory)) out.push({ kind: 'cleaning', anchor: factory });
  const count = board
    ? (board.columns.find((c) => c.id === 'needs-you')?.items.length ?? 0)
    : factories.reduce((n, f) => n + (f.needsYou?.length ?? 0), 0);
  if (count > 0) out.push({ kind: 'needs-you', anchor: HQ_ANCHOR, count, reason: [...needsYou.values()].pop() ?? 'unknown' });
  // Once the owner has acted (usage no longer awaits the CEO) the barrier comes down.
  for (const factory of limits) {
    if (known.has(factory) && (usage === null || usage.awaitingCEO)) out.push({ kind: 'limit', anchor: factory });
  }
  return out;
}
