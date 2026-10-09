/**
 * The Foreman: every few minutes it checks each ticket in progress and says what its agent is
 * doing, how long it has been at it, and whether it is moving, slow or stuck.
 *
 * On 2026-10-09 six tickets sat for two hours with nothing merging: every full check failed on
 * load timeouts, and workers spent their rounds on it. The staff board showed "Waiting for a test
 * slot" and "Running the full tests" all along, and nothing told the owner. The Foreman's report
 * is a session on the staff board (one line per ticket), and a ticket that becomes stuck sends the
 * owner a notice once. It is plain rules, no model call.
 */

import type { ForemanConfig, GenesisConfig } from '../config/types.js';
import type { Notifier } from '../notify/index.js';
import type { StaffLog, StaffMember, StaffStarter } from '../staff/index.js';
import { coolingText } from '../board/owner.js';

export const FOREMAN_DEFAULTS: Required<ForemanConfig> = {
  interval_minutes: 10,
  round_limit_minutes: 60,
  slow_minutes: 45,
  stuck_minutes: 90,
  idle_minutes: 15,
  failed_checks: 3,
};

export function foremanConfig(config: GenesisConfig): Required<ForemanConfig> {
  return { ...FOREMAN_DEFAULTS, ...config.foreman };
}

export type ForemanStatus = 'ok' | 'slow' | 'stuck';

/** One ticket in the Foreman's report. */
export interface ForemanTicket {
  issue: number;
  title: string;
  /** The step: the agent's role ("worker", "checks", …), or "none" when no agent is on it. */
  role: string;
  model: string;
  round: number;
  status: ForemanStatus;
  /** Minutes in this step (since the agent started). */
  minutes: number;
  /** Minutes since the agent last did anything. */
  idleMinutes: number;
  /** What it did last. */
  last: string;
  /** Why it is slow or stuck. */
  reason?: string;
}

/** A ticket the board shows in progress, whether or not an agent is on it. */
export interface ActiveTicket {
  number: number;
  title: string;
}

export interface ForemanCheckInput {
  /** Agents working now (the staff board). */
  working: StaffMember[];
  /** Tickets the board shows in a working stage (planning to merging). */
  active: ActiveTicket[];
  /** How many times this session's full check failed. */
  failedChecks: (member: StaffMember) => number;
  /** When the ticket's last agent session ended (undefined: none). */
  lastEndedAt: (issue: number) => number | undefined;
  /** Tickets held back by a failure cooldown (undefined: none). */
  cooling?: CoolingTicket[];
  now: number;
  config: Required<ForemanConfig>;
}

/** A ticket held back after a failure until `until` (epoch ms). */
export interface CoolingTicket {
  number: number;
  title: string;
  until: number;
}

const MINUTE = 60_000;

/** A line that means the agent is waiting on a long, silent step (a slot or a test run). */
function inLongStep(member: StaffMember): boolean {
  return member.role === 'checks' || /^(Waiting (for a test slot|to run the tests alone)|Running the full tests)/.test(member.lastLine ?? '');
}

/** Check every ticket in progress: what it is doing and whether it is moving. Pure, for tests. */
export function foremanCheck(input: ForemanCheckInput): ForemanTicket[] {
  const { config, now } = input;
  const byIssue = new Map<number, StaffMember>();
  for (const member of input.working) {
    // Issue 0 is factory work (audits, this report), not a ticket.
    if (member.issue <= 0) continue;
    const current = byIssue.get(member.issue);
    if (!current || member.startedAt > current.startedAt) byIssue.set(member.issue, member);
  }

  const tickets: ForemanTicket[] = [];
  for (const member of byIssue.values()) {
    const minutes = Math.floor((now - member.startedAt) / MINUTE);
    const idleMinutes = Math.floor((now - member.lastActivityAt) / MINUTE);
    const idleLimit = config.idle_minutes * (inLongStep(member) ? 2 : 1);
    const failed = member.role === 'worker' ? input.failedChecks(member) : 0;
    let status: ForemanStatus = 'ok';
    let reason: string | undefined;
    if (failed >= config.failed_checks) {
      status = 'stuck';
      reason = `the full check failed ${failed} times this round`;
    } else if (idleMinutes >= idleLimit) {
      status = 'stuck';
      reason = `no activity for ${idleMinutes} min`;
    } else if (minutes >= config.stuck_minutes) {
      status = 'stuck';
      reason = `${minutes} min in this step`;
    } else if (minutes >= config.slow_minutes) {
      status = 'slow';
      reason = `${minutes} min in this step`;
    }
    tickets.push({
      issue: member.issue,
      title: member.title,
      role: member.role,
      model: member.model,
      round: member.round,
      status,
      minutes,
      idleMinutes,
      last: member.lastLine ?? '(nothing yet)',
      ...(reason && { reason }),
    });
  }

  // A ticket the board shows in progress with no agent on it for a while: nobody is moving it.
  for (const ticket of input.active) {
    if (byIssue.has(ticket.number)) continue;
    const endedAt = input.lastEndedAt(ticket.number);
    const idleMinutes = endedAt === undefined ? config.idle_minutes : Math.floor((now - endedAt) / MINUTE);
    if (idleMinutes < config.idle_minutes) continue;
    tickets.push({
      issue: ticket.number,
      title: ticket.title,
      role: 'none',
      model: '',
      round: 0,
      status: 'stuck',
      minutes: idleMinutes,
      idleMinutes,
      last: 'no agent is working on it',
      reason: `in progress on the board, but no agent has worked on it for ${idleMinutes} min`,
    });
  }
  // A ticket held back by a failure cooldown: say why it is not running.
  for (const ticket of input.cooling ?? []) {
    if (ticket.until <= now || byIssue.has(ticket.number)) continue;
    tickets.push({
      issue: ticket.number,
      title: ticket.title,
      role: 'cooling',
      model: '',
      round: 0,
      status: 'ok',
      minutes: 0,
      idleMinutes: 0,
      last: coolingText(ticket.until),
    });
  }
  return tickets.sort((a, b) => a.issue - b.issue);
}

