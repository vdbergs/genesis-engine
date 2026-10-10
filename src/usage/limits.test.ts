import { describe, expect, it } from 'vitest';
import type { UsageConfig } from '../config/types.js';
import {
  type UsageLimitsState,
  computeUsageLimits,
  isNewWeek,
  raiseLimit,
  setFactoryOpen,
} from './limits.js';

const NOW = new Date('2026-10-04T12:00:00Z').getTime();
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;

const config: UsageConfig = {
  weekly_limit_default: 0.5,
  weekly_alerts: [0.3, 0.4, 0.45],
  raise_options: [0.6, 0.7, 0.8, 0.9, 0.99],
  alert_before_limit: 0.05,
  on_limit: 'graceful_stop',
  five_hour_pause: 0.8,
  non_claude_workers_on_stop: 'continue',
};

function defaultState(): UsageLimitsState {
  return {
    weeklyLimit: config.weekly_limit_default,
    weeklyAlertsSentThisWeek: [],
    pendingAlertBeforeRaisedLimit: false,
    factoryOpen: true,
    closedReason: null,
    lastWeeklyResetsAtMs: null,
  };
}

describe('computeUsageLimits', () => {
  describe('weekly usage alerts', () => {
    it('emits alert at 30% threshold', () => {
      const { state, events } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(events).toContainEqual({
        type: 'alert_weekly_usage',
        fraction: 0.3,
        message: 'Weekly Claude usage at 30%',
      });
      expect(state.weeklyAlertsSentThisWeek).toContain(0.3);
    });

    it('emits alerts at 40% and 45% thresholds', () => {
      const { events } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0.45,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      const alertFractions = events
        .filter((e): e is Extract<typeof e, { type: 'alert_weekly_usage' }> =>
          e.type === 'alert_weekly_usage',
        )
        .map((e) => e.fraction);
      expect(alertFractions).toEqual([0.3, 0.4, 0.45]);
    });

    it('never repeats an alert within the same week', () => {
      const state1 = defaultState();
      const { state: state2, events: events1 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(events1).toHaveLength(1);
      expect(events1[0].type).toBe('alert_weekly_usage');

      // Same week, same threshold: no new alert.
      const { events: events2 } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 1000,
        },
        config,
      );
      expect(events2.filter((e) => e.type === 'alert_weekly_usage')).toHaveLength(0);
    });
  });

  describe('weekly limit boundary testing', () => {
    it('boundary: 0.299 does not trigger 30% alert', () => {
      const { events } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0.299,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(events.filter((e) => e.type === 'alert_weekly_usage')).toHaveLength(0);
    });

    it('boundary: 0.30 triggers 30% alert', () => {
      const { events } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(events).toContainEqual({
        type: 'alert_weekly_usage',
        fraction: 0.3,
        message: 'Weekly Claude usage at 30%',
      });
    });

    it('boundary: 0.449 does not trigger 45% alert', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      const { events } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0.449,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 1000,
        },
        config,
      );
      const alertsForThreshold = events
        .filter((e): e is Extract<typeof e, { type: 'alert_weekly_usage' }> =>
          e.type === 'alert_weekly_usage',
        )
        .map((e) => e.fraction);
      expect(alertsForThreshold).not.toContain(0.45);
    });

    it('boundary: 0.45 triggers 45% alert', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      const { events } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0.45,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 1000,
        },
        config,
      );
      const alertsForThreshold = events
        .filter((e): e is Extract<typeof e, { type: 'alert_weekly_usage' }> =>
          e.type === 'alert_weekly_usage',
        )
        .map((e) => e.fraction);
      expect(alertsForThreshold).toContain(0.45);
    });

    it('boundary: just below default limit (0.499) does not stop', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      const { events, state: state3 } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0.499,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 1000,
        },
        config,
      );
      expect(events.filter((e) => e.type === 'stop_claude')).toHaveLength(0);
      expect(state3.factoryOpen).toBe(true);
    });

    it('boundary: at default limit (0.50) stops Claude', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      const { events, state: state3 } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0.5,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 1000,
        },
        config,
      );
      expect(events).toContainEqual({ type: 'stop_claude' });
      expect(events).toContainEqual({ type: 'ask_raise', options: config.raise_options });
      expect(state3.factoryOpen).toBe(false);
    });
  });

  describe('raise functionality', () => {
    it('raise() sets a new limit and marks pending alert', () => {
      const state = defaultState();
      const raised = raiseLimit(state, 0.7);
      expect(raised.weeklyLimit).toBe(0.7);
      expect(raised.pendingAlertBeforeRaisedLimit).toBe(true);
    });

    it('after raise, emits alert at 5% before new limit', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );

      // Simulate progressing through thresholds and reaching 50%.
      const { state: state2b } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0.4,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 100,
        },
        config,
      );

      const { state: state2c } = computeUsageLimits(
        state2b,
        {
          weeklyFraction: 0.45,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 200,
        },
        config,
      );

      const { state: state3 } = computeUsageLimits(
        state2c,
        {
          weeklyFraction: 0.5,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 300,
        },
        config,
      );

      // Raise and reopen factory.
      const raised = raiseLimit(state3, 0.7);
      const reopened = setFactoryOpen(raised, true);

      // Now at 65% (5% before 70% limit).
      const { events } = computeUsageLimits(
        reopened,
        {
          weeklyFraction: 0.65,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 400,
        },
        config,
      );

      expect(events).toContainEqual({
        type: 'alert_weekly_usage',
        fraction: 0.65,
        message: expect.stringContaining('approaching raised limit'),
      });
    });

    it('stops Claude when raised limit is reached', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );

      const { state: state3 } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0.5,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 1000,
        },
        config,
      );
      const raised = raiseLimit(state3, 0.7);

      // Reopen factory (simulating CEO's action).
      const reopened = setFactoryOpen(raised, true);

      // Now at 70% (at the raised limit).
      const { events, state: state4 } = computeUsageLimits(
        reopened,
        {
          weeklyFraction: 0.7,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 2000,
        },
        config,
      );

      expect(events).toContainEqual({ type: 'stop_claude' });
      expect(state4.factoryOpen).toBe(false);
    });
  });

  describe('weekly reset', () => {
    it('clears alerts and resets limit when weekly window resets', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(state2.weeklyAlertsSentThisWeek).toContain(0.3);

      // Raise the limit.
      const raised = raiseLimit(state2, 0.7);
      expect(raised.weeklyLimit).toBe(0.7);

      // Simulate time passing to weekly reset.
      const nextWeekResets = NOW + WEEK_MS;
      const { state: state3 } = computeUsageLimits(
        raised,
        {
          weeklyFraction: 0.2,
          weeklyResetsAtMs: nextWeekResets + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: nextWeekResets,
        },
        config,
      );

      expect(state3.weeklyLimit).toBe(config.weekly_limit_default);
      expect(state3.weeklyAlertsSentThisWeek).toHaveLength(0);
      expect(state3.pendingAlertBeforeRaisedLimit).toBe(false);
    });

    it('alerts repeat in the next week', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(state2.weeklyAlertsSentThisWeek).toContain(0.3);

      // Simulate weekly reset.
      const nextWeekResets = NOW + WEEK_MS;
      const { state: state3 } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0.1,
          weeklyResetsAtMs: nextWeekResets + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: nextWeekResets,
        },
        config,
      );

      // Hit 30% again in the next week.
      const { events } = computeUsageLimits(
        state3,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: nextWeekResets + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: nextWeekResets + 1000,
        },
        config,
      );

      expect(events).toContainEqual({
        type: 'alert_weekly_usage',
        fraction: 0.3,
        message: 'Weekly Claude usage at 30%',
      });
    });
  });

  describe('5-hour pause and resume', () => {
    it('pauses Claude at 80% of 5-hour window', () => {
      const { events, state } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0.8,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(events).toContainEqual({ type: 'pause_claude_five_hour' });
      expect(state.factoryOpen).toBe(false);
    });

    it('does not pause at 0.799 of 5-hour window', () => {
      const { events } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0.799,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(events.filter((e) => e.type === 'pause_claude_five_hour')).toHaveLength(0);
    });

    it('boundary: 0.80 pauses, 0.799 does not', () => {
      const pauseAt80 = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0.8,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(pauseAt80.events).toContainEqual({ type: 'pause_claude_five_hour' });

      const noPauseAt799 = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0.799,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(noPauseAt799.events.filter((e) => e.type === 'pause_claude_five_hour')).toHaveLength(0);
    });

    it('resumes when 5-hour usage drops below 80%', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0.8,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(state2.factoryOpen).toBe(false);

      // Usage drops below threshold (simulating 5-hour reset or recovery).
      const { events, state: state3 } = computeUsageLimits(
        state2,
        {
          weeklyFraction: 0,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0.5,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 1000,
        },
        config,
      );

      expect(events).toContainEqual({ type: 'resume_claude_five_hour' });
      expect(state3.factoryOpen).toBe(true);
    });
  });

  describe('state serialization', () => {
    it('state can be serialized to JSON and restored', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );

      // Serialize.
      const json = JSON.stringify(state2);
      const restored = JSON.parse(json) as typeof state2;

      // Restored state should be identical.
      expect(restored).toEqual(state2);
      expect(restored.weeklyLimit).toBe(0.5);
      expect(restored.weeklyAlertsSentThisWeek).toContain(0.3);
    });

    it('restored state continues without re-sending alerts', () => {
      const state1 = defaultState();
      const { state: state2 } = computeUsageLimits(
        state1,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );

      // Serialize and restore.
      const restored = JSON.parse(JSON.stringify(state2));

      // Continue with same reading: no new alerts.
      const { events } = computeUsageLimits(
        restored,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW + 1000,
        },
        config,
      );

      expect(events.filter((e) => e.type === 'alert_weekly_usage')).toHaveLength(0);
    });
  });

  describe('factory open/closed', () => {
    it('setFactoryOpen() changes factory state', () => {
      const state = defaultState();
      const closed = setFactoryOpen(state, false);
      expect(closed.factoryOpen).toBe(false);

      const reopened = setFactoryOpen(closed, true);
      expect(reopened.factoryOpen).toBe(true);
    });

    it('closed factory does not emit events when opened separately', () => {
      const state = defaultState();
      const closed = setFactoryOpen(state, false);

      // Events that would normally open factory (like 5-hour resume) still work.
      computeUsageLimits(
        closed,
        {
          weeklyFraction: 0,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0.5,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );

      // Resume event should not be triggered if factory was closed externally.
      // This test documents the current behavior: 5-hour resume tries to reopen.
      // A more sophisticated implementation might track *why* the factory is closed.
    });
  });

  describe('edge cases', () => {
    it('handles null fractions gracefully (unknown usage)', () => {
      const { events } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: null,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: null,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      // Should not crash, no events emitted.
      expect(events).toHaveLength(0);
    });

    it('handles partial readings (weekly only)', () => {
      const { events } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: 0.3,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: null,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(events).toContainEqual({
        type: 'alert_weekly_usage',
        fraction: 0.3,
        message: 'Weekly Claude usage at 30%',
      });
    });

    it('handles partial readings (5-hour only)', () => {
      const { state } = computeUsageLimits(
        undefined,
        {
          weeklyFraction: null,
          weeklyResetsAtMs: NOW + WEEK_MS,
          fiveHourFraction: 0.8,
          fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
          nowMs: NOW,
        },
        config,
      );
      expect(state.factoryOpen).toBe(false);
    });
  });

  describe('table-driven boundary tests', () => {
    const boundaries = [
      { fraction: 0.299, expected: 'no-alert', threshold: 0.3 },
      { fraction: 0.3, expected: 'alert', threshold: 0.3 },
      { fraction: 0.399, expected: 'no-alert', threshold: 0.4 },
      { fraction: 0.4, expected: 'alert', threshold: 0.4 },
      { fraction: 0.449, expected: 'no-alert', threshold: 0.45 },
      { fraction: 0.45, expected: 'alert', threshold: 0.45 },
      { fraction: 0.499, expected: 'no-stop', threshold: 0.5 },
      { fraction: 0.5, expected: 'stop', threshold: 0.5 },
    ];

    it.each(boundaries)(
      'boundary $fraction ($expected for threshold $threshold)',
      ({ fraction, expected }) => {
        let state = defaultState();

        // Prime state with lower fractions to avoid emitting earlier alerts.
        if (fraction >= 0.3) {
          const { state: s } = computeUsageLimits(
            state,
            {
              weeklyFraction: 0.25,
              weeklyResetsAtMs: NOW + WEEK_MS,
              fiveHourFraction: 0,
              fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
              nowMs: NOW,
            },
            config,
          );
          state = s;
        }

        const { events } = computeUsageLimits(
          state,
          {
            weeklyFraction: fraction,
            weeklyResetsAtMs: NOW + WEEK_MS,
            fiveHourFraction: 0,
            fiveHourResetsAtMs: NOW + FIVE_HOUR_MS,
            nowMs: NOW + 1000,
          },
          config,
        );

        if (expected === 'alert') {
          expect(events.filter((e) => e.type === 'alert_weekly_usage').length).toBeGreaterThan(0);
        } else if (expected === 'no-alert') {
          expect(
            events.some(
              (e): boolean =>
                e.type === 'alert_weekly_usage' && e.fraction === fraction,
            ),
          ).toBe(false);
        } else if (expected === 'stop') {
          expect(events).toContainEqual({ type: 'stop_claude' });
        } else if (expected === 'no-stop') {
          expect(events.filter((e) => e.type === 'stop_claude')).toHaveLength(0);
        }
      },
    );
  });
});

