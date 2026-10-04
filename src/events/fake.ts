/**
 * FakeEventLog: in-memory event log for testing other modules.
 *
 * Stores events in memory without file I/O. Used by tests that need to
 * verify event recording without mocking the file system.
 */

import type { Event } from './types.js';
import type { SummaryResult } from './index.js';

export class FakeEventLog {
  private events: Event[] = [];

  /**
   * Record an event in memory (immediately, with current timestamp).
   */
  record(event: Event): void {
    this.events.push({
      ...event,
      timestamp: event.timestamp || Date.now(),
    });
  }

  /**
   * Get all recorded events.
   */
  getEvents(): Event[] {
    return [...this.events];
  }

  /**
   * Clear all recorded events.
   */
  clear(): void {
    this.events = [];
  }

  /**
   * Summarize recorded events (stub for testing: returns empty structure).
   * Real logic is tested on EventLog; this allows FakeEventLog to be
   * swapped in for tests that record events but don't need summarization.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  summarize(_from: string, _to: string): SummaryResult {
    return {
      callsPerRoleModel: {},
      tokensPerModel: {},
      issuesPerRung: {},
      passRatePerRole: {},
    };
  }
}
