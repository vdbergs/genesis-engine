import type { Event } from '../events/types.js';
import { topNeedsYouReasons } from '../needs-you/reasons.js';

/** How far back the factory health section looks. */
export const FACTORY_HEALTH_WINDOW_MS = 7 * 86_400_000;
/** The most lines the section may take, heading included. */
export const FACTORY_HEALTH_MAX_LINES = 8;
const MAX_LINE_LENGTH = 200;
const MULTI_ROUND = 3;
const MAX_LISTED_TICKETS = 6;

export interface FactoryStats {
  rescues: number;
  multiRoundTickets: number;
  ciRedByCause: Record<string, number>;
  needsYou: number;
  /** Needs-you counts by reason code; events logged before reason codes existed count as `other`. */
  needsYouByReason: Record<string, number>;
  layaFallbacks: number;
  driftReverts: number;
  /** Tickets behind each counter: `#12` for an issue, `PR #12` when the event carries no issue. */
  tickets: { ciRed: string[]; drift: string[]; needsYou: string[]; driftReverts: string[] };
}

type EventSource = { readSince(sinceMs: number, untilMs?: number): Event[] };

const ticketOrder = (a: string, b: string) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')) || a.localeCompare(b);

/**
 * Counts the last 7 days of events by category. Events outside the window are ignored.
 *
 * Source event per counter:
 * - `needsYou`: `run_progress` with `stage: 'needs_you'`.
 * - `ciRedByCause[*]`, `tickets.ciRed`, `tickets.drift`: `ci_red` (recorded by the Chief Engineer's
 *   `onDecision` in run/compose.ts); the drift counter is the `ci_red` events with `cause: 'drift'`.
 * - `layaFallbacks`: `laya_fallback` with `phase: 'started'`.
 * - `driftReverts`: NOT TRACKED. The only revert (DriftMonitor switching Laya back to shadow) emits no
 *   event, so this stays 0. It used to be incremented from drift `ci_red` events, which is why it
 *   mirrored the red CI and drift numbers.
 *
 * Red CI and needs-you count at most once per ticket per round; a `ci_red` without a linked issue is
 * keyed by its PR and has no round, so it counts once per PR.
 */
export function collectFactoryStats(eventLog: EventSource, now: number): FactoryStats {
  const since = now - FACTORY_HEALTH_WINDOW_MS;
  const rescued = new Set<string>();
  const rounds = new Map<string, number>();
  const currentRound = new Map<string, number>();
  const seen = new Set<string>();
  const ciRedTickets = new Set<string>();
  const driftTickets = new Set<string>();
  const needsYouTickets = new Set<string>();
  const stats: FactoryStats = {
    rescues: 0,
    multiRoundTickets: 0,
    ciRedByCause: {},
    needsYou: 0,
    needsYouByReason: {},
    layaFallbacks: 0,
    driftReverts: 0,
    tickets: { ciRed: [], drift: [], needsYou: [], driftReverts: [] },
  };
  // Rounds are matched to later events by time, so don't rely on the log's order.
  const events = eventLog.readSince(since, now).slice().sort((a, b) => a.timestamp - b.timestamp);
  for (const event of events) {
    if (event.timestamp < since || event.timestamp > now) continue;
    switch (event.kind) {
      case 'escalation':
        rescued.add(`${event.factory}#${event.issue}`);
        break;
      case 'run_progress': {
        const key = `${event.factory}#${event.issue}`;
        if (event.stage === 'worker_round') {
          rounds.set(key, Math.max(rounds.get(key) ?? 0, event.round ?? 0));
          currentRound.set(key, event.round ?? 0);
        } else if (event.stage === 'needs_you') {
          const dedupe = `needs_you|${key}|${currentRound.get(key) ?? 0}`;
          if (seen.has(dedupe)) break;
          seen.add(dedupe);
          stats.needsYou++;
          const reason = event.reason ?? 'other';
          stats.needsYouByReason[reason] = (stats.needsYouByReason[reason] ?? 0) + 1;
          needsYouTickets.add(`#${event.issue}`);
        }
        break;
      }
      case 'ci_red': {
        const label = event.issue !== undefined ? `#${event.issue}` : `PR #${event.pr}`;
        const key = event.issue !== undefined ? `${event.factory}#${event.issue}` : `${event.factory}#pr${event.pr}`;
        const round = event.issue !== undefined ? (currentRound.get(key) ?? 0) : 'none';
        const dedupe = `ci_red|${key}|${round}|${event.cause}`;
        if (seen.has(dedupe)) break;
        seen.add(dedupe);
        stats.ciRedByCause[event.cause] = (stats.ciRedByCause[event.cause] ?? 0) + 1;
        ciRedTickets.add(label);
        if (event.cause === 'drift') driftTickets.add(label);
        break;
      }
      case 'laya_fallback':
        if (event.phase === 'started') stats.layaFallbacks++;
        break;
      default:
        break;
    }
  }
  stats.rescues = rescued.size;
  stats.multiRoundTickets = [...rounds.values()].filter((r) => r >= MULTI_ROUND).length;
  stats.tickets.ciRed = [...ciRedTickets].sort(ticketOrder);
  stats.tickets.drift = [...driftTickets].sort(ticketOrder);
  stats.tickets.needsYou = [...needsYouTickets].sort(ticketOrder);
  return stats;
}

const listTickets = (tickets: string[]) =>
  tickets.length
    ? ` — ${tickets.slice(0, MAX_LISTED_TICKETS).join(', ')}${tickets.length > MAX_LISTED_TICKETS ? `, +${tickets.length - MAX_LISTED_TICKETS} more` : ''}`
    : '';

/** The "Factory health" section for the CEO prompt; empty when there is no history. */
export function factoryHealthLines(eventLog: EventSource, now: number, maxLines: number = FACTORY_HEALTH_MAX_LINES): string[] {
  const s = collectFactoryStats(eventLog, now);
  const causes = Object.entries(s.ciRedByCause).sort((a, b) => b[1] - a[1]);
  const redTotal = causes.reduce((n, [, c]) => n + c, 0);
  const reasons = topNeedsYouReasons(s.needsYouByReason);
  if (!s.rescues && !s.multiRoundTickets && !redTotal && !s.needsYou && !s.layaFallbacks && !s.driftReverts) return [];
  const lines = [
    '## Factory health (last 7 days)',
    `- Rescues (tickets escalated): ${s.rescues}`,
    `- Tickets that needed ${MULTI_ROUND}+ rounds: ${s.multiRoundTickets}`,
    `- Red CI: ${redTotal}${causes.length ? ` (${causes.slice(0, 3).map(([c, n]) => `${c} ${n}`).join(', ')})` : ''}${listTickets(s.tickets.ciRed)}`,
    `- Needs-you: ${s.needsYou}${reasons.length ? ` (${reasons.map(([r, n]) => `${r} ${n}`).join(', ')})` : ''}${listTickets(s.tickets.needsYou)}`,
  ];
  if (s.tickets.drift.length) lines.push(`- Drift: ${s.tickets.drift.length}${listTickets(s.tickets.drift)}`);
  if (s.layaFallbacks) lines.push(`- Laya fallbacks to the cloud model: ${s.layaFallbacks}`);
  if (s.driftReverts) lines.push(`- Drift reverts: ${s.driftReverts}${listTickets(s.tickets.driftReverts)}`);
  return lines.slice(0, maxLines).map((l) => l.slice(0, MAX_LINE_LENGTH));
}
