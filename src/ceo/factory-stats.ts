import type { Event } from '../events/types.js';

/** How far back the factory health section looks. */
export const FACTORY_HEALTH_WINDOW_MS = 7 * 86_400_000;
/** The most lines the section may take, heading included. */
export const FACTORY_HEALTH_MAX_LINES = 8;
const MAX_LINE_LENGTH = 200;
const MULTI_ROUND = 3;

export interface FactoryStats {
  rescues: number;
  multiRoundTickets: number;
  ciRedByCause: Record<string, number>;
  needsYou: number;
  layaFallbacks: number;
  driftReverts: number;
}

type EventSource = { readSince(sinceMs: number, untilMs?: number): Event[] };

/** Counts the last 7 days of events by category. Events outside the window are ignored. */
export function collectFactoryStats(eventLog: EventSource, now: number): FactoryStats {
  const since = now - FACTORY_HEALTH_WINDOW_MS;
  const rescued = new Set<string>();
  const rounds = new Map<string, number>();
  const stats: FactoryStats = { rescues: 0, multiRoundTickets: 0, ciRedByCause: {}, needsYou: 0, layaFallbacks: 0, driftReverts: 0 };
  for (const event of eventLog.readSince(since, now)) {
    if (event.timestamp < since || event.timestamp > now) continue;
    switch (event.kind) {
      case 'escalation':
        rescued.add(`${event.factory}#${event.issue}`);
        break;
      case 'run_progress': {
        const key = `${event.factory}#${event.issue}`;
        if (event.stage === 'worker_round') rounds.set(key, Math.max(rounds.get(key) ?? 0, event.round ?? 0));
        else if (event.stage === 'needs_you') stats.needsYou++;
        break;
      }
      case 'ci_red':
        stats.ciRedByCause[event.cause] = (stats.ciRedByCause[event.cause] ?? 0) + 1;
        if (event.cause === 'drift') stats.driftReverts++;
        break;
      case 'laya_fallback':
        if (event.phase === 'started') stats.layaFallbacks++;
        break;
      default:
        break;
    }
  }
  stats.rescues = rescued.size;
  stats.multiRoundTickets = [...rounds.values()].filter((r) => r >= MULTI_ROUND).length;
  return stats;
}

/** The "Factory health" section for the CEO prompt; empty when there is no history. */
export function factoryHealthLines(eventLog: EventSource, now: number, maxLines: number = FACTORY_HEALTH_MAX_LINES): string[] {
  const s = collectFactoryStats(eventLog, now);
  const causes = Object.entries(s.ciRedByCause).sort((a, b) => b[1] - a[1]);
  const redTotal = causes.reduce((n, [, c]) => n + c, 0);
  if (!s.rescues && !s.multiRoundTickets && !redTotal && !s.needsYou && !s.layaFallbacks) return [];
  const lines = [
    '## Factory health (last 7 days)',
    `- Rescues (tickets escalated): ${s.rescues}`,
    `- Tickets that needed ${MULTI_ROUND}+ rounds: ${s.multiRoundTickets}`,
    `- Red CI: ${redTotal}${causes.length ? ` (${causes.slice(0, 3).map(([c, n]) => `${c} ${n}`).join(', ')})` : ''}`,
    `- Needs-you: ${s.needsYou}`,
  ];
  if (s.layaFallbacks) lines.push(`- Laya fallbacks to the cloud model: ${s.layaFallbacks}`);
  if (s.driftReverts) lines.push(`- Drift reverts: ${s.driftReverts}`);
  return lines.slice(0, maxLines).map((l) => l.slice(0, MAX_LINE_LENGTH));
}
