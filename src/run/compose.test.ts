import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { GenesisConfig } from '../config/types.js';
import { buildRunLoop } from './compose.js';
import { FakeNotifier } from '../notify/fake.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
};

describe('buildRunLoop (compose)', () => {
  let stateDir: string;
  let fakeNotifier: FakeNotifier;

  beforeEach(() => {
    stateDir = join(tmpdir(), `genesis-test-${Date.now()}`);
    fakeNotifier = new FakeNotifier();
  });

  afterEach(() => {
    // cleanup is called by each test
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
    expect(result.cleanup).toBeDefined();

    await result.cleanup();
  });

  it('uses FakeGitHub when useRealGitHub is false', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    // FakeGitHub should not throw when called
    const issues = await result.runLoop['options'].github.listOpenIssues();
    expect(issues).toEqual([]);

    await result.cleanup();
  });

  it('factory initially open can start new work', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    // Factory should be open by default
    expect(result.runLoop['options'].canStartNewIssue('test-factory')).toBe(true);

    await result.cleanup();
  });

  it('Claude initially not paused', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    // Initially Claude is not paused
    expect(result.runLoop['options'].isClaudePaused()).toBe(false);

    await result.cleanup();
  });

  it('notifier is properly wired', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    // Notifier should be the one we passed in
    expect(result.notifier).toBe(fakeNotifier);
    // No notifications should have been sent yet
    expect(fakeNotifier.messages).toEqual([]);

    await result.cleanup();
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

    // Check that the RunLoop was created with the right maxConcurrent
    expect(result.runLoop['options'].maxConcurrent).toBe(5);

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

  it('cleanup completes without error', async () => {
    const result = await buildRunLoop({
      config: minimalConfig,
      factoryId: 'test-factory',
      stateDir,
      useRealGitHub: false,
      notifier: fakeNotifier,
    });

    await result.cleanup();

    // If we got here, cleanup worked
    expect(true).toBe(true);
  });
});
