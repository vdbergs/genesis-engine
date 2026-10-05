/**
 * Notifier: one interface for CEO texts.
 *
 * Exports: Notifier interface, Notification types, and implementations.
 */

export {
  ConsoleNotifier,
} from './console.js';

export {
  FileNotifier,
  type FileNotifierOptions,
} from './file.js';

export {
  FakeNotifier,
} from './fake.js';

export {
  formatNotification,
  formatFiveHourPause,
  formatLimitReached,
  formatNeedsYou,
  formatProxyDown,
  formatUsageAlert,
  systemClock,
  type Clock,
} from './formatter.js';

export {
  type CeoProposalsNotification,
  type FiveHourPauseNotification,
  type LimitReachedNotification,
  type NeedsYouNotification,
  type Notification,
  type Notifier,
  type ProxyDownNotification,
  type UsageAlertNotification,
} from './types.js';
