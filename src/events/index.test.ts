/**
 * Tests for EventLog: JSONL recording and summarization of events.
 *
 * Verifies append-only writes, daily file rotation, malformed line handling,
 * and summary aggregation across date ranges.
 */

import { readFileSync, rmSync, existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { EventLog } from './index.js';
import type { Event } from './types.js';

describe('EventLog', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(process.cwd(), `.test-events-${Date.now()}-${Math.random()}`);
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it('creates state directory if missing', () => {
    const log = new EventLog({ stateDir: tempDir });
    const now = Date.now();
    const event: Event = {
      kind: 'model_call',
      factory: 'test-factory',
      issue: 42,
      role: 'worker',
      model: 'muse',
      effort: 'medium',
      inputTokens: 1000,
      outputTokens: 500,
      durationMs: 1500,
      viaProxy: true,
      timestamp: now,
    };

    log.record(event);

    const dateStr = new Date(now).toISOString().split('T')[0];
    const filePath = join(tempDir, `events.${dateStr}.jsonl`);
    expect(existsSync(filePath)).toBe(true);
  });

  it('writes JSONL with one event per line', () => {
    const log = new EventLog({ stateDir: tempDir });
    const now = Date.now();
    const event1: Event = {
      kind: 'model_call',
      factory: 'alpha',
      issue: 10,
      role: 'worker',
      model: 'muse',
      effort: 'medium',
      inputTokens: 100,
      outputTokens: 50,
      durationMs: 500,
      viaProxy: true,
      timestamp: now,
    };
    const event2: Event = {
      kind: 'escalation',
      factory: 'alpha',
      issue: 10,
      fromRung: 0,
      toRung: 1,
      reason: 'max_rounds_exceeded',
      timestamp: now + 1000,
    };

    log.record(event1);
    log.record(event2);

    const dateStr = new Date(now).toISOString().split('T')[0];
    const filePath = join(tempDir, `events.${dateStr}.jsonl`);
    const content = readFileSync(filePath, 'utf8');
    const lines = content.split('\n').filter((l) => l.length > 0);

    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0])).toEqual(event1);
    expect(JSON.parse(lines[1])).toEqual(event2);
  });

  it('appends to daily file without overwriting', () => {
    const log = new EventLog({ stateDir: tempDir });
    const now = Date.now();

    const event1: Event = {
      kind: 'usage_event',
      factory: 'beta',
      provider: 'claude',
      tokens: 500,
      timestamp: now,
    };
    const event2: Event = {
      kind: 'usage_event',
      factory: 'beta',
      provider: 'muse',
      tokens: 300,
      timestamp: now + 100,
    };

    log.record(event1);
    log.record(event2);

    const dateStr = new Date(now).toISOString().split('T')[0];
    const filePath = join(tempDir, `events.${dateStr}.jsonl`);
    const content = readFileSync(filePath, 'utf8');
    const lines = content.split('\n').filter((l) => l.length > 0);

    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).tokens).toBe(500);
    expect(JSON.parse(lines[1]).tokens).toBe(300);
  });

  describe('summarize', () => {
    it('aggregates calls per role and model', () => {
      const log = new EventLog({ stateDir: tempDir });
      const baseDate = new Date('2026-10-04').getTime();

      const events: Event[] = [
        {
          kind: 'model_call',
          factory: 'test',
          issue: 1,
          role: 'worker',
          model: 'muse',
          effort: 'medium',
          inputTokens: 100,
          outputTokens: 50,
          durationMs: 500,
          viaProxy: true,
          timestamp: baseDate,
        },
        {
          kind: 'model_call',
          factory: 'test',
          issue: 2,
          role: 'worker',
          model: 'muse',
          effort: 'medium',
          inputTokens: 200,
          outputTokens: 100,
          durationMs: 1000,
          viaProxy: true,
          timestamp: baseDate + 1000,
        },
        {
          kind: 'model_call',
          factory: 'test',
          issue: 3,
          role: 'reviewer',
          model: 'sonnet',
          effort: 'medium',
          inputTokens: 300,
          outputTokens: 150,
          durationMs: 1500,
          viaProxy: true,
          timestamp: baseDate + 2000,
        },
      ];

      for (const event of events) {
        log.record(event);
      }

      const summary = log.summarize('2026-10-04', '2026-10-04');

      expect(summary.callsPerRoleModel).toEqual({
        worker: { muse: 2 },
        reviewer: { sonnet: 1 },
      });
    });

    it('totals tokens per model', () => {
      const log = new EventLog({ stateDir: tempDir });
      const baseDate = new Date('2026-10-04').getTime();

      const events: Event[] = [
        {
          kind: 'model_call',
          factory: 'test',
          issue: 1,
          role: 'worker',
          model: 'muse',
          effort: 'medium',
          inputTokens: 100,
          outputTokens: 50,
          durationMs: 500,
          viaProxy: true,
          timestamp: baseDate,
        },
        {
          kind: 'model_call',
          factory: 'test',
          issue: 2,
          role: 'worker',
          model: 'muse',
          effort: 'medium',
          inputTokens: 200,
          outputTokens: 100,
          durationMs: 1000,
          viaProxy: true,
          timestamp: baseDate + 1000,
        },
      ];

      for (const event of events) {
        log.record(event);
      }

      const summary = log.summarize('2026-10-04', '2026-10-04');

      // Total: (100 + 50) + (200 + 100) = 450
      expect(summary.tokensPerModel).toEqual({ muse: 450 });
    });

    it('counts issues per rung from escalation events', () => {
      const log = new EventLog({ stateDir: tempDir });
      const baseDate = new Date('2026-10-04').getTime();

      const events: Event[] = [
        {
          kind: 'escalation',
          factory: 'test',
          issue: 1,
          fromRung: 0,
          toRung: 1,
          reason: 'max_rounds_exceeded',
          timestamp: baseDate,
        },
        {
          kind: 'escalation',
          factory: 'test',
          issue: 1,
          fromRung: 1,
          toRung: 2,
          reason: 'max_rounds_exceeded',
          timestamp: baseDate + 1000,
        },
        {
          kind: 'escalation',
          factory: 'test',
          issue: 2,
          fromRung: 0,
          toRung: 1,
          reason: 'max_rounds_exceeded',
          timestamp: baseDate + 2000,
        },
      ];

      for (const event of events) {
        log.record(event);
      }

      const summary = log.summarize('2026-10-04', '2026-10-04');

      // Two escalations to rung 1, one to rung 2
      expect(summary.issuesPerRung).toEqual({ 1: 2, 2: 1 });
    });

    it('calculates pass rate per role', () => {
      const log = new EventLog({ stateDir: tempDir });
      const baseDate = new Date('2026-10-04').getTime();

      const events: Event[] = [
        {
          kind: 'review_verdict',
          factory: 'test',
          issue: 1,
          role: 'reviewer',
          pass: true,
          timestamp: baseDate,
        },
        {
          kind: 'review_verdict',
          factory: 'test',
          issue: 2,
          role: 'reviewer',
          pass: true,
          timestamp: baseDate + 1000,
        },
        {
          kind: 'review_verdict',
          factory: 'test',
          issue: 3,
          role: 'reviewer',
          pass: false,
          timestamp: baseDate + 2000,
        },
        {
          kind: 'review_verdict',
          factory: 'test',
          issue: 4,
          role: 'critic',
          pass: false,
          timestamp: baseDate + 3000,
        },
      ];

      for (const event of events) {
        log.record(event);
      }

      const summary = log.summarize('2026-10-04', '2026-10-04');

      expect(summary.passRatePerRole).toEqual({
        reviewer: 2 / 3, // 2 pass, 1 fail
        critic: 0, // 0 pass, 1 fail
      });
    });

    it('handles multi-day date ranges', () => {
      const log = new EventLog({ stateDir: tempDir });
      const date1 = new Date('2026-10-04').getTime();
      const date2 = new Date('2026-10-05').getTime();

      const events: Event[] = [
        {
          kind: 'model_call',
          factory: 'test',
          issue: 1,
          role: 'worker',
          model: 'muse',
          effort: 'medium',
          inputTokens: 100,
          outputTokens: 50,
          durationMs: 500,
          viaProxy: true,
          timestamp: date1,
        },
        {
          kind: 'model_call',
          factory: 'test',
          issue: 2,
          role: 'worker',
          model: 'muse',
          effort: 'medium',
          inputTokens: 200,
          outputTokens: 100,
          durationMs: 1000,
          viaProxy: true,
          timestamp: date2,
        },
      ];

      for (const event of events) {
        log.record(event);
      }

      const summary = log.summarize('2026-10-04', '2026-10-05');

      // Both events should be aggregated
      expect(summary.callsPerRoleModel).toEqual({ worker: { muse: 2 } });
      expect(summary.tokensPerModel).toEqual({ muse: 450 });
    });

    it('skips missing date files gracefully', () => {
      const log = new EventLog({ stateDir: tempDir });
      const date1 = new Date('2026-10-04').getTime();

      const event: Event = {
        kind: 'model_call',
        factory: 'test',
        issue: 1,
        role: 'worker',
        model: 'muse',
        effort: 'medium',
        inputTokens: 100,
        outputTokens: 50,
        durationMs: 500,
        viaProxy: true,
        timestamp: date1,
      };

      log.record(event);

      // Summarize over range that includes missing dates
      const summary = log.summarize('2026-10-03', '2026-10-05');

      expect(summary.callsPerRoleModel).toEqual({ worker: { muse: 1 } });
    });

    it('skips malformed JSON lines with a warning', () => {
      const log = new EventLog({ stateDir: tempDir });
      const baseDate = new Date('2026-10-04').getTime();

      const event: Event = {
        kind: 'model_call',
        factory: 'test',
        issue: 1,
        role: 'worker',
        model: 'muse',
        effort: 'medium',
        inputTokens: 100,
        outputTokens: 50,
        durationMs: 500,
        viaProxy: true,
        timestamp: baseDate,
      };

      log.record(event);

      // Manually append a malformed line
      const dateStr = new Date(baseDate).toISOString().split('T')[0];
      const filePath = join(tempDir, `events.${dateStr}.jsonl`);
      appendFileSync(filePath, 'not valid json at all\n');

      // Should skip the bad line and process the good one
      const consoleSpy = { warned: false };
      const originalWarn = console.warn;
      console.warn = () => {
        consoleSpy.warned = true;
      };

      const summary = log.summarize('2026-10-04', '2026-10-04');

      console.warn = originalWarn;

      expect(consoleSpy.warned).toBe(true);
      expect(summary.callsPerRoleModel).toEqual({ worker: { muse: 1 } });
    });

    it('handles empty date range', () => {
      const log = new EventLog({ stateDir: tempDir });

      // Summarize over range with no events
      const summary = log.summarize('2026-10-10', '2026-10-15');

      expect(summary.callsPerRoleModel).toEqual({});
      expect(summary.tokensPerModel).toEqual({});
      expect(summary.issuesPerRung).toEqual({});
      expect(summary.passRatePerRole).toEqual({});
    });

    it('records all event types without error', () => {
      const log = new EventLog({ stateDir: tempDir });
      const baseDate = new Date('2026-10-04').getTime();

      const events: Event[] = [
        {
          kind: 'model_call',
          factory: 'test',
          issue: 1,
          role: 'worker',
          model: 'muse',
          effort: 'medium',
          inputTokens: 100,
          outputTokens: 50,
          durationMs: 500,
          viaProxy: true,
          timestamp: baseDate,
        },
        {
          kind: 'escalation',
          factory: 'test',
          issue: 1,
          fromRung: 0,
          toRung: 1,
          reason: 'max_rounds_exceeded',
          timestamp: baseDate + 1000,
        },
        {
          kind: 'review_verdict',
          factory: 'test',
          issue: 1,
          role: 'reviewer',
          pass: true,
          timestamp: baseDate + 2000,
        },
        {
          kind: 'usage_event',
          factory: 'test',
          provider: 'claude',
          tokens: 500,
          timestamp: baseDate + 3000,
        },
        {
          kind: 'factory_open_close',
          factory: 'test',
          event: 'open',
          timestamp: baseDate + 4000,
        },
        {
          kind: 'compaction',
          factory: 'test',
          issue: 1,
          model: 'muse',
          reason: 'context_full',
          timestamp: baseDate + 5000,
        },
      ];

      for (const event of events) {
        log.record(event);
      }

      const dateStr = new Date(baseDate).toISOString().split('T')[0];
      const filePath = join(tempDir, `events.${dateStr}.jsonl`);
      const content = readFileSync(filePath, 'utf8');
      const lines = content.split('\n').filter((l) => l.length > 0);

      expect(lines).toHaveLength(6);
      for (let i = 0; i < events.length; i++) {
        expect(JSON.parse(lines[i])).toEqual(events[i]);
      }
    });
  });

  it('uses custom filename prefix', () => {
    const log = new EventLog({ stateDir: tempDir, filenamePrefix: 'custom' });
    const baseDate = new Date('2026-10-04').getTime();

    const event: Event = {
      kind: 'model_call',
      factory: 'test',
      issue: 1,
      role: 'worker',
      model: 'muse',
      effort: 'medium',
      inputTokens: 100,
      outputTokens: 50,
      durationMs: 500,
      viaProxy: true,
      timestamp: baseDate,
    };

    log.record(event);

    const dateStr = new Date(baseDate).toISOString().split('T')[0];
    const filePath = join(tempDir, `custom.${dateStr}.jsonl`);
    const content = readFileSync(filePath, 'utf8');

    expect(JSON.parse(content.trim())).toEqual(event);
  });
});
