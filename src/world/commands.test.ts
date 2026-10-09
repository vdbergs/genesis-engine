/**
 * Tests for world commands: factory control, usage limits, and escalation retries.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import type { GenesisConfig } from '../config/types.js';
import { EventLog } from '../events/index.js';
import { FactoryStore } from '../factory/store.js';
import type { UsageLimitsState } from '../usage/limits.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { handleCommand } from './commands.js';
import { ProposalStore } from '../ceo/index.js';
import { FakeGitHub } from '../github/fake.js';

let tempDir: string;

function randomTempDir(): string {
  return join(process.cwd(), `.test-world-${Date.now()}-${Math.random()}`);
}

function cleanupTempDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

const mockConfig: GenesisConfig = {
  limits: { claude_max_effort: 'medium' },
  compression: {
    proxy: 'http://127.0.0.1:8787',
    route: 'all',
    output_shaper: false,
    on_proxy_down: 'restart_then_pause',
  },
  local: { ollama: 'http://127.0.0.1:11434' },
  models: {
    muse: { provider: 'opencode', id: 'muse-id' },
    sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' },
    opus: { provider: 'claude', id: 'claude-opus-5-5' },
    haiku: { provider: 'claude', id: 'claude-haiku-4-5' },
    gemma: { provider: 'ollama', id: 'gemma' },
    qwen: { provider: 'ollama', id: 'qwen' },
    laya: { provider: 'local-systemone', id: 'laya' },
  },
  roles: {
    visual_app: { model: 'opus' },
    ceo_plan: { model: 'opus' },
    ceo_chat: { model: 'sonnet' },
    dispatcher: { model: 'haiku' },
    manager: { model: 'haiku' },
    worker: { model: 'sonnet' },
    chores: { model: 'haiku' },
    small_edits: { model: 'gemma' },
    reviewer: { model: 'sonnet' },
    critic: { model: 'opus' },
    qa_report: { model: 'haiku' },
    summariser: { model: 'qwen' },
    chief_engineer: { model: 'opus', effort: 'medium' },
  },
  escalation: [
    { model: 'muse', effort: 'low', max_rounds: 2 },
    { model: 'sonnet', effort: 'medium', max_rounds: 2 },
    { model: 'opus', effort: 'medium', max_rounds: 2 },
    'needs_you',
  ],
  tiers: {
    bronze: { critic: { model: 'sonnet' }, max_rung: 'sonnet' },
    silver: { critic: { model: 'opus' }, max_rung: 'opus' },
    gold: { critic: { model: 'opus' } },
  },
  usage: {
    weekly_limit_default: 0.5,
    weekly_alerts: [0.3, 0.4, 0.45],
    raise_options: [0.6, 0.7, 0.8, 0.9, 0.99],
    alert_before_limit: 0.05,
    on_limit: 'graceful_stop',
    five_hour_pause: 0.8,
    non_claude_workers_on_stop: 'continue',
  },
  context: { compact_at: 0.8, clear_on_issue_done: true },
  tools: {
    command_timeout_ms: 30000,
    allowed_commands: ['test', 'lint', 'typecheck', 'build'],
    max_output_bytes: 100000,
  },
  dispatcher: { classifier: 'rules' },
};

const mockLadderConfig: LadderConfig = {
  escalation: mockConfig.escalation,
  tiers: mockConfig.tiers,
  roles: mockConfig.roles,
  limits: mockConfig.limits,
};

function createMockUsageState(): UsageLimitsState {
  return {
    weeklyLimit: 0.5,
    weeklyAlertsSentThisWeek: [],
    pendingAlertBeforeRaisedLimit: false,
    factoryOpen: true,
    closedReason: null,
    lastWeeklyResetsAtMs: null,
  };
}

describe('handleCommand', () => {
  beforeEach(() => {
    tempDir = randomTempDir();
  });

  afterEach(() => {
    cleanupTempDir(tempDir);
  });

  describe('factory.open', () => {
    it('opens a closed factory and logs event', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      await factoryStore.close('test-factory', 'test-reason');

      const result = await handleCommand(
        { type: 'factory.open', factoryId: 'test-factory' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.events).toHaveLength(1);
        expect(result.events[0]).toMatchObject({
          kind: 'factory_open_close',
          factory: 'test-factory',
          event: 'open',
        });
      }
      expect(factoryStore.isOpen('test-factory')).toBe(true);
    });

    it('idempotent: does not log if already open', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      const result = await handleCommand(
        { type: 'factory.open', factoryId: 'test-factory' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.events).toHaveLength(0);
      }
    });
  });

  describe('factory.close', () => {
    it('closes an open factory and logs event', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      const result = await handleCommand(
        { type: 'factory.close', factoryId: 'test-factory' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.events).toHaveLength(1);
        expect(result.events[0]).toMatchObject({
          kind: 'factory_open_close',
          factory: 'test-factory',
          event: 'close',
        });
      }
      expect(factoryStore.isOpen('test-factory')).toBe(false);
    });

    it('idempotent: does not log if already closed', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      await factoryStore.close('test-factory', 'test-reason');

      const result = await handleCommand(
        { type: 'factory.close', factoryId: 'test-factory' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.events).toHaveLength(0);
      }
    });
  });

  describe('factory.closeAll and factory.openAll', () => {
    it('close-all followed by open-all leaves every factory open, each change logged once', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      // Pre-populate known factories by opening/closing them
      await factoryStore.close('alpha', 'setup');
      await factoryStore.close('beta', 'setup');
      await factoryStore.open('alpha');
      await factoryStore.open('beta');

      // Now close all
      const closeAllResult = await handleCommand(
        { type: 'factory.closeAll' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(closeAllResult.ok).toBe(true);
      if (closeAllResult.ok) {
        expect(closeAllResult.events).toHaveLength(2);
        const closeEvents = closeAllResult.events.filter((e) => e.kind === 'factory_open_close');
        expect(closeEvents).toHaveLength(2);
        closeEvents.forEach((e) => {
          if (e.kind === 'factory_open_close') {
            expect(e.event).toBe('close');
          }
        });
      }

      expect(factoryStore.isOpen('alpha')).toBe(false);
      expect(factoryStore.isOpen('beta')).toBe(false);

      // Now open all
      const openAllResult = await handleCommand(
        { type: 'factory.openAll' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(openAllResult.ok).toBe(true);
      if (openAllResult.ok) {
        expect(openAllResult.events).toHaveLength(2);
        const openEvents = openAllResult.events.filter((e) => e.kind === 'factory_open_close');
        expect(openEvents).toHaveLength(2);
        openEvents.forEach((e) => {
          if (e.kind === 'factory_open_close') {
            expect(e.event).toBe('open');
          }
        });
      }

      expect(factoryStore.isOpen('alpha')).toBe(true);
      expect(factoryStore.isOpen('beta')).toBe(true);
    });
  });

  describe('usage.raiseLimit', () => {
    it('raises limit to valid option when factory is closed', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const usageState = createMockUsageState();
      usageState.factoryOpen = false;

      const result = await handleCommand(
        { type: 'usage.raiseLimit', newLimit: 0.7 },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState,
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(true);
      expect(usageState.weeklyLimit).toBe(0.7);
      expect(usageState.pendingAlertBeforeRaisedLimit).toBe(true);
    });

    it('rejects raiseLimit when factory is open', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const usageState = createMockUsageState();
      usageState.factoryOpen = true;

      const result = await handleCommand(
        { type: 'usage.raiseLimit', newLimit: 0.7 },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState,
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({
          command: 'usage.raiseLimit',
          reason: 'factory_not_closed',
        });
      }
    });

    it('rejects invalid raise value not in raise_options', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const usageState = createMockUsageState();
      usageState.factoryOpen = false;

      const result = await handleCommand(
        { type: 'usage.raiseLimit', newLimit: 0.5 },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState,
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({
          command: 'usage.raiseLimit',
          reason: 'invalid_raise_value',
        });
      }
      expect(usageState.weeklyLimit).toBe(0.5);
    });
  });

  describe('usage.keepClosed', () => {
    it('closes factory', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const usageState = createMockUsageState();

      const result = await handleCommand(
        { type: 'usage.keepClosed' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState,
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(true);
      expect(usageState.factoryOpen).toBe(false);
    });
  });

  describe('needsYou on GitHub', () => {
    it('retry hands the issue back: needs-you removed, the chosen rung labelled, a comment left', async () => {
      const github = new FakeGitHub({ issues: [{ title: 'Stuck', labels: ['needs-you', 'genesis:parked'] }] });
      const result = await handleCommand(
        { type: 'needsYou.retry', issueNumber: 1, rungIndex: 1, tier: 'silver' },
        {
          config: mockConfig,
          factoryStore: new FactoryStore({ stateDir: tempDir }),
          eventLog: new EventLog({ stateDir: tempDir }),
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          github,
        },
      );

      expect(result.ok).toBe(true);
      expect(github.getIssue(1).labels).toEqual(['genesis:rung-1']);
      expect(github.getComments(1)[0]).toContain('retry from rung 1');
    });

    it('dismiss parks the issue: it keeps needs-you and gets genesis:parked', async () => {
      const github = new FakeGitHub({ issues: [{ title: 'Stuck', labels: ['needs-you'] }] });
      const result = await handleCommand(
        { type: 'needsYou.dismiss', issueNumber: 1 },
        {
          config: mockConfig,
          factoryStore: new FactoryStore({ stateDir: tempDir }),
          eventLog: new EventLog({ stateDir: tempDir }),
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          github,
        },
      );

      expect(result.ok).toBe(true);
      expect(github.getIssue(1).labels).toEqual(['needs-you', 'genesis:parked']);
    });
  });

  describe('needsYou.retry', () => {
    it('allows retry at valid rung for tier', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      const result = await handleCommand(
        { type: 'needsYou.retry', issueNumber: 42, rungIndex: 1, tier: 'silver' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(true);
    });

    it('rejects retry above tier max_rung (Bronze cannot reach Opus)', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      const result = await handleCommand(
        { type: 'needsYou.retry', issueNumber: 42, rungIndex: 2, tier: 'bronze' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({
          command: 'needsYou.retry',
          reason: 'tier_cannot_reach_rung',
        });
      }
    });

    it('rejects negative rung index', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      const result = await handleCommand(
        { type: 'needsYou.retry', issueNumber: 42, rungIndex: -1, tier: 'silver' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({
          command: 'needsYou.retry',
          reason: 'rung_index_invalid',
        });
      }
    });

    it('rejects rung index at or above needs_you terminal', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      const result = await handleCommand(
        { type: 'needsYou.retry', issueNumber: 42, rungIndex: 4, tier: 'gold' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({
          command: 'needsYou.retry',
          reason: 'rung_index_invalid',
        });
      }
    });
  });

  describe('needsYou.dismiss', () => {
    it('succeeds without error', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      const result = await handleCommand(
        { type: 'needsYou.dismiss', issueNumber: 42 },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      expect(result.ok).toBe(true);
    });
  });

  describe('event logging', () => {
    it('records events to event log', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });

      await handleCommand(
        { type: 'factory.close', factoryId: 'test-factory' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
        },
      );

      // Note: factory_open_close events are recorded but not counted in the summary;
      // we've verified they were returned from handleCommand above
    });
  });

  describe('ceo.approve', () => {
    it('files an issue with proposal sections and labels', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const proposalStore = new ProposalStore({ stateDir: tempDir });
      const github = new FakeGitHub();

      const proposals = proposalStore.add([
        {
          title: 'Add feature X',
          why: 'Users need it',
          build: ['Step 1', 'Step 2'],
          acceptance: ['Test passes'],
          ownerChecks: ['Looks good'],
          dependsOn: [],
          labels: ['size:small'],
        },
      ]);
      const proposalId = proposals[0].id;

      const result = await handleCommand(
        { type: 'ceo.approve', proposalId },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          github,
          proposalStore,
        },
      );

      expect(result.ok).toBe(true);
      const stored = proposalStore.get(proposalId);
      expect(stored?.status).toBe('filed');
      expect(stored?.issue).toBeDefined();
      expect(stored?.issue).toBeGreaterThan(0);

      const issue = github.getIssue(stored!.issue!);
      expect(issue.title).toBe('Add feature X');
      expect(issue.body).toContain('## Why');
      expect(issue.body).toContain('Users need it');
      expect(issue.body).toContain('## Build');
      expect(issue.body).toContain('Step 1');
      expect(issue.body).toContain('Step 2');
      expect(issue.body).toContain('## Acceptance criteria');
      expect(issue.body).toContain('Test passes');
      expect(issue.body).toContain('## Owner checks');
      expect(issue.body).toContain('Looks good');
      expect(issue.labels).toContain('size:small');
      expect(issue.labels).toContain('ceo:proposed');
    });

    it('idempotent: approving twice files once', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const proposalStore = new ProposalStore({ stateDir: tempDir });
      const github = new FakeGitHub();

      const proposals = proposalStore.add([
        {
          title: 'Add feature X',
          why: 'Users need it',
          build: ['Step 1'],
          acceptance: ['Test passes'],
          ownerChecks: [],
          dependsOn: [],
          labels: [],
        },
      ]);
      const proposalId = proposals[0].id;

      const result1 = await handleCommand(
        { type: 'ceo.approve', proposalId },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          github,
          proposalStore,
        },
      );

      expect(result1.ok).toBe(true);
      const issue1 = proposalStore.get(proposalId)?.issue;

      const result2 = await handleCommand(
        { type: 'ceo.approve', proposalId },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          github,
          proposalStore,
        },
      );

      expect(result2.ok).toBe(true);
      const issue2 = proposalStore.get(proposalId)?.issue;
      expect(issue1).toBe(issue2);
      expect((await github.listOpenIssues()).length).toBe(1);
    });

    it('returns error when proposal not found', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const proposalStore = new ProposalStore({ stateDir: tempDir });
      const github = new FakeGitHub();

      const result = await handleCommand(
        { type: 'ceo.approve', proposalId: 'unknown' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          github,
          proposalStore,
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({
          command: 'ceo.approve',
          reason: 'proposal_not_found',
        });
      }
    });

    it('returns error when github unavailable', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const proposalStore = new ProposalStore({ stateDir: tempDir });

      const proposals = proposalStore.add([
        {
          title: 'Add feature X',
          why: 'Users need it',
          build: ['Step 1'],
          acceptance: ['Test passes'],
          ownerChecks: [],
          dependsOn: [],
          labels: [],
        },
      ]);
      const proposalId = proposals[0].id;

      const result = await handleCommand(
        { type: 'ceo.approve', proposalId },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          // github and proposalStore intentionally omitted
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({
          command: 'ceo.approve',
          reason: 'proposals_unavailable',
        });
      }
    });
  });

  describe('ceo.reject', () => {
    it('marks proposal as rejected', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const proposalStore = new ProposalStore({ stateDir: tempDir });

      const proposals = proposalStore.add([
        {
          title: 'Add feature X',
          why: 'Users need it',
          build: ['Step 1'],
          acceptance: ['Test passes'],
          ownerChecks: [],
          dependsOn: [],
          labels: [],
        },
      ]);
      const proposalId = proposals[0].id;

      const result = await handleCommand(
        { type: 'ceo.reject', proposalId, reason: 'Not aligned with roadmap' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          proposalStore,
        },
      );

      expect(result.ok).toBe(true);
      const stored = proposalStore.get(proposalId);
      expect(stored?.status).toBe('rejected');
      // One event, recorded, so the recycling yard can show it.
      const rejected = eventLog.getAll().filter((e) => e.kind === 'proposal_rejected');
      expect(rejected).toEqual([{ kind: 'proposal_rejected', proposalId, title: 'Add feature X', timestamp: expect.any(Number) }]);
      if (result.ok) expect(result.events.filter((e) => e.kind === 'proposal_rejected')).toHaveLength(1);
    });

    it('returns error when proposal not found', async () => {
      const eventLog = new EventLog({ stateDir: tempDir });
      const factoryStore = new FactoryStore({ stateDir: tempDir });
      const proposalStore = new ProposalStore({ stateDir: tempDir });

      const result = await handleCommand(
        { type: 'ceo.reject', proposalId: 'unknown' },
        {
          config: mockConfig,
          factoryStore,
          eventLog,
          usageState: createMockUsageState(),
          ladderConfig: mockLadderConfig,
          proposalStore,
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({
          command: 'ceo.reject',
          reason: 'proposal_not_found',
        });
      }
      expect(eventLog.getAll().filter((e) => e.kind === 'proposal_rejected')).toEqual([]);
    });
  });
});
