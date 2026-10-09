/**
 * Tests for notification formatter.
 *
 * Covers all notification types including weekday names and time formatting.
 */

import { describe, expect, it } from 'vitest';
import {
  formatFiveHourPause,
  formatLimitReached,
  formatNeedsYou,
  formatNotification,
  formatProxyDown,
  formatUsageAlert,
  localStamp,
  systemClock,
} from './formatter.js';
import type {
  FiveHourPauseNotification,
  LimitReachedNotification,
  NeedsYouNotification,
  ProxyDownNotification,
  UsageAlertNotification,
} from './types.js';

describe('formatter', () => {
  describe('formatUsageAlert', () => {
    it('formats usage alert with day and percent', () => {
      const msg: UsageAlertNotification = {
        type: 'usage_alert',
        day: 'Tuesday',
        percent: 40,
      };
      expect(formatUsageAlert(msg)).toBe('Tuesday, 40% used');
    });

    it('handles different weekdays', () => {
      const msg: UsageAlertNotification = {
        type: 'usage_alert',
        day: 'Monday',
        percent: 30,
      };
      expect(formatUsageAlert(msg)).toBe('Monday, 30% used');
    });

    it('handles different percentages', () => {
      const msg: UsageAlertNotification = {
        type: 'usage_alert',
        day: 'Friday',
        percent: 45,
      };
      expect(formatUsageAlert(msg)).toBe('Friday, 45% used');
    });
  });

  describe('formatLimitReached', () => {
    it('formats limit reached with options', () => {
      const msg: LimitReachedNotification = {
        type: 'limit_reached',
        percent: 50,
        options: [0.6, 0.7, 0.8, 0.9, 0.99],
      };
      expect(formatLimitReached(msg)).toBe(
        'Limit reached at 50%. Raise to 60%, 70%, 80%, 90%, 99% or stay closed?'
      );
    });

    it('handles single option', () => {
      const msg: LimitReachedNotification = {
        type: 'limit_reached',
        percent: 50,
        options: [0.6],
      };
      expect(formatLimitReached(msg)).toBe('Limit reached at 50%. Raise to 60% or stay closed?');
    });

    it('handles empty options', () => {
      const msg: LimitReachedNotification = {
        type: 'limit_reached',
        percent: 50,
        options: [],
      };
      expect(formatLimitReached(msg)).toBe('Limit reached at 50%. Raise to  or stay closed?');
    });
  });

  describe('formatFiveHourPause', () => {
    it('formats five hour pause with reset time', () => {
      const msg: FiveHourPauseNotification = {
        type: 'five_hour_pause',
        resetsAt: new Date('2026-10-04T14:30:00Z').getTime(),
      };
      const formatted = formatFiveHourPause(msg);
      expect(formatted).toContain('Claude paused: 5-hour window full');
      expect(formatted).toContain('Resumes at');
      expect(formatted).toContain('UTC');
    });
  });

  describe('formatNeedsYou', () => {
    it('formats needs you message', () => {
      const msg: NeedsYouNotification = {
        type: 'needs_you',
        reason: 'drift',
        factory: 'alpha',
        issue: 42,
        summary: 'Critical bug in auth flow',
      };
      expect(formatNeedsYou(msg)).toBe(
        'Issue #42 at factory alpha needs you [drift]: Critical bug in auth flow'
      );
    });

    it('handles different issue numbers', () => {
      const msg: NeedsYouNotification = {
        type: 'needs_you',
        reason: 'drift',
        factory: 'beta',
        issue: 123,
        summary: 'Test summary',
      };
      expect(formatNeedsYou(msg)).toBe('Issue #123 at factory beta needs you [drift]: Test summary');
    });
  });

  describe('formatProxyDown', () => {
    it('formats proxy down message', () => {
      const msg: ProxyDownNotification = {
        type: 'proxy_down',
        detail: 'Connection refused',
      };
      expect(formatProxyDown(msg)).toBe('Headroom proxy down: Connection refused');
    });

    it('handles different details', () => {
      const msg: ProxyDownNotification = {
        type: 'proxy_down',
        detail: 'Timeout after 30s',
      };
      expect(formatProxyDown(msg)).toBe('Headroom proxy down: Timeout after 30s');
    });
  });

  describe('formatNotification', () => {
    it('dispatches to correct formatter for usage_alert', () => {
      const msg: UsageAlertNotification = {
        type: 'usage_alert',
        day: 'Wednesday',
        percent: 35,
      };
      expect(formatNotification(msg)).toBe('Wednesday, 35% used');
    });

    it('dispatches to correct formatter for limit_reached', () => {
      const msg: LimitReachedNotification = {
        type: 'limit_reached',
        percent: 50,
        options: [0.6, 0.7],
      };
      expect(formatNotification(msg)).toBe(
        'Limit reached at 50%. Raise to 60%, 70% or stay closed?'
      );
    });

    it('dispatches to correct formatter for five_hour_pause', () => {
      const msg: FiveHourPauseNotification = {
        type: 'five_hour_pause',
        resetsAt: new Date('2026-10-04T16:45:00Z').getTime(),
      };
      const formatted = formatNotification(msg);
      expect(formatted).toContain('Claude paused');
    });

    it('dispatches to correct formatter for needs_you', () => {
      const msg: NeedsYouNotification = {
        type: 'needs_you',
        reason: 'drift',
        factory: 'gamma',
        issue: 99,
        summary: 'Complex refactor',
      };
      expect(formatNotification(msg)).toBe(
        'Issue #99 at factory gamma needs you [drift]: Complex refactor'
      );
    });

    it('dispatches to correct formatter for proxy_down', () => {
      const msg: ProxyDownNotification = {
        type: 'proxy_down',
        detail: 'Port 8787 in use',
      };
      expect(formatNotification(msg)).toBe('Headroom proxy down: Port 8787 in use');
    });
  });
});

describe('localStamp', () => {
  it('shows local wall-clock time with the UTC offset, never bare UTC', () => {
    const at = new Date(2026, 9, 8, 18, 52).getTime();
    const stamp = localStamp(at);
    expect(stamp.startsWith('2026-10-08 18:52 (UTC')).toBe(true);
    expect(stamp).toMatch(/\(UTC[+-]\d{2}:\d{2}\)$/);
    expect(systemClock.formatDate(at)).toBe(stamp);
  });
});