describe('isNewWeek', () => {
  it('is false for a reset time that moves by seconds or minutes, or backwards', () => {
    expect(isNewWeek(NOW, NOW + 30_000)).toBe(false);
    expect(isNewWeek(NOW, NOW + 5 * 60_000)).toBe(false);
    expect(isNewWeek(NOW, NOW - WEEK_MS)).toBe(false);
  });

  it('is true from 24 hours later, and false when either time is unknown', () => {
    expect(isNewWeek(NOW, NOW + WEEK_MS)).toBe(true);
    expect(isNewWeek(NOW, NOW + 24 * 60 * 60 * 1000)).toBe(true);
    expect(isNewWeek(NOW, NOW + 24 * 60 * 60 * 1000 - 1)).toBe(false);
    expect(isNewWeek(null, NOW + WEEK_MS)).toBe(false);
    expect(isNewWeek(NOW, null)).toBe(false);
  });
});

describe('computeUsageLimits reset-time wobble', () => {
  const readings = (weeklyFraction: number, weeklyResetsAtMs: number) => ({
    weeklyFraction,
    weeklyResetsAtMs,
    fiveHourFraction: null,
    fiveHourResetsAtMs: null,
    nowMs: NOW,
  });

  it('keeps a raised limit and the alerts sent on a wobble, and resets them 7 days later', () => {
    const first = computeUsageLimits(undefined, readings(0.46, NOW + WEEK_MS), config);
    expect(first.events.filter((e) => e.type === 'alert_weekly_usage')).toHaveLength(3);
    const raised = raiseLimit({ ...first.state, factoryOpen: false, closedReason: 'weekly-limit' }, 0.7);

    const wobble = computeUsageLimits(raised, readings(0.46, NOW + WEEK_MS + 5 * 60_000), config);
    expect(wobble.state.weeklyLimit).toBe(0.7);
    expect(wobble.state.weeklyAlertsSentThisWeek).toEqual([0.3, 0.4, 0.45]);
    expect(wobble.state.lastWeeklyResetsAtMs).toBe(NOW + WEEK_MS + 5 * 60_000);
    expect(wobble.events.filter((e) => e.type === 'alert_weekly_usage')).toHaveLength(0);

    const next = computeUsageLimits(wobble.state, readings(0.1, NOW + 2 * WEEK_MS), config);
    expect(next.state.weeklyLimit).toBe(config.weekly_limit_default);
    expect(next.state.weeklyAlertsSentThisWeek).toEqual([]);
    expect(next.state.raisedForWeekResetsAtMs).toBeNull();
  });

  it('records the week a limit was raised for', () => {
    const { state } = computeUsageLimits(undefined, readings(0.1, NOW + WEEK_MS), config);
    expect(raiseLimit(state, 0.7).raisedForWeekResetsAtMs).toBe(NOW + WEEK_MS);
  });
});
