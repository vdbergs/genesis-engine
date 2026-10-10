import type { UsageConfig } from '../config/types.js';
import type { UsageReadingsSource, UsageReading } from './readings.js';
import {
  type UsageLimitsState,
  computeUsageLimits,
  isNewWeek,
} from './limits.js';

/** Events emitted by the poller. */
export type PollerEvent =
  | { type: 'alert'; fraction: number; message: string }
  | { type: 'weekly_limit_reached' }
  | { type: 'five_hour_pause' }
  | { type: 'five_hour_resume' }
  | { type: 'weekly_reset' }
  | { type: 'readings_unavailable'; reason: NonNullable<UsageReading['reason']> };

/** Function signature for event listeners. */
export type PollerListener = (event: PollerEvent) => void;

export interface UsagePollerOptions {
  /** Source to read usage readings from. */
  source: UsageReadingsSource;
  /** Configuration including polling interval. */
  config: UsageConfig;
  /** Clock override for testing. Defaults to Date.now. */
  clock?: () => number;
  /** Timer override for testing. Defaults to setInterval. */
  timer?: (fn: () => void, intervalMs: number) => unknown;
  /** Timer clear override for testing. Defaults to clearInterval. */
  clearTimer?: (handle: unknown) => void;
  /** State restored from an earlier run, so a raised limit survives a restart within the week. */
  initialState?: UsageLimitsState;
  /** Called with the new state after every poll that computed one, for persisting it. */
  onState?: (state: UsageLimitsState) => void;
}

/**
 * Polls a UsageReadingsSource on an interval and feeds readings into the usage
 * limits state machine. Emits events for alerts, limit thresholds, and state
 * changes. Each event is emitted only once per window (except when the window
 * resets). Missing or stale readings emit readings_unavailable once per outage.
 */
export class UsagePoller {
  private readonly source: UsageReadingsSource;
  private readonly config: UsageConfig;
  private readonly clock: () => number;
  private readonly timer: (fn: () => void, intervalMs: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private readonly onState: ((state: UsageLimitsState) => void) | undefined;

  private state: UsageLimitsState | undefined;
  private timerHandle: unknown;
  private listeners: Set<PollerListener> = new Set();
  private readingsUnavailableEmitted = false;

  constructor(options: UsagePollerOptions) {
    this.source = options.source;
    this.config = options.config;
    this.clock = options.clock ?? Date.now;
    this.timer = options.timer ?? (setInterval as (fn: () => void, intervalMs: number) => unknown);
    this.clearTimer = options.clearTimer ?? ((handle: unknown) => clearInterval(handle as NodeJS.Timeout));
    this.state = options.initialState;
    this.onState = options.onState;
  }

  /**
   * Start polling for usage readings. Polls immediately, then again on the
   * configured interval. Polling runs until stop() is called.
   */
  async start(): Promise<void> {
    await this.poll();
    const intervalMs = this.config.polling_interval_ms ?? 60_000;
    this.timerHandle = this.timer(() => this.poll(), intervalMs);
  }

  /**
   * Stop polling. Any pending timers are cleared, but the current poll is not
   * interrupted.
   */
  stop(): void {
    if (this.timerHandle) {
      this.clearTimer(this.timerHandle);
      this.timerHandle = undefined;
    }
  }

  /**
   * Subscribe to poller events. Listeners are called synchronously when an
   * event is emitted. Multiple subscriptions are allowed.
   */
  listen(listener: PollerListener): void {
    this.listeners.add(listener);
  }

  /**
   * Unsubscribe a listener. Does nothing if the listener was not subscribed.
   */
  unlisten(listener: PollerListener): void {
    this.listeners.delete(listener);
  }

  /**
   * Perform one poll cycle: read the latest reading, feed it to the limits
   * engine, and emit any events. Called internally on the polling interval;
   * can be called manually for testing.
   */
  async poll(): Promise<void> {
    const reading = await this.source.read();
    const nowMs = this.clock();

    // Handle readings unavailable: emit once per outage, reset flag when available again.
    if (reading.status === 'unknown') {
      if (!this.readingsUnavailableEmitted) {
        this.readingsUnavailableEmitted = true;
        const reason = reading.reason ?? 'missing-file';
        this.emit({
          type: 'readings_unavailable',
          reason,
        });
      }
      return;
    }

    this.readingsUnavailableEmitted = false;

    // Detect weekly reset with the same rule as the limits engine: a new week, not any change.
    const weeklyReset = this.state
      ? isNewWeek(this.state.lastWeeklyResetsAtMs, reading.weeklyResetsAtMs)
      : false;

    // Compute new state and events.
    // Pass reset times through as nullable; the limits engine will skip reset detection when null.
    const { state: newState, events } = computeUsageLimits(
      this.state,
      {
        weeklyFraction: reading.weekly,
        weeklyResetsAtMs: reading.weeklyResetsAtMs,
        fiveHourFraction: reading.fiveHour,
        fiveHourResetsAtMs: reading.fiveHourResetsAtMs,
        nowMs,
      },
      this.config,
    );

    this.state = newState;
    this.onState?.(newState);

    // Emit weekly reset before other events.
    if (weeklyReset) {
      this.emit({ type: 'weekly_reset' });
    }

    // Transform and emit limits engine events.
    for (const event of events) {
      if (event.type === 'alert_weekly_usage') {
        this.emit({
          type: 'alert',
          fraction: event.fraction,
          message: event.message,
        });
      } else if (event.type === 'stop_claude') {
        this.emit({ type: 'weekly_limit_reached' });
      } else if (event.type === 'pause_claude_five_hour') {
        this.emit({ type: 'five_hour_pause' });
      } else if (event.type === 'resume_claude_five_hour') {
        this.emit({ type: 'five_hour_resume' });
      }
    }
  }

  private emit(event: PollerEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
