/**
 * Tests for EventsCommand: summary subcommand with text and JSON output.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { EventsCommand } from './events.js';
import { EventLog } from '../events/index.js';
import type { Event } from '../events/types.js';

describe('EventsCommand', () => {
  let tempDir: string;
  let command: EventsCommand;

  beforeEach(() => {
    tempDir = join(process.cwd(), `.test-events-cmd-${Date.now()}-${Math.random()}`);
    mkdirSync(tempDir, { recursive: true });
    command = new EventsCommand({ stateDir: tempDir });
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  describe('summary text output', () => {
    it('prints text summary when no --json flag', async () => {
      const baseDate = new Date('2026-10-04').getTime();
      const eventLog = new EventLog({ stateDir: tempDir });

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

      eventLog.record(event);

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['summary', '--since', '2026-10-04']);

      expect(exitCode).toBe(0);
      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');

      expect(output).toMatch(/Model Calls by Role and Model/);
      expect(output).toMatch(/worker.*muse.*1/);
      expect(output).toMatch(/Tokens per Model/);
      expect(output).toMatch(/muse.*150/);
    });

    it('handles empty log gracefully', async () => {
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['summary']);

      expect(exitCode).toBe(0);
      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');

      expect(output).toMatch(/no calls/);
      expect(output).toMatch(/no tokens/);
      expect(output).toMatch(/no escalations/);
      expect(output).toMatch(/no verdicts/);
    });

    it('shows escalations per rung', async () => {
      const baseDate = new Date('2026-10-04').getTime();
      const eventLog = new EventLog({ stateDir: tempDir });

      const events: Event[] = [
        {
          kind: 'escalation',
          factory: 'test',
          issue: 1,
          fromRung: 0,
          toRung: 1,
          reason: 'max_rounds',
          timestamp: baseDate,
        },
        {
          kind: 'escalation',
          factory: 'test',
          issue: 2,
          fromRung: 0,
          toRung: 1,
          reason: 'max_rounds',
          timestamp: baseDate + 1000,
        },
        {
          kind: 'escalation',
          factory: 'test',
          issue: 1,
          fromRung: 1,
          toRung: 2,
          reason: 'max_rounds',
          timestamp: baseDate + 2000,
        },
      ];

      for (const event of events) {
        eventLog.record(event);
      }

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await command.execute(['summary', '--since', '2026-10-04']);

      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');

      expect(output).toMatch(/rung 1.*2 issues/);
      expect(output).toMatch(/rung 2.*1 issue/);
    });

    it('shows pass rates by rung', async () => {
      const baseDate = new Date('2026-10-04').getTime();
      const eventLog = new EventLog({ stateDir: tempDir });

      const events: Event[] = [
        {
          kind: 'review_verdict',
          factory: 'test',
          issue: 1,
          role: 'reviewer',
          rung: 0,
          pass: true,
          timestamp: baseDate,
        },
        {
          kind: 'review_verdict',
          factory: 'test',
          issue: 2,
          role: 'reviewer',
          rung: 0,
          pass: false,
          timestamp: baseDate + 1000,
        },
      ];

      for (const event of events) {
        eventLog.record(event);
      }

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await command.execute(['summary', '--since', '2026-10-04']);

      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');

      expect(output).toMatch(/rung 0.*50%/);
    });
  });

  describe('summary JSON output', () => {
    it('prints JSON when --json flag is set', async () => {
      const baseDate = new Date('2026-10-04').getTime();
      const eventLog = new EventLog({ stateDir: tempDir });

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

      eventLog.record(event);

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['summary', '--since', '2026-10-04', '--json']);

      expect(exitCode).toBe(0);
      const calls = stdout.mock.calls.map((c) => c[0]);
      const jsonStr = calls.join('');

      const parsed = JSON.parse(jsonStr);
      expect(parsed.callsPerRoleModel.worker.muse).toBe(1);
      expect(parsed.tokensPerModel.muse).toBe(150);
    });

    it('JSON output includes escalations as arrays', async () => {
      const baseDate = new Date('2026-10-04').getTime();
      const eventLog = new EventLog({ stateDir: tempDir });

      const events: Event[] = [
        {
          kind: 'escalation',
          factory: 'test',
          issue: 1,
          fromRung: 0,
          toRung: 1,
          reason: 'max_rounds',
          timestamp: baseDate,
        },
        {
          kind: 'escalation',
          factory: 'test',
          issue: 2,
          fromRung: 0,
          toRung: 1,
          reason: 'max_rounds',
          timestamp: baseDate + 1000,
        },
      ];

      for (const event of events) {
        eventLog.record(event);
      }

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await command.execute(['summary', '--since', '2026-10-04', '--json']);

      const calls = stdout.mock.calls.map((c) => c[0]);
      const jsonStr = calls.join('');

      const parsed = JSON.parse(jsonStr);
      expect(parsed.issuesPerRung['1']).toEqual([1, 2]);
    });
  });

  describe('date filtering with --since', () => {
    it('filters events by --since date', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });

      // Record two events; EventLog uses current date for file routing,
      // so both go to today's file. Test that summarize respects the date range.
      const now = Date.now();
      const event1: Event = {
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
        timestamp: now,
      };
      eventLog.record(event1);

      const event2: Event = {
        kind: 'model_call',
        factory: 'test',
        issue: 2,
        role: 'worker',
        model: 'muse',
        effort: 'medium',
        inputTokens: 200,
        outputTokens: 100,
        durationMs: 500,
        viaProxy: true,
        timestamp: now + 1000,
      };
      eventLog.record(event2);

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      // Since both events were recorded today, --since today will include both
      const today = new Date().toISOString().split('T')[0];
      await command.execute(['summary', '--since', today]);

      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');

      // Should include both events (450 tokens total: 100+50 + 200+100)
      expect(output).toMatch(/muse.*450/);
    });

    it('defaults to today when --since is omitted', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });

      const now = Date.now();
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
        timestamp: now,
      };
      eventLog.record(event);

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['summary']);

      expect(exitCode).toBe(0);
      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');
      expect(output).toMatch(/muse.*150/);
    });
  });

  describe('error handling', () => {
    it('errors on invalid date format for --since', async () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['summary', '--since', 'invalid-date']);

      expect(exitCode).toBe(2);
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining('invalid date format'),
      );
    });

    it('errors on unknown subcommand', async () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['invalid']);

      expect(exitCode).toBe(2);
      expect(stderr).toHaveBeenCalledWith('events: unknown subcommand\n');
    });
  });

  describe('audit-facts', () => {
    it('prints plan verdict totals and rejects per reason code', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const at = Date.now() - 60_000;
      const verdict = (session: string, v: 'approve' | 'reject', reason?: string): Event => ({
        kind: 'plan_verdict', factory: 'test', issue: 7, revision: 1, session, verdict: v, ...(reason && { reason }), timestamp: at,
      });
      eventLog.record(verdict('s1', 'reject', 'too_big'));
      eventLog.record(verdict('s2', 'reject', 'too_big'));
      eventLog.record(verdict('s3', 'reject', 'duplicate'));
      eventLog.record(verdict('s4', 'approve'));

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['audit-facts']);

      expect(exitCode).toBe(0);
      const output = stdout.mock.calls.map((c) => c[0]).join('');
      expect(output).toMatch(/Plan verdicts: 4 \(approve 1, reject 3, split 0\)/);
      expect(output).toMatch(/too_big 2, duplicate 1/);
    });

    it('refuses a badly formed --since', async () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      expect(await command.execute(['audit-facts', '--since', 'yesterday'])).toBe(2);
      expect(stderr).toHaveBeenCalled();
    });
  });
});
