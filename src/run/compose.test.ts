import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { GenesisConfig } from '../config/types.js';
import { archiveAfterMs, buildRunLoop, claimTimeoutMs } from './compose.js';
import { FakeNotifier } from '../notify/fake.js';
import { readRecording } from '../replay/index.js';
import { GreyboxSignoffStore } from '../greybox/index.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';

// Minimal valid config for testing
const minimalConfig: GenesisConfig = {
  limits: {
    claude_max_effort: 'medium',
  },
  caps: {
    max_concurrent_claude_sessions: 1,
  },
  compression: {
    proxy: 'http://127.0.0.1:8787',
    route: 'all',
    output_shaper: false,
    on_proxy_down: 'restart_then_pause',
  },
  local: { ollama: 'http://127.0.0.1:11434' },
  models: {
    opus: { provider: 'claude', id: 'claude-opus-5-5' },
    sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' },
    haiku: { provider: 'claude', id: 'claude-haiku-4-5' },
    muse: { provider: 'opencode', id: 'muse-spark' },
    gemma: { provider: 'ollama', id: 'gemma' },
    qwen: { provider: 'ollama', id: 'qwen' },
    laya: { provider: 'local-systemone', id: 'laya' },
  },
  roles: {
    visual_app: { model: 'opus', effort: 'medium' },
    ceo_plan: { model: 'opus', effort: 'medium' },
    ceo_chat: { model: 'opus', effort: 'low' },
    dispatcher: { model: 'laya' },
    manager: { model: 'muse', effort: 'medium' },
    worker: { model: 'muse', effort: 'medium' },
    chores: { model: 'qwen' },
    small_edits: { model: 'gemma' },
    reviewer: { model: 'sonnet', effort: 'medium' },
    critic: { model: 'sonnet', effort: 'medium' },
    qa_report: { model: 'haiku' },
    summariser: { model: 'qwen' },
    chief_engineer: { model: 'opus', effort: 'medium' },
  },
  escalation: [
    { model: 'muse', effort: 'medium', max_rounds: 3 },
    { model: 'sonnet', effort: 'medium', max_rounds: 2 },
    { model: 'opus', effort: 'medium', max_rounds: 2 },
    'needs_you' as const,
  ],
  tiers: {
    bronze: { critic: { model: 'sonnet', effort: 'low' } },
    silver: { critic: { model: 'sonnet', effort: 'medium' } },
    gold: { critic: { model: 'opus', effort: 'medium' } },
  },
  usage: {
    weekly_limit_default: 0.5,
    weekly_alerts: [0.3, 0.4, 0.45],
    raise_options: [0.6, 0.7, 0.8, 0.9, 0.99],
    alert_before_limit: 0.05,
    on_limit: 'graceful_stop',
    five_hour_pause: 0.8,
    non_claude_workers_on_stop: 'continue',
    polling_interval_ms: 100,
  },
  context: {
    compact_at: 0.7,
    clear_on_issue_done: true,
  },
  dispatcher: {
    classifier: 'rules',
  },
  tools: {
    command_timeout_ms: 30000,
    allowed_commands: ['test', 'lint', 'typecheck', 'build'],
    max_output_bytes: 100000,
  },
};

