/**
 * Audit facts: what the factory did in a period, counted from the staff database and the
 * event log. No model is involved. The period is [since, until): `since` is inclusive and
 * `until` exclusive, so an event on the edge belongs to exactly one audit.
 */

import type { Event } from '../events/types.js';
import { topNeedsYouReasons } from '../needs-you/reasons.js';
import type { StaffMember } from '../staff/index.js';

export type FailureReason = 'self_check' | 'timeout' | 'crash' | 'other';

export interface AuditFacts {
  since: number;
  until: number;
  sessions: {
    total: number;
    byRole: Record<string, number>;
    byStatus: Record<string, number>;
    /** Verdicts and other outcomes, as the sessions ended with them. */
    byOutcome: Record<string, number>;
    failed: number;
  };
  /** Worker rounds started in the period, and the tickets that took 3 or more of them. */
  rounds: { total: number; byTicket: Record<string, number>; multiRoundTickets: string[] };
  /** Time on task per role, over sessions that ended in the period. */
  timings: Record<string, { count: number; avgMs: number; maxMs: number }>;
  needsYou: { total: number; byReason: Record<string, number> };
  /** Plan reviewer verdicts: one event per plan_reviewer session that gave one. */
  planVerdicts: { total: number; approve: number; reject: number; split: number; rejectByReason: Record<string, number> };
  /** Turn-limit hits, grouped by ticket and role; tickets with 2 or more hits are repeated. */
  turnLimits: {
    total: number;
    groups: { ticket: string; role: string; hits: number; lastStep: string; turns: number[] }[];
    repeatedTickets: string[];
  };
  /** Failed sessions grouped by role and reason, and the time the failed sessions took. */
  failedSessions: {
    groups: { role: string; reason: FailureReason; count: number; tickets: string[] }[];
    retryMs: number;
  };
  ciRed: number;
  rescues: number;
  merged: number;
}

export interface AuditFactsSource {
  eventLog: { readSince(sinceMs: number, untilMs?: number): Event[] };
  staff?: { endedSince(since: number, until: number): StaffMember[] };
  since: number;
  until: number;
}

const MULTI_ROUND = 3;

const bump = (counts: Record<string, number>, key: string): void => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/** Why a session failed, read from the outcome text it ended with. */
export function classifyFailure(outcome: string | null): FailureReason {
  const text = (outcome ?? '').toLowerCase();
  if (/self.?check/.test(text)) return 'self_check';
  if (/time.?out|timed out|turn limit/.test(text)) return 'timeout';
  if (/crash|exception|error/.test(text)) return 'crash';
  return 'other';
}

export function gatherAuditFacts({ eventLog, staff, since, until }: AuditFactsSource): AuditFacts {
  const facts: AuditFacts = {
    since,
    until,
    sessions: { total: 0, byRole: {}, byStatus: {}, byOutcome: {}, failed: 0 },
    rounds: { total: 0, byTicket: {}, multiRoundTickets: [] },
    timings: {},
    needsYou: { total: 0, byReason: {} },
    planVerdicts: { total: 0, approve: 0, reject: 0, split: 0, rejectByReason: {} },
    turnLimits: { total: 0, groups: [], repeatedTickets: [] },
    failedSessions: { groups: [], retryMs: 0 },
    ciRed: 0,
    rescues: 0,
    merged: 0,
  };

  const durations: Record<string, number[]> = {};
  for (const s of staff?.endedSince(since, until) ?? []) {
    facts.sessions.total++;
    bump(facts.sessions.byRole, s.role);
    bump(facts.sessions.byStatus, s.status);
    if (s.outcome) bump(facts.sessions.byOutcome, s.outcome);
    if (s.status === 'failed') {
      facts.sessions.failed++;
      const reason = classifyFailure(s.outcome);
      let group = facts.failedSessions.groups.find((g) => g.role === s.role && g.reason === reason);
      if (!group) {
        group = { role: s.role, reason, count: 0, tickets: [] };
        facts.failedSessions.groups.push(group);
      }
      group.count++;
      if (!group.tickets.includes(`#${s.issue}`)) group.tickets.push(`#${s.issue}`);
      // "Sessions of failed rounds" is read as the failed sessions themselves.
      if (s.endedAt !== null) facts.failedSessions.retryMs += Math.max(0, s.endedAt - s.startedAt);
    }
    if (s.endedAt !== null) (durations[s.role] ??= []).push(Math.max(0, s.endedAt - s.startedAt));
  }
  for (const [role, list] of Object.entries(durations)) {
    facts.timings[role] = {
      count: list.length,
      avgMs: Math.round(list.reduce((a, b) => a + b, 0) / list.length),
      maxMs: Math.max(...list),
    };
  }

  const rescued = new Set<string>();
  for (const event of eventLog.readSince(since, until)) {
    if (event.timestamp < since || event.timestamp >= until) continue;
    switch (event.kind) {
      case 'run_progress':
        if (event.stage === 'worker_round') {
          facts.rounds.total++;
          bump(facts.rounds.byTicket, `#${event.issue}`);
        } else if (event.stage === 'needs_you') {
          facts.needsYou.total++;
          bump(facts.needsYou.byReason, event.reason ?? 'other');
        } else if (event.stage === 'merged') {
          facts.merged++;
        }
        break;
      case 'plan_verdict':
        facts.planVerdicts.total++;
        facts.planVerdicts[event.verdict]++;
        if (event.verdict === 'reject') bump(facts.planVerdicts.rejectByReason, event.reason ?? 'other');
        break;
      case 'ci_red':
        facts.ciRed++;
        break;
      case 'turn_limit': {
        facts.turnLimits.total++;
        const ticket = `#${event.issue}`;
        let group = facts.turnLimits.groups.find((g) => g.ticket === ticket && g.role === event.role);
        if (!group) {
          group = { ticket, role: event.role, hits: 0, lastStep: event.lastStep, turns: [] };
          facts.turnLimits.groups.push(group);
        }
        group.hits++;
        group.lastStep = event.lastStep;
        group.turns.push(event.turns);
        break;
      }
      case 'escalation':
        rescued.add(`${event.factory}#${event.issue}`);
        break;
      default:
        break;
    }
  }
  facts.rescues = rescued.size;
  const ticketNumber = (ticket: string): number => Number(ticket.slice(1));
  facts.turnLimits.groups.sort((a, b) => ticketNumber(a.ticket) - ticketNumber(b.ticket) || a.role.localeCompare(b.role));
  const hitsByTicket: Record<string, number> = {};
  for (const g of facts.turnLimits.groups) hitsByTicket[g.ticket] = (hitsByTicket[g.ticket] ?? 0) + g.hits;
  facts.turnLimits.repeatedTickets = Object.entries(hitsByTicket)
    .filter(([, n]) => n >= 2)
    .map(([ticket]) => ticket)
    .sort((a, b) => ticketNumber(a) - ticketNumber(b));
  for (const g of facts.failedSessions.groups) g.tickets.sort((a, b) => ticketNumber(a) - ticketNumber(b));
  facts.failedSessions.groups.sort((a, b) => a.role.localeCompare(b.role) || a.reason.localeCompare(b.reason));
  facts.rounds.multiRoundTickets = Object.entries(facts.rounds.byTicket)
    .filter(([, n]) => n >= MULTI_ROUND)
    .map(([ticket]) => ticket);
  return facts;
}

