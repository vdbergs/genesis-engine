/**
 * Watchdog types for detecting stuck agents on long sessions.
 *
 * The watchdog runs cheap rule checks first (no model call), then optionally
 * escalates to a model-backed analysis (using the `chores` role). It is
 * advisory: returns a recommendation but does not change the ladder.
 */

/** One tool call or error from a single turn. */
export interface TurnRecord {
  /** Tool or command name, if it failed (e.g., "git push", "npm test"). */
  failedCommand?: string;
  /** Error line, if one was logged. */
  errorLine?: string;
  /** Files touched in this turn. */
  filesChanged?: string[];
}

/** Session summary for the last N turns. */
export interface SessionSummary {
  /** Turn number (global counter). */
  turnNumber: number;
  /** Last N turns of tool calls, errors, and files touched. */
  turns: TurnRecord[];
}

/** Reason the watchdog flagged the agent as stuck. */
export type StuckReason =
  | 'same_command_repeated' // Same command failed 3+ times in a row
  | 'no_file_changes' // No file changes in K turns
  | 'same_error_repeated' // Same error repeated multiple times
  | 'model_assessment'; // Model called in via the chores role

/** Watchdog assessment of a session. */
export interface WatchdogResult {
  /** True if the agent appears stuck. */
  stuck: boolean;
  /** Why it's stuck, or undefined if not stuck. */
  reason?: StuckReason;
  /** Confidence (0-1) in the assessment. Rule-based: 1.0; model-based: lower. */
  confidence: number;
  /** Advisory recommendation: what to do next. */
  recommendation: 'continue' | 'nudge' | 'escalate';
}

/** Configuration for the watchdog. */
export interface WatchdogConfig {
  /** Number of turns to keep in the summary. */
  summary_window?: number;
  /** Number of turns without file changes before flagging as stuck. */
  no_change_threshold?: number;
  /** Number of repeated errors before flagging as stuck. */
  error_repeat_threshold?: number;
  /** After which turn to start checking (to let the agent warm up). */
  check_after_turn?: number;
  /** Check every M turns after check_after_turn. */
  check_interval?: number;
}

/** Defaults for watchdog configuration. */
export const WATCHDOG_CONFIG_DEFAULTS: Required<WatchdogConfig> = {
  summary_window: 10,
  no_change_threshold: 5,
  error_repeat_threshold: 3,
  check_after_turn: 5,
  check_interval: 10,
};