const STATUS_WORD: Record<ForemanStatus, string> = { ok: 'OK', slow: 'SLOW', stuck: 'STUCK' };

/** "#390 worker r2 (opus), 34 min in step, active 1 min ago: Running the full tests. OK" */
export function ticketLine(ticket: ForemanTicket): string {
  if (ticket.role === 'cooling') return `#${ticket.issue} ${ticket.last}`;
  const who = ticket.role === 'none' ? 'no agent' : `${ticket.role} r${ticket.round}${ticket.model ? ` (${ticket.model})` : ''}`;
  const when = ticket.idleMinutes === 0 ? 'active just now' : `active ${ticket.idleMinutes} min ago`;
  const last = ticket.last.split('\n')[0]!.slice(0, 140);
  const verdict = ticket.reason ? `${STATUS_WORD[ticket.status]}: ${ticket.reason}` : STATUS_WORD[ticket.status];
  return `#${ticket.issue} ${who}, ${ticket.minutes} min in step, ${when}: ${last}. ${verdict}`;
}

/** "6 tickets: 4 moving, 1 slow, 1 stuck" */
export function summaryText(tickets: ForemanTicket[]): string {
  if (tickets.length === 0) return 'No tickets in progress';
  const count = (status: ForemanStatus): number => tickets.filter((t) => t.status === status).length;
  const parts = [`${count('ok')} moving`];
  if (count('slow') > 0) parts.push(`${count('slow')} slow`);
  if (count('stuck') > 0) parts.push(`${count('stuck')} stuck`);
  return `${tickets.length} ticket${tickets.length === 1 ? '' : 's'}: ${parts.join(', ')}`;
}

export interface ForemanOptions {
  staff: StaffStarter & Pick<StaffLog, 'view' | 'failedChecks' | 'lastEndedAt'>;
  /** Tickets the board shows in a working stage. */
  activeTickets: () => Promise<ActiveTicket[]>;
  /** Tickets held back by a failure cooldown. */
  coolingTickets?: () => Promise<CoolingTicket[]>;
  notifier?: Notifier;
  config: Required<ForemanConfig>;
  now?: () => number;
}

export interface Foreman {
  /** Check every ticket now: record the report on the staff board and notify about newly stuck ones. */
  check(): Promise<ForemanTicket[]>;
}

export function createForeman(options: ForemanOptions): Foreman {
  const now = options.now ?? Date.now;
  // Stuck tickets already reported, by ticket and step, so a notice is sent once per stuck step.
  let reported = new Set<string>();
  return {
    async check() {
      const at = now();
      const tickets = foremanCheck({
        working: options.staff.view().working,
        active: await options.activeTickets().catch(() => []),
        cooling: await (options.coolingTickets?.() ?? Promise.resolve([])).catch(() => []),
        failedChecks: (member) => options.staff.failedChecks(member.id),
        lastEndedAt: (issue) => options.staff.lastEndedAt(issue),
        now: at,
        config: options.config,
      });
      const summary = summaryText(tickets);
      const session = options.staff.start({ issue: 0, title: `Foreman check: ${summary}`, role: 'foreman', model: 'rules' });
      for (const ticket of tickets) session.line(ticket.status === 'ok' ? 'status' : 'verdict', ticketLine(ticket));
      if (tickets.length === 0) session.line('status', 'No tickets in progress');
      const stuck = tickets.filter((t) => t.status === 'stuck');
      session.end('done', summary);

      const keys = new Set(stuck.map((t) => `${t.issue}:${t.role}:${t.round}`));
      const fresh = stuck.filter((t) => !reported.has(`${t.issue}:${t.role}:${t.round}`));
      reported = keys;
      if (fresh.length > 0 && options.notifier) {
        const text = `Foreman: ${fresh.length === 1 ? 'a ticket is' : `${fresh.length} tickets are`} stuck (${summary}).\n${fresh.map(ticketLine).join('\n')}`;
        await options.notifier.send({ type: 'foreman_alert', text }).catch(() => undefined);
      }
      return tickets;
    },
  };
}