const counts = (c: Record<string, number>): string =>
  Object.entries(c)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ') || 'none';

/** Turn-limit hits as text lines, one per ticket and role; used in the prompt and the report. */
export function formatTurnLimits(t: AuditFacts['turnLimits']): string[] {
  if (t.total === 0) return ['Turn-limit hits: none'];
  return [
    `Turn-limit hits: ${t.total}`,
    ...t.groups.map(
      (g) =>
        `- ${g.ticket} ${g.role}: ${g.hits} ${g.hits === 1 ? 'hit' : 'hits'}${t.repeatedTickets.includes(g.ticket) ? ' (repeated)' : ''}, turns ${g.turns.join('/')}, last step ${g.lastStep}`,
    ),
  ];
}

/** Failed sessions as text lines, per role and reason with ticket numbers; used in the prompt and the report. */
export function formatFailedSessions(f: AuditFacts['failedSessions']): string[] {
  if (f.groups.length === 0) return ['Failed sessions: none'];
  const total = f.groups.reduce((n, g) => n + g.count, 0);
  return [
    `Failed sessions: ${total}`,
    ...f.groups.map((g) => `- ${g.role} / ${g.reason}: ${g.count} (${g.tickets.join(', ')})`),
    `Retry time: ${Math.round(f.retryMs / 1000)}s`,
  ];
}

/** The facts as plain text lines, for the auditor's prompt. */
export function formatAuditFacts(f: AuditFacts): string {
  const reasons = topNeedsYouReasons(f.needsYou.byReason, 5);
  const timings = Object.entries(f.timings).map(
    ([role, t]) => `${role}: ${t.count} sessions, avg ${Math.round(t.avgMs / 1000)}s, longest ${Math.round(t.maxMs / 1000)}s`,
  );
  return [
    `Period: ${new Date(f.since).toISOString()} to ${new Date(f.until).toISOString()}`,
    `Staff sessions ended: ${f.sessions.total} (failed ${f.sessions.failed})`,
    `- By role: ${counts(f.sessions.byRole)}`,
    `- By status: ${counts(f.sessions.byStatus)}`,
    `- By outcome: ${counts(f.sessions.byOutcome)}`,
    `Worker rounds: ${f.rounds.total}; tickets with ${MULTI_ROUND}+ rounds: ${f.rounds.multiRoundTickets.join(', ') || 'none'}`,
    `Needs-you: ${f.needsYou.total}${reasons.length ? ` (${reasons.map(([r, n]) => `${r} ${n}`).join(', ')})` : ''}`,
    `Plan verdicts: ${f.planVerdicts.total} (approve ${f.planVerdicts.approve}, reject ${f.planVerdicts.reject}, split ${f.planVerdicts.split}); rejects by reason: ${counts(f.planVerdicts.rejectByReason)}`,
    ...formatTurnLimits(f.turnLimits),
    ...formatFailedSessions(f.failedSessions),
    `Red CI: ${f.ciRed}; rescues: ${f.rescues}; merged: ${f.merged}`,
    `Timings: ${timings.join('; ') || 'none'}`,
  ].join('\n');
}
