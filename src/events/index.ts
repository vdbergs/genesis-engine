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
import { dirname, join } from 'node:path';
import type { Event, ModelCallEvent, ReviewVerdictEvent } from './types.js';

export interface EventLogOptions {
  /** State directory where daily event files are stored. */
  stateDir: string;
  /** File name prefix (defaults to 'events'). */
  filenamePrefix?: string;
  /** Also append each recorded event, as a `{t, event}` line, to this file (for `genesis serve --replay`). */
  recordTo?: string;
}

export interface SummaryResult {
  /** Count of model calls per role and model. */
  callsPerRoleModel: Record<string, Record<string, number>>;
  /** Total tokens consumed per model. */
  tokensPerModel: Record<string, number>;
  /** How many unique issues reached each rung (by rung index). */
  issuesPerRung: Record<number, Set<number>>;
  /** Pass rate per rung (by rung index, 0–1). */
  passRatePerRung: Record<number, number>;
}

export class EventLog {
  private stateDir: string;
  private filenamePrefix: string;
  private recordTo?: string;

  constructor(options: EventLogOptions) {
    this.stateDir = options.stateDir;
    this.filenamePrefix = options.filenamePrefix ?? 'events';
    this.recordTo = options.recordTo;
  }

  /**
   * Record an event as a single JSON line in the file for the event's own day
   * (UTC, from its timestamp), so an event lands on the day it happened even
   * when it is written later. Creates the state directory and file if missing.
   */
  record(event: Event): void {
    const when = typeof event.timestamp === 'number' ? new Date(event.timestamp) : new Date();
    const dateStr = when.toISOString().split('T')[0]; // YYYY-MM-DD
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

    if (this.recordTo) {
      mkdirSync(dirname(this.recordTo), { recursive: true });
      appendFileSync(this.recordTo, `${JSON.stringify({ t: when.getTime(), event })}\n`, 'utf8');
    }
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
      passRatePerRung: {},
    };

    // Build set of dates to check (inclusive range)
    const fromDate = new Date(from);
    const toDate = new Date(to);
    const dates: string[] = [];
    for (let d = new Date(fromDate); d <= toDate; d.setDate(d.getDate() + 1)) {
      dates.push(d.toISOString().split('T')[0]);
    }

    // Track pass/fail counts per rung for rate calculation
    const passCountPerRung: Record<number, number> = {};
    const failCountPerRung: Record<number, number> = {};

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
          // Track unique issues per rung
          const toRung = event.toRung;
          const issueNum = event.issue;
          if (!summary.issuesPerRung[toRung]) {
            summary.issuesPerRung[toRung] = new Set<number>();
          }
          summary.issuesPerRung[toRung].add(issueNum);
        } else if (event.kind === 'review_verdict') {
          const verdictEvent = event as ReviewVerdictEvent;
          const rung = verdictEvent.rung;

          // Track pass/fail for rate calculation
          if (!passCountPerRung[rung]) {
            passCountPerRung[rung] = 0;
          }
          if (!failCountPerRung[rung]) {
            failCountPerRung[rung] = 0;
          }

          if (verdictEvent.pass) {
            passCountPerRung[rung]++;
          } else {
            failCountPerRung[rung]++;
          }
        }
      }
    }

    // Calculate pass rates per rung
    for (const rung in passCountPerRung) {
      const rungNum = parseInt(rung, 10);
      const pass = passCountPerRung[rungNum];
      const fail = failCountPerRung[rungNum] ?? 0;
      const total = pass + fail;
      summary.passRatePerRung[rungNum] = total > 0 ? pass / total : 0;
    }

    // Also include rungs with only failures
    for (const rung in failCountPerRung) {
      const rungNum = parseInt(rung, 10);
      if (!summary.passRatePerRung[rungNum]) {
        summary.passRatePerRung[rungNum] = 0;
      }
    }

    return summary;
  }

  /**
   * Get all events from today's file (for snapshot building).
   */
  getAll(): Event[] {
    const now = new Date();
    const dateStr = now.toISOString().split('T')[0]; // YYYY-MM-DD
    const filename = `${this.filenamePrefix}.${dateStr}.jsonl`;
    const filePath = join(this.stateDir, filename);

    const events: Event[] = [];

    try {
      const content = readFileSync(filePath, 'utf8');
      const lines = content.split('\n').filter((line) => line.trim().length > 0);
      for (const line of lines) {
        try {
          const event = JSON.parse(line) as Event;
          events.push(event);
        } catch {
          // Malformed line: skip with warning
          console.warn(`Skipped malformed event line in ${filePath}: ${line.substring(0, 100)}`);
        }
      }
    } catch (err) {
      // File doesn't exist yet, return empty
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }

    return events;
  }

  /**
   * Events with `sinceMs <= timestamp <= untilMs`, read from the daily files
   * of the UTC days in that range. Skips malformed lines with a warning.
   */
  readSince(sinceMs: number, untilMs: number = Date.now()): Event[] {
    const events: Event[] = [];
    const dayMs = 86_400_000;
    for (let day = Math.floor(sinceMs / dayMs) * dayMs; day <= untilMs; day += dayMs) {
      const dateStr = new Date(day).toISOString().split('T')[0];
      const filePath = join(this.stateDir, `${this.filenamePrefix}.${dateStr}.jsonl`);
      let content: string;
      try {
        content = readFileSync(filePath, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw err;
      }
      for (const line of content.split('\n').filter((l) => l.trim().length > 0)) {
        try {
          const event = JSON.parse(line) as Event;
          if (event.timestamp >= sinceMs && event.timestamp <= untilMs) events.push(event);
        } catch {
          console.warn(`Skipped malformed event line in ${filePath}: ${line.substring(0, 100)}`);
        }
      }
    }
    return events;
  }
}
