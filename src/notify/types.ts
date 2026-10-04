/**
 * Notifier interface for sending CEO text notifications.
 *
 * One interface for CEO texts: usage alerts, limit questions, Needs you, and system events.
 * Notification types are sent to implementations (ConsoleNotifier, FileNotifier, FakeNotifier)
 * which handle output format.
 */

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
  issue: number;
  summary: string;
}

/** Headroom proxy is down. */
export interface ProxyDownNotification {
  type: 'proxy_down';
  detail: string;
}

/** Union of all notification types. */
export type Notification =
  | UsageAlertNotification
  | LimitReachedNotification
  | FiveHourPauseNotification
  | NeedsYouNotification
  | ProxyDownNotification;

/** Notifier interface: implementations send notifications to various outputs. */
export interface Notifier {
  send(message: Notification): Promise<void>;
}
