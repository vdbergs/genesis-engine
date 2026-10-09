/**
 * Notifier interface for sending CEO text notifications.
 *
 * One interface for CEO texts: usage alerts, limit questions, Needs you, and system events.
 * Notification types are sent to implementations (ConsoleNotifier, FileNotifier, FakeNotifier)
 * which handle output format.
 */

import type { NeedsYouReason } from '../needs-you/reasons.js';

/** Usage alert with weekday and current usage percentage. */
export interface UsageAlertNotification {
  type: 'usage_alert';
  day: string;
  percent: number;
}

/** Limit reached: ask to raise to one of the options or stay closed. */
export interface LimitReachedNotification {
  type: 'limit_reached';
  percent: number;
  options: number[];
}

/** 5-hour pause guard triggered. */
export interface FiveHourPauseNotification {
  type: 'five_hour_pause';
  resetsAt: number;
}

/** Issue reached Needs you escalation. */
export interface NeedsYouNotification {
  type: 'needs_you';
  factory: string;
  /** Absent when the item is not tied to one issue. */
  issue?: number;
  summary: string;
  reason: NeedsYouReason;
}

/** An agent action needs the owner's approval. Answer with `genesis approvals`. */
export interface ApprovalNeededNotification {
  type: 'approval_needed';
  factory: string;
  requestId: string;
  requestedBy: string;
  /** The exact command or change, secrets redacted. */
  summary: string;
  why: string;
}

/** Headroom proxy is down. */
export interface ProxyDownNotification {
  type: 'proxy_down';
  detail: string;
}

/** CEO proposed new issues: count and titles. */
export interface CeoProposalsNotification {
  type: 'ceo_proposals';
  count: number;
  titles: string[];
}

/** The CEO tells the owner something in its own words, e.g. a lunch break announcement. */
export interface CeoNoticeNotification {
  type: 'ceo_notice';
  text: string;
}

/** The Foreman found tickets stuck: what each one is doing and why it counts as stuck. */
export interface ForemanAlertNotification {
  type: 'foreman_alert';
  text: string;
}

/** Union of all notification types. */
export type Notification =
  | UsageAlertNotification
  | LimitReachedNotification
  | FiveHourPauseNotification
  | NeedsYouNotification
  | ApprovalNeededNotification
  | ProxyDownNotification
  | CeoProposalsNotification
  | CeoNoticeNotification
  | ForemanAlertNotification;

/** Notifier interface: implementations send notifications to various outputs. */
export interface Notifier {
  send(message: Notification): Promise<void>;
}
