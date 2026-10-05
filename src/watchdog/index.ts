/**
 * Stuck watchdog: cheap local "is this agent stuck?" check on long sessions.
 *
 * Cheap rule checks run first (no model call): same failing command 3+ times,
 * no file changes in K turns, or the same error repeated. If a rule fires,
 * skip the model call and return immediately. Otherwise, optionally call the
 * model (using the `chores` role via the provider registry).
 */

import type { ModelProvider } from '../providers/index.js';
import {
  type SessionSummary,
  type StuckReason,
  type WatchdogConfig,
  type WatchdogResult,
  WATCHDOG_CONFIG_DEFAULTS,
} from './types.js';

/**
 * Check for rule 1: same failing command 3+ times in a row.
 * Returns the stuck reason if found, otherwise undefined.
 */
function checkRepeatedCommand(turns: SessionSummary['turns']): boolean {
  if (turns.length < 3) {
    return false;
  }

  let lastCommand: string | undefined;
  let count = 0;

  for (let i = turns.length - 1; i >= 0; i--) {
    const command = turns[i].failedCommand;
    if (command === undefined) {
      break;
    }
    if (lastCommand === undefined || command === lastCommand) {
      lastCommand = command;
      count++;
    } else {
      break;
    }
  }

  return count >= 3;
}

/**
 * Check for rule 2: no file changes in K turns (looking at the last K turns).
 */
function checkNoFileChanges(turns: SessionSummary['turns'], threshold: number): boolean {
  const window = turns.slice(-threshold);
  if (window.length < threshold) {
    return false; // Not enough turns yet
  }
  return window.every((turn) => turn.filesChanged === undefined || turn.filesChanged.length === 0);
}

/**
 * Check for rule 3: same error repeated (appears at least N times in the window).
 */
function checkRepeatedError(turns: SessionSummary['turns'], threshold: number): boolean {
  const errors: string[] = [];
  for (const turn of turns) {
    if (turn.errorLine !== undefined && turn.errorLine.length > 0) {
      errors.push(turn.errorLine);
    }
  }

  if (errors.length < threshold) {
    return false;
  }

  const errorCounts = new Map<string, number>();
  for (const error of errors) {
    errorCounts.set(error, (errorCounts.get(error) ?? 0) + 1);
  }

  for (const count of errorCounts.values()) {
    if (count >= threshold) {
      return true;
    }
  }

  return false;
}

/**
 * Run all cheap (rule-based) checks. Returns the first matching reason
 * or undefined if no rule fires. Order: repeated command, repeated error,
 * then no file changes (from strongest to weakest signal).
 */
function runCheapChecks(summary: SessionSummary, config: Required<WatchdogConfig>): StuckReason | undefined {
  if (summary.turns.length === 0) {
    return undefined;
  }

  if (checkRepeatedCommand(summary.turns)) {
    return 'same_command_repeated';
  }

  if (checkRepeatedError(summary.turns, config.error_repeat_threshold)) {
    return 'same_error_repeated';
  }

  if (checkNoFileChanges(summary.turns, config.no_change_threshold)) {
    return 'no_file_changes';
  }

  return undefined;
}

/**
 * Ask the model (via the chores role) whether the agent appears stuck.
 * Returns undefined if the model response is unparseable.
 */
async function askModelIfStuck(
  summary: SessionSummary,
  provider: ModelProvider,
): Promise<StuckReason | undefined> {
  const recentTurns = summary.turns.slice(-5).map((turn) => {
    const parts: string[] = [];
    if (turn.failedCommand) {
      parts.push(`Failed: ${turn.failedCommand}`);
    }
    if (turn.errorLine) {
      parts.push(`Error: ${turn.errorLine}`);
    }
    if (turn.filesChanged && turn.filesChanged.length > 0) {
      parts.push(`Changed: ${turn.filesChanged.join(', ')}`);
    }
    return parts.length > 0 ? parts.join(' | ') : '(no activity)';
  });

  const prompt = `You are checking if an agent is stuck. Review the last 5 turns (most recent last):

${recentTurns.map((t, i) => `Turn ${summary.turnNumber - 5 + i + 1}: ${t}`).join('\n')}

Respond with ONLY: "stuck" or "not stuck" (no explanation).`;

  try {
    const response = await provider.complete({
      caller: 'watchdog',
      model: 'chores',
      prompt,
    });

    const text = response.text.toLowerCase().trim();
    // Check for "stuck" as a standalone word (not in "not stuck")
    if (text === 'stuck' || text.startsWith('stuck ')) {
      return 'model_assessment';
    }
    // If the model says not stuck or anything else, return undefined (no reason)
    console.warn(`watchdog: unparseable model response "${response.text}", treating as not stuck`);
    return undefined;
  } catch (error) {
    // On error, treat as unparseable and return undefined
    console.warn(`watchdog: model provider error: ${error instanceof Error ? error.message : String(error)}, treating as not stuck`);
    return undefined;
  }
}

/**
 * Check if an agent is stuck based on recent session activity.
 *
 * Runs cheap rule checks first (no model call). If a rule fires, returns
 * immediately with high confidence. Otherwise, optionally calls the model
 * (using the `chores` role). The result is advisory and does not change
 * the escalation ladder.
 *
 * @param summary Session summary with last N turns of activity
 * @param provider Provider registry for model calls (used for chores role)
 * @param config Optional watchdog configuration; uses defaults otherwise
 * @returns Advisory assessment and recommendation
 */
export async function checkStuck(
  summary: SessionSummary,
  provider?: ModelProvider,
  config?: WatchdogConfig,
): Promise<WatchdogResult> {
  const cfg = { ...WATCHDOG_CONFIG_DEFAULTS, ...config };

  // Run cheap checks first
  const cheapReason = runCheapChecks(summary, cfg);
  if (cheapReason !== undefined) {
    return {
      stuck: true,
      reason: cheapReason,
      confidence: 1.0, // Rule-based checks have full confidence
      recommendation: 'escalate',
    };
  }

  // If no model provider, stop here
  if (provider === undefined) {
    return {
      stuck: false,
      confidence: 1.0,
      recommendation: 'continue',
    };
  }

  // Ask the model
  const modelReason = await askModelIfStuck(summary, provider);
  if (modelReason !== undefined) {
    return {
      stuck: true,
      reason: modelReason,
      confidence: 0.6, // Model assessments have lower confidence than rules
      recommendation: 'nudge',
    };
  }

  return {
    stuck: false,
    confidence: 0.8,
    recommendation: 'continue',
  };
}

export type { SessionSummary, WatchdogConfig, WatchdogResult };
export { WATCHDOG_CONFIG_DEFAULTS };
