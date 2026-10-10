import type { AlertLevel, WorldEvent } from '@world/types';
import { LAYA_ROLE_LABEL } from '../world/laya-desk';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** Usage fraction (0-1) as a whole percent, clamped to 0-100: "62%". */
export function formatPercent(fraction: number): string {
  if (!Number.isFinite(fraction)) return '0%';
  return `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
}

/** Time left as "2d 3h", "2h 15m", "12m 05s" or "45s". Zero or past shows "now". */
export function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'now';
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Wall-clock reset time in local time: "today 09:00", "tomorrow 00:30" or
 * "Thu 09:00". Days are counted by calendar date, so a reset just after
 * midnight is "tomorrow" even when it is only a few hours away.
 */
export function formatResetAt(resetsAtMs: number, nowMs: number): string {
  const reset = new Date(resetsAtMs);
  const dayGap = Math.round((startOfDay(reset) - startOfDay(new Date(nowMs))) / DAY);
  if (dayGap <= 0) return `today ${clock(reset)}`;
  if (dayGap === 1) return `tomorrow ${clock(reset)}`;
  return `${WEEKDAYS[reset.getDay()]} ${clock(reset)}`;
}

/** Tokens saved: "850", "42k", "1.3M". */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return '0';
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) {
    const k = tokens / 1000;
    return `${k < 10 ? Math.round(k * 10) / 10 : Math.round(k)}k`;
  }
  return `${Math.round(tokens / 100_000) / 10}M`;
}

/** Relative age of an event: "just now", "5m ago", "3h ago", "2d ago". */
export function formatRelativeTime(timestampMs: number, nowMs: number): string {
  const age = nowMs - timestampMs;
  if (!Number.isFinite(age) || age < 10_000) return 'just now';
  if (age < MINUTE) return `${Math.floor(age / 1000)}s ago`;
  if (age < HOUR) return `${Math.floor(age / MINUTE)}m ago`;
  if (age < DAY) return `${Math.floor(age / HOUR)}h ago`;
  return `${Math.floor(age / DAY)}d ago`;
}

/** Style-guide colour token for an alert level. */
export function alertColorVar(level: AlertLevel): string {
  return `var(--ge-gauge-${level})`;
}

/** Text label that pairs with the alert colour (never colour alone). */
export function alertLabel(level: AlertLevel): string {
  return { green: 'Healthy', amber: 'Heads up', red: 'Limit reached' }[level];
}

/** Short factory name from an id like "owner/repo", or the name map if known. */
export function factoryName(id: string, names: ReadonlyMap<string, string> = new Map()): string {
  return names.get(id) ?? id.split('/').pop() ?? id;
}

/** Icon glyph per event type; decorative, the text always carries the meaning. */
export function eventIcon(event: WorldEvent): string {
  switch (event.kind) {
    case 'issue_started':
      return '▶';
    case 'issue_finished':
      return '✔';
    case 'check_slot':
      return '▣';
    case 'proposal_rejected':
      return '♻';
    case 'laya_decision':
      return event.fallback ? '☁' : '◉';
    case 'audit':
      return '🔍';
    case 'drain_started':
      return '🚧';
    case 'drain_finished':
      return '🏁';
    case 'drain_stopped':
      return '🚧';
    case 'ticket_held':
      return '⏳';
    case 'ticket_released':
      return '🟢';
    case 'line_stalled':
      return '⏸';
    case 'line_resumed':
      return '▶';
    case 'headroom_outage_start':
      return '🔌';
    case 'headroom_outage_end':
      return '🔋';
    case 'escalation':
      return '⬆';
    case 'verdict':
      return event.pass ? '👍' : '👎';
    case 'compact':
      return '🗜';
    case 'clear':
      return '🧹';
    case 'usage_alert':
      return '⚠';
    case 'limit_reached':
      return '⛔';
    case 'factory_opened':
      return '🔓';
    case 'factory_closed':
      return '🔒';
    case 'summary':
      return '💬';
    case 'needs_you':
      return '❗';
    case 'proxy_down':
      return '🔌';
    case 'flight':
      return '✈';
  }
}

/** Factory an event belongs to, or "HQ" for events that are not about one. */
export function eventFactory(event: WorldEvent, names?: ReadonlyMap<string, string>): string {
  return 'factory' in event ? factoryName(event.factory, names) : 'HQ';
}

/** Longest issue title shown inline before it is cut with an ellipsis. */
const TITLE_MAX = 60;

/** `#165 Greybox: factory as a roofless cutaway…`, or `#165` when the title is unknown. */
export function issueRef(issue: number, titles?: Readonly<Record<string, string>>): string {
  const title = titles?.[String(issue)]?.trim();
  if (!title) return `#${issue}`;
  return `#${issue} ${title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title}`;
}

/** Readable sentence for an event, without the factory name or time. */
export function formatEventText(event: WorldEvent, titles?: Readonly<Record<string, string>>): string {
  const ref = (issue: number): string => issueRef(issue, titles);
  switch (event.kind) {
    case 'issue_started':
      return `Started issue ${ref(event.issue)}`;
    case 'issue_finished':
      return `Finished issue ${ref(event.issue)}`;
    case 'drain_started':
      return 'Lunch break: running tickets finish, nothing new starts';
    case 'drain_finished':
      return 'Back from lunch: restarting on the new build';
    case 'drain_stopped':
      return `Lunch break: stopped ${ref(event.ticket)} after ${event.minutes} minutes, its work is saved`;
    case 'ticket_held':
      return `Issue ${ref(event.ticket)} is waiting on files that ${ref(event.blocker)} is using`;
    case 'ticket_released':
      return `Issue ${ref(event.ticket)} is no longer waiting on files`;
    case 'line_stalled':
      return `Issue ${ref(event.ticket)} has stalled: no activity on its line`;
    case 'line_resumed':
      return `Issue ${ref(event.ticket)} is moving again`;
    case 'headroom_outage_start':
      return 'Headroom is down: cloud-bound work halts';
    case 'headroom_outage_end':
      return 'Headroom is back: cloud-bound work resumes';
    case 'escalation':
      return `Issue ${ref(event.issue)} moved up to rung ${event.rung}: ${event.reason}`;
    case 'verdict':
      return event.stage === 'plan'
        ? `plan reviewer ${event.pass ? 'approved' : 'rejected'} the plan for issue ${ref(event.issue)}`
        : `${event.role} ${event.pass ? 'passed' : 'rejected'} issue ${ref(event.issue)}`;
    case 'compact':
      return `Compacted context on issue ${ref(event.issue)}: ${event.reason}`;
    case 'clear':
      return `Cleared context on issue ${ref(event.issue)}`;
    case 'usage_alert':
      return event.message;
    case 'limit_reached':
      return 'Usage limit reached';
    case 'factory_opened':
      return 'Factory opened';
    case 'factory_closed':
      return `Factory closed: ${event.reason}`;
    case 'summary':
      return `${event.agentId}: ${event.text.replace(/issue #(\d+)/, (_m, n: string) => `issue ${ref(Number(n))}`)}`;
    case 'needs_you':
      return `Issue ${ref(event.issue)} needs you`;
    case 'proxy_down':
      return `Headroom proxy down: ${event.message}`;
    case 'check_slot': {
      const what = event.ticket === undefined ? "A flight's full check" : `The full check for issue ${ref(event.ticket)}`;
      return `${what} ${event.phase === 'queued' ? 'is waiting for a check bay' : event.phase === 'started' ? 'took a check bay' : 'left its check bay'}`;
    }
    case 'proposal_rejected':
      return `Rejected proposal "${event.title}": a box goes to the recycling yard`;
    case 'laya_decision':
      return `Laya ${event.fallback ? 'fell back to the cloud for' : 'decided'} ${LAYA_ROLE_LABEL[event.role]} on issue ${ref(event.issue)}`;
    case 'audit':
      return event.phase === 'started'
        ? 'Audit started: the auditor visits the busy lines'
        : event.phase === 'report_written'
          ? 'Audit report written: off to the performance review office'
          : 'Performance review done: handed to the CEO';
    case 'flight':
      if (event.status === 'shipped') return `Flight ${event.flight} took ${event.items} ticket${event.items === 1 ? '' : 's'} to GitHub`;
      if (event.status === 'grounded') return `Flight ${event.flight} grounded: the full check failed, nothing was pushed`;
      return `Flight ${event.flight}: nothing to ship`;
  }
}

/**
 * The events the feed lists. Check-bay events drive the test bays in the town and come three per
 * test run, so they would bury the feed; an event this page cannot word (a newer server) is left
 * out rather than shown as an empty row.
 */
export function feedEvents(events: readonly WorldEvent[], titles?: Readonly<Record<string, string>>): WorldEvent[] {
  return events.filter((e) => e.kind !== 'check_slot' && (formatEventText(e, titles) ?? '').trim() !== '');
}

/** Newest first, capped. Does not mutate the input. */
export function latestEvents(events: readonly WorldEvent[], cap = 200): WorldEvent[] {
  return [...events].sort((a, b) => b.timestamp - a.timestamp).slice(0, cap);
}
