import type { UsageConfig } from '../config/types.js';

/** Input to the usage limits state machine. */
export interface UsageReadings {
  /** Weekly usage as fraction 0..1, or null if unknown. */
  weeklyFraction: number | null;
  /** Epoch ms when the weekly window resets, or null if unknown. */
  weeklyResetsAtMs: number | null;
  /** 5-hour usage as fraction 0..1, or null if unknown. */
  fiveHourFraction: number | null;
  /** Epoch ms when the 5-hour window resets, or null if unknown. */
  fiveHourResetsAtMs: number | null;
  /** Current time in epoch ms. */
  nowMs: number;
}

/** Serializable state of the usage limits engine. */
export interface UsageLimitsState {
  /** Current weekly limit as fraction 0..1. */
  weeklyLimit: number;
  /** Weekly alerts already sent this week (fractions). */
  weeklyAlertsSentThisWeek: number[];
  /** Whether a raised limit is waiting for an alert at alertBefore threshold. */
  pendingAlertBeforeRaisedLimit: boolean;
  /** Factory open/closed state: closed takes no new issues. */
  factoryOpen: boolean;
  /** Reason the factory was closed (if closed). null = open, 'five-hour' or 'weekly-limit'. */
  closedReason: null | 'five-hour' | 'weekly-limit';
  /** Epoch ms of the weekly reset time when state was last computed. Used to detect resets. */
  lastWeeklyResetsAtMs: number | null;
  /** Weekly reset time of the week a raised limit was raised for; null when the limit is the default. */
  raisedForWeekResetsAtMs?: number | null;
}

/** A reset time that moves less than this is noise in the reading, not a new week. */
export const NEW_WEEK_MIN_MS = 24 * 60 * 60 * 1000;

/** True only when the next reset time is later than the previous one by at least 24 hours. */
export function isNewWeek(prevMs: number | null, nextMs: number | null): boolean {
  return prevMs !== null && nextMs !== null && nextMs - prevMs >= NEW_WEEK_MIN_MS;
}

/** Events emitted by the usage limits engine. */
export type UsageLimitsEvent =
  | { type: 'alert_weekly_usage'; fraction: number; message: string }
  | { type: 'stop_claude' }
  | { type: 'ask_raise'; options: number[] }
  | { type: 'pause_claude_five_hour' }
  | { type: 'resume_claude_five_hour' }
  | { type: 'close_factory' }
  | { type: 'open_factory' };

/** Output of the state machine: updated state and events. */
export interface UsageLimitsOutput {
  state: UsageLimitsState;
  events: UsageLimitsEvent[];
}

/**
 * Pure state machine: takes readings and state, returns new state and events.
 * No timers or I/O; time is passed in. State can be serialised and restored.
 */
export function computeUsageLimits(
  prevState: UsageLimitsState | undefined,
  readings: UsageReadings,
  config: UsageConfig,
): UsageLimitsOutput {
  const events: UsageLimitsEvent[] = [];

  // Initialize state from previous or use defaults.
  let state: UsageLimitsState = prevState ?? {
    weeklyLimit: config.weekly_limit_default,
    weeklyAlertsSentThisWeek: [],
    pendingAlertBeforeRaisedLimit: false,
    factoryOpen: true,
    closedReason: null,
    lastWeeklyResetsAtMs: null,
  };

  // Check if weekly window has reset: compare the reset time from last computation.
  // A reset is detected when the reset time moves at least 24 hours later (new week started).
  // Smaller changes are noise in the reading and only update the stored time.
  if (prevState && isNewWeek(prevState.lastWeeklyResetsAtMs, readings.weeklyResetsAtMs)) {
    // Weekly window has changed (new week started).
    state = {
      ...state,
      weeklyLimit: config.weekly_limit_default,
      weeklyAlertsSentThisWeek: [],
      pendingAlertBeforeRaisedLimit: false,
      raisedForWeekResetsAtMs: null,
      factoryOpen: state.closedReason === 'weekly-limit' ? true : state.factoryOpen,
      closedReason: state.closedReason === 'weekly-limit' ? null : state.closedReason,
    };
  }

  // Track the current reset time for next computation, but only if it's non-null.
  // When reset time is unknown, keep the previous value to avoid false resets on every poll.
  if (readings.weeklyResetsAtMs !== null) {
    state = { ...state, lastWeeklyResetsAtMs: readings.weeklyResetsAtMs };
  }

  // Handle 5-hour pause and resume.
  if (
    readings.fiveHourFraction !== null &&
    readings.fiveHourFraction >= config.five_hour_pause
  ) {
    // Pause for 5-hour if not already closed for another reason.
    if (state.factoryOpen) {
      state = {
        ...state,
        factoryOpen: false,
        closedReason: 'five-hour',
      };
      events.push({ type: 'pause_claude_five_hour' });
    }
  } else if (state.closedReason === 'five-hour') {
    // Resume if we were paused for 5-hour and usage is now below threshold.
    state = {
      ...state,
      factoryOpen: true,
      closedReason: null,
    };
    events.push({ type: 'resume_claude_five_hour' });
  }

  // Handle weekly usage alerts and limits.
  if (readings.weeklyFraction !== null) {
    // Check if we're at or above the weekly limit.
    if (readings.weeklyFraction >= state.weeklyLimit) {
      // At limit: stop Claude and ask for raise.
      if (state.factoryOpen) {
        state = {
          ...state,
          factoryOpen: false,
          closedReason: 'weekly-limit',
        };
        events.push({ type: 'stop_claude' });
        events.push({ type: 'ask_raise', options: config.raise_options });
      }
    } else {
      // Below limit: check for alert thresholds.
      for (const alertThreshold of config.weekly_alerts) {
        if (
          readings.weeklyFraction >= alertThreshold &&
          !state.weeklyAlertsSentThisWeek.includes(alertThreshold)
        ) {
          state = {
            ...state,
            weeklyAlertsSentThisWeek: [...state.weeklyAlertsSentThisWeek, alertThreshold],
          };
          events.push({
            type: 'alert_weekly_usage',
            fraction: alertThreshold,
            message: `Weekly Claude usage at ${Math.round(alertThreshold * 100)}%`,
          });
        }
      }

      // Check for alert before a raised limit.
      if (
        state.pendingAlertBeforeRaisedLimit &&
        readings.weeklyFraction >= state.weeklyLimit - config.alert_before_limit
      ) {
        state = {
          ...state,
          pendingAlertBeforeRaisedLimit: false,
        };
        events.push({
          type: 'alert_weekly_usage',
          fraction: readings.weeklyFraction,
          message: `Weekly Claude usage approaching raised limit of ${Math.round(state.weeklyLimit * 100)}%`,
        });
      }
    }
  }

  return { state, events };
}

/**
 * Apply a raise to the current state.
 * Sets a new limit and marks a pending alert before the new limit.
 * Does not change the factory state; the consumer should reopen if desired.
 */
export function raiseLimit(
  state: UsageLimitsState,
  newLimit: number,
): UsageLimitsState {
  return {
    ...state,
    weeklyLimit: newLimit,
    pendingAlertBeforeRaisedLimit: true,
    raisedForWeekResetsAtMs: state.lastWeeklyResetsAtMs,
  };
}

/**
 * Set the factory open/closed state for manual control (e.g., admin close/reopen).
 */
export function setFactoryOpen(
  state: UsageLimitsState,
  open: boolean,
): UsageLimitsState {
  return {
    ...state,
    factoryOpen: open,
    closedReason: open ? null : state.closedReason ?? 'weekly-limit',
  };
}
