/**
 * Pure formatter: converts notifications to plain-text messages for CEO texts.
 */

import type {
  ApprovalNeededNotification,
  CeoNoticeNotification,
  CeoProposalsNotification,
  FiveHourPauseNotification,
  LimitReachedNotification,
  Notification,
  NeedsYouNotification,
  ProxyDownNotification,
  UsageAlertNotification,
} from './types.js';

/** Clock for time-based formatting; injected for testing. */
export interface Clock {
  now(): number;
  formatDate(epochMs: number): string;
}

/**
 * A time as the owner reads it: this PC's local time with its UTC offset,
 * e.g. "2026-10-08 18:52 (UTC+02:00)". Never bare UTC: the owner is two hours ahead of it.
 */
export function localStamp(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number): string => String(Math.abs(n)).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ` +
    `(UTC${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)})`
  );
}

/** Default clock: uses system time, shown as local time. */
export const systemClock: Clock = {
  now: () => Date.now(),
  formatDate: (epochMs) => localStamp(epochMs),
};

/** Format a usage alert: "Tuesday, 40% used". */
export function formatUsageAlert(msg: UsageAlertNotification): string {
  return `${msg.day}, ${msg.percent}% used`;
}

/** Format a limit reached message with options. */
export function formatLimitReached(msg: LimitReachedNotification): string {
  const optionsStr = msg.options.map((opt) => `${Math.round(opt * 100)}%`).join(', ');
  return `Limit reached at ${msg.percent}%. Raise to ${optionsStr} or stay closed?`;
}

/** Format a 5-hour pause message. */
export function formatFiveHourPause(msg: FiveHourPauseNotification): string {
  const resetDate = new Date(msg.resetsAt);
  const timeStr = resetDate.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });
  return `Claude paused: 5-hour window full. Resumes at ${timeStr} UTC.`;
}

/** Format a Needs You message. */
export function formatNeedsYou(msg: NeedsYouNotification): string {
  const subject = msg.issue === undefined ? 'Something' : `Issue #${msg.issue}`;
  return `${subject} at factory ${msg.factory} needs you [${msg.reason}]: ${msg.summary}`;
}

/** Format an approval request: who wants what, why, and how to answer. */
export function formatApprovalNeeded(msg: ApprovalNeededNotification): string {
  return `${msg.requestedBy} at ${msg.factory} wants to: ${msg.summary} (${msg.why}). Reply: genesis approvals approve|deny ${msg.requestId}`;
}

/** Format a proxy down message. */
export function formatProxyDown(msg: ProxyDownNotification): string {
  return `Headroom proxy down: ${msg.detail}`;
}

/** Format CEO proposals message. */
export function formatCeoProposals(msg: CeoProposalsNotification): string {
  const titleList = msg.titles.join(', ');
  return `CEO proposed ${msg.count} new issue${msg.count !== 1 ? 's' : ''}: ${titleList}`;
}

/** Format a CEO notice: its own words. */
export function formatCeoNotice(msg: CeoNoticeNotification): string {
  return msg.text;
}

/** Format any notification to plain-text. */
export function formatNotification(msg: Notification): string {
  switch (msg.type) {
    case 'usage_alert':
      return formatUsageAlert(msg);
    case 'limit_reached':
      return formatLimitReached(msg);
    case 'five_hour_pause':
      return formatFiveHourPause(msg);
    case 'needs_you':
      return formatNeedsYou(msg);
    case 'approval_needed':
      return formatApprovalNeeded(msg);
    case 'proxy_down':
      return formatProxyDown(msg);
    case 'ceo_proposals':
      return formatCeoProposals(msg);
    case 'ceo_notice':
      return formatCeoNotice(msg);
    case 'foreman_alert':
      return msg.text;
  }
}
