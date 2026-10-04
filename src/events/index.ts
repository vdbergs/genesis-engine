/**
 * EventLog: append-only JSONL recording of model calls, escalations, verdicts,
 * usage, and factory lifecycle events.
 *
 * Writes one JSON line per event to a daily file in the state directory
 * (e.g., `events.2026-10-04.jsonl`). Daily rotation ensures the file can be
 * safely analyzed while events are still being recorded.
 *
 * The summarize() function aggregates events over a date range and returns
 * counts per role/model, total tokens, rung transitions, and pass rates.
 * A malformed line is skipped with a warning.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Event, ModelCallEvent, ReviewVerdictEvent } from './types.js';

export interface EventLogOptions {
  /** State directory where daily event files are stored. */
  stateDir: string;
  /** File name prefix (defaults to 'events'). */
  filenamePrefix?: string;
}

export interface SummaryResult {
  /** Count of model calls per role and model. */
  callsPerRoleModel: Record<string, Record<string, number>>;
  /** Total tokens consumed per model. */
  tokensPerModel: Record<string, number>;
  /** How many issues reached each rung (by rung index). */
  issuesPerRung: Record<number, number>;
  /** Pass rate per role (0–1). */
  passRatePerRole: Record<string, number>;
}

export class EventLog {
  private stateDir: string;
  private filenamePrefix: string;

  constructor(options: EventLogOptions) {
    this.stateDir = options.stateDir;
    this.filenamePrefix = options.filenamePrefix ?? 'events';
  }

  /**
   * Record an event as a single JSON line in today's file.
   * Creates the state directory and file if missing.
   */
  record(event: Event): void {
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0]; // YYYY-MM-DD
    const filename = `${this.filenamePrefix}.${dateStr}.jsonl`;
    const filePath = join(this.stateDir, filename);

    try {
      mkdirSync(this.stateDir, { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }

    const line = JSON.stringify(event);
    appendFileSync(filePath, `${line}\n`, 'utf8');
  }

  /**
   * Summarize events across daily files in a date range.
   * Returns counts, totals, and rates. Skips malformed lines with a warning.
   *
   * @param from start date (inclusive, YYYY-MM-DD format)
   * @param to end date (inclusive, YYYY-MM-DD format)
   */
  summarize(from: string, to: string): SummaryResult {
    const summary: SummaryResult = {
      callsPerRoleModel: {},
      tokensPerModel: {},
      issuesPerRung: {},
      passRatePerRole: {},
    };

    // Build set of dates to check (inclusive range)
    const fromDate = new Date(from);
    const toDate = new Date(to);
    const dates: string[] = [];
    for (let d = new Date(fromDate); d <= toDate; d.setDate(d.getDate() + 1)) {
      dates.push(d.toISOString().split('T')[0]);
    }

    // Track pass/fail counts per role for rate calculation
    const passCountPerRole: Record<string, number> = {};
    const failCountPerRole: Record<string, number> = {};

    // Read and parse events from each daily file
    for (const dateStr of dates) {
      const filename = `${this.filenamePrefix}.${dateStr}.jsonl`;
      const filePath = join(this.stateDir, filename);

      let content: string;
      try {
        content = readFileSync(filePath, 'utf8');
      } catch (err) {
        // File doesn't exist yet, skip
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        throw err;
      }

      const lines = content.split('\n').filter((line) => line.trim().length > 0);
      for (const line of lines) {
        let event: Event;
        try {
          event = JSON.parse(line);
        } catch {
          // Malformed line: skip with warning
          console.warn(`Skipped malformed event line in ${filePath}: ${line.substring(0, 100)}`);
          continue;
        }

        if (event.kind === 'model_call') {
          const callEvent = event as ModelCallEvent;
          const role = callEvent.role;
          const model = callEvent.model;

          // Track calls per role/model
          if (!summary.callsPerRoleModel[role]) {
            summary.callsPerRoleModel[role] = {};
          }
          summary.callsPerRoleModel[role][model] =
            (summary.callsPerRoleModel[role][model] ?? 0) + 1;

          // Track tokens per model
          const totalTokens = callEvent.inputTokens + callEvent.outputTokens;
          summary.tokensPerModel[model] = (summary.tokensPerModel[model] ?? 0) + totalTokens;
        } else if (event.kind === 'escalation') {
          // Track max rung reached per issue (we'll count unique max rungs)
          const toRung = event.toRung;
          summary.issuesPerRung[toRung] = (summary.issuesPerRung[toRung] ?? 0) + 1;
        } else if (event.kind === 'review_verdict') {
          const verdictEvent = event as ReviewVerdictEvent;
          const role = verdictEvent.role;

          // Track pass/fail for rate calculation
          if (!passCountPerRole[role]) {
            passCountPerRole[role] = 0;
          }
          if (!failCountPerRole[role]) {
            failCountPerRole[role] = 0;
          }

          if (verdictEvent.pass) {
            passCountPerRole[role]++;
          } else {
            failCountPerRole[role]++;
          }
        }
      }
    }

    // Calculate pass rates
    for (const role in passCountPerRole) {
      const pass = passCountPerRole[role];
      const fail = failCountPerRole[role] ?? 0;
      const total = pass + fail;
      summary.passRatePerRole[role] = total > 0 ? pass / total : 0;
    }

    // Also include roles with only failures
    for (const role in failCountPerRole) {
      if (!summary.passRatePerRole[role]) {
        summary.passRatePerRole[role] = 0;
      }
    }

    return summary;
  }
}