describe('buildRunLoop (compose)', () => {
  let stateDir: string;
  let fakeNotifier: FakeNotifier;

  beforeEach(() => {
    stateDir = join(tmpdir(), `genesis-test-${Date.now()}-${Math.random()}`);
    fakeNotifier = new FakeNotifier();
  });

  afterEach(() => {
    // cleanup is called by each test
  });

  it('claimTimeoutMs defaults to 15 minutes and follows board.claim_timeout_minutes', () => {
    expect(claimTimeoutMs(minimalConfig)).toBe(900_000);
    expect(claimTimeoutMs({ ...minimalConfig, board: { claim_timeout_minutes: 5, archive_after_minutes: 120 } })).toBe(300_000);
  });

  it('archiveAfterMs defaults to 2 hours and follows board.archive_after_minutes', () => {
    expect(archiveAfterMs(minimalConfig)).toBe(7_200_000);
    expect(archiveAfterMs({ ...minimalConfig, board: { claim_timeout_minutes: 15, archive_after_minutes: 30 } })).toBe(1_800_000);
  });

  it('builds a RunLoop with all real components', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    expect(result.runLoop).toBeDefined();
    expect(result.poller).toBeDefined();
    expect(result.eventLog).toBeDefined();
    expect(result.notifier).toBe(fakeNotifier);
    expect(result.factoryStore).toBeDefined();
    expect(result.cleanup).toBeDefined();

    await result.cleanup();
  });

  it('wires an injected health check into the run loop; fake runs have none by default', async () => {
    const healthCheck = async () => true;
    const wired = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
      healthCheck,
    });
    expect(wired.runLoop['options'].healthCheck).toBe(healthCheck);
    await wired.cleanup();

    const plain = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir: `${stateDir}-2`,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });
    expect(plain.runLoop['options'].healthCheck).toBeUndefined();
    await plain.cleanup();
  });

  it('closed factory blocks canStartNewIssue', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    // Initially factory is open
    expect(result.runLoop['options'].canStartNewIssue('test-factory')).toBe(true);

    // Close the factory
    await result.factoryStore.close('test-factory', 'test reason');

    // After closing, canStartNewIssue should return false
    expect(result.runLoop['options'].canStartNewIssue('test-factory')).toBe(false);

    await result.cleanup();
  });

  it('factory open/close events are logged', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    // Close the factory - should log event
    await result.factoryStore.close('test-factory', 'test reason');

    // Open the factory - should log event
    await result.factoryStore.open('test-factory');

    // Check that events were written to the event log file
    const dateStr = new Date().toISOString().split('T')[0];
    const eventFile = join(stateDir, `events.${dateStr}.jsonl`);

    // Give it a moment for the file to be written
    await new Promise((r) => setTimeout(r, 100));

    const fileExists = existsSync(eventFile);
    expect(fileExists).toBe(true);

    if (fileExists) {
      const content = readFileSync(eventFile, 'utf8');
      const lines = content.trim().split('\n');
      // Should have at least 2 lines (close and open events)
      expect(lines.length).toBeGreaterThanOrEqual(2);
      // Each line should be a factory_open_close event
      lines.forEach((line) => {
        const event = JSON.parse(line);
        expect(event.kind).toBe('factory_open_close');
        expect(['open', 'close']).toContain(event.event);
      });
    }

    await result.cleanup();
  });

  it('records every event, with its time, to the recordTo file', async () => {
    const recordTo = join(stateDir, 'recordings', 'session.jsonl');
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
      recordTo,
    });

    await result.factoryStore.close('test-factory', 'test reason');

    const recorded = readRecording(recordTo);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].t).toBe(recorded[0].event.timestamp);
    expect(recorded[0].event).toMatchObject({ kind: 'factory_open_close', event: 'close' });

    await result.cleanup();
  });

  it('paused usage state blocks work and resume unblocks', async () => {
    mkdirSync(stateDir, { recursive: true });
    const usageFile = join(stateDir, 'usage.json');
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    // Initially Claude is not paused
    expect(result.runLoop['options'].isClaudePaused()).toBe(false);

    // Write usage file with 5-hour pause trigger (85% > 80% threshold)
    const now = Date.now();
    const fiveHourResetsAt = now + 5 * 60 * 60 * 1000;
    const pauseReading = {
      five_hour_used_percentage: 85,
      five_hour_resets_at: Math.floor(fiveHourResetsAt / 1000),
      weekly_used_percentage: 30,
      weekly_resets_at: Math.floor((now + 7 * 24 * 60 * 60 * 1000) / 1000),
      written_at: new Date().toISOString(),
    };
    writeFileSync(usageFile, JSON.stringify(pauseReading), 'utf8');

    // Poll to pick up the pause-triggering reading
    await result.poller.poll();

    // After poll with pause-triggering reading, isClaudePaused should be true
    expect(result.runLoop['options'].isClaudePaused()).toBe(true);

    // Write usage file with low 5-hour usage (resume)
    const resumeReading = {
      five_hour_used_percentage: 30,
      five_hour_resets_at: Math.floor((now + 4 * 60 * 60 * 1000) / 1000), // Different reset time = new window
      weekly_used_percentage: 30,
      weekly_resets_at: Math.floor((now + 7 * 24 * 60 * 60 * 1000) / 1000),
      written_at: new Date().toISOString(),
    };
    writeFileSync(usageFile, JSON.stringify(resumeReading), 'utf8');

    // Poll again
    await result.poller.poll();

    // isClaudePaused should now be false (new window, low usage)
    expect(result.runLoop['options'].isClaudePaused()).toBe(false);

    await result.cleanup();
  });

  it('single alert produces exactly one notification and one event log line', async () => {
    mkdirSync(stateDir, { recursive: true });
    const usageFile = join(stateDir, 'usage.json');

    // Create low usage reading BEFORE buildRunLoop so initial poll doesn't trigger alert
    // Use 29% to stay below the 0.30 threshold
    const lowReading = {
      weekly_used_percentage: 29,
      weekly_resets_at: Math.floor((Date.now() + 7 * 24 * 60 * 60 * 1000) / 1000),
      five_hour_used_percentage: 20,
      five_hour_resets_at: Math.floor((Date.now() + 5 * 60 * 60 * 1000) / 1000),
      written_at: new Date().toISOString(),
    };
    writeFileSync(usageFile, JSON.stringify(lowReading), 'utf8');

    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    // Baseline established after buildRunLoop's initial poll
    const notificationsBefore = fakeNotifier.messages.length;

    // Write alert-triggering reading (31%, which crosses only the 0.30 threshold in weekly_alerts: [0.30, 0.40, 0.45])
    const alertReading = {
      weekly_used_percentage: 31,
      weekly_resets_at: Math.floor((Date.now() + 7 * 24 * 60 * 60 * 1000) / 1000),
      five_hour_used_percentage: 20,
      five_hour_resets_at: Math.floor((Date.now() + 5 * 60 * 60 * 1000) / 1000),
      written_at: new Date().toISOString(),
    };
    writeFileSync(usageFile, JSON.stringify(alertReading), 'utf8');

    // Poll to trigger alert
    await result.poller.poll();

    // Should have exactly one new notification (the 30% threshold alert)
    const notificationsAfter = fakeNotifier.messages.length;
    expect(notificationsAfter - notificationsBefore).toBe(1);

    // Find the 30% (0.30 threshold) alert in the new notifications
    const alert30 = fakeNotifier.messages.slice(notificationsBefore).find(
      (msg) => msg.type === 'usage_alert' && msg.percent === 30,
    );
    expect(alert30).toBeDefined();
    expect(alert30).toEqual({
      type: 'usage_alert',
      day: expect.any(String),
      percent: 30,
    });

    // Check event log has exactly one matching alert line
    const dateStr = new Date().toISOString().split('T')[0];
    const eventFile = join(stateDir, `events.${dateStr}.jsonl`);

    await new Promise((r) => setTimeout(r, 100));

    const fileExists = existsSync(eventFile);
    if (fileExists) {
      const content = readFileSync(eventFile, 'utf8');
      const lines = content.trim().split('\n');
      const alertLines = lines.filter((line) => {
        try {
          const event = JSON.parse(line);
          return event.kind === 'poller_alert' && event.eventType === 'alert' && event.fraction === 0.3;
        } catch {
          return false;
        }
      });
      expect(alertLines.length).toBe(1);
    }

    await result.cleanup();
  });

  it('shutdown stops the poller', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    const stopSpy = vi.spyOn(result.poller, 'stop');

    await result.cleanup();

    expect(stopSpy).toHaveBeenCalled();
  });

  it('respects maxConcurrent from config', async () => {
    const configWithCaps = {
      ...minimalConfig,
      caps: {
        max_concurrent_claude_sessions: 5,
      },
    };

    const result = await buildRunLoop({
      config: configWithCaps,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    expect(result.runLoop['options'].maxConcurrent).toBe(5);

    await result.cleanup();
  });

  it('gives the run loop maxDrainMs from lunch.max_drain_minutes', async () => {
    const result = await buildRunLoop({
      config: { ...minimalConfig, lunch: { ...minimalConfig.lunch, max_drain_minutes: 30 } } as GenesisConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    expect(result.runLoop['options'].maxDrainMs).toBe(30 * 60_000);

    await result.cleanup();
  });

  it('defaults to 1 concurrent session when not specified', async () => {
    const configNoCaps = {
      ...minimalConfig,
      caps: undefined,
    };

    const result = await buildRunLoop({
      config: configNoCaps,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    expect(result.runLoop['options'].maxConcurrent).toBe(1);

    await result.cleanup();
  });

  it('runs one painterly ticket at a time after the greybox sign-off; greybox work still runs', async () => {
    const started: number[] = [];
    // Holds each issue until the loop stops, so a started issue stays in flight.
    const runner = {
      run: (issue: { number: number }, signal: AbortSignal) => {
        started.push(issue.number);
        return new Promise<'success'>((resolve) => signal.addEventListener('abort', () => resolve('success')));
      },
    };
    const result = await buildRunLoop({
      config: { ...minimalConfig, tracker: 'local', caps: { max_concurrent_claude_sessions: 3 } },
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: true,
      notifier: fakeNotifier,
      repoRoot: stateDir,
      runner,
      healthCheck: async () => true,
    });
    const board = result.board!;
    const first = board.addTicket({ title: 'Paint the HQ', labels: ['painterly'] });
    const second = board.addTicket({ title: 'Paint the plaza', labels: ['final-art'] });
    const greybox = board.addTicket({ title: 'Greybox the plaza', labels: ['greybox', 'painterly'] });

    // No sign-off yet: only the greybox ticket may start.
    await result.runLoop.tickOnce();
    await result.runLoop.tickOnce();
    expect(started).toEqual([greybox.number]);

    new GreyboxSignoffStore({ stateDir }).record('owner', '', new Date('2026-10-08T09:00:00.000Z'));
    await result.runLoop.tickOnce();
    await result.runLoop.tickOnce();
    const painterly = started.filter((n) => n === first.number || n === second.number);
    expect(painterly).toHaveLength(1);
    expect(result.runLoop.inFlight()).toHaveLength(2);

    await result.runLoop.stop();
    await result.cleanup();
  });

  it('cleanup completes without error', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    await result.cleanup();

    expect(true).toBe(true);
  });
});
