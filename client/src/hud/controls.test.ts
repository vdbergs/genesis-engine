import { describe, expect, it } from 'vitest';
import type { EscalationConfig, TiersConfig } from '@config/types';
import type { Factory, WorldEvent } from '@world/types';
import {
  bulkCommand,
  dismissCommand,
  factoryIssues,
  factorySwitchCommand,
  keepClosedCommand,
  pendingNeedsYou,
  raiseCommand,
  retryCommand,
  retryRungs,
} from './controls';

const escalation: EscalationConfig = [
  { model: 'haiku', max_rounds: 3 },
  { model: 'sonnet', max_rounds: 2 },
  { model: 'opus', max_rounds: 2 },
  'needs_you',
];
const tiers = {
  bronze: { max_rung: 'sonnet' },
  silver: {},
  gold: { start_rung: 'opus' },
} as unknown as TiersConfig;

const factory = (over: Partial<Factory> = {}): Factory => ({
  id: 'o/r',
  name: 'r',
  repo: 'o/r',
  tier: 'silver',
  isOpen: true,
  nameplate: 'normal',
  zones: [
    {
      id: 'main',
      agents: [
        {
          id: 'worker-1',
          role: 'worker',
          model: 'haiku',
          activity: 'working',
          currentIssue: 7,
          contextFill: 0,
        },
      ],
    },
  ],
  dockQueue: [],
  ...over,
});

describe('commands', () => {
  it('builds the world commands', () => {
    expect(factorySwitchCommand('o/r', false)).toEqual({ type: 'factory.close', factoryId: 'o/r' });
    expect(factorySwitchCommand('o/r', true)).toEqual({ type: 'factory.open', factoryId: 'o/r' });
    expect(bulkCommand(false)).toEqual({ type: 'factory.closeAll' });
    expect(bulkCommand(true)).toEqual({ type: 'factory.openAll' });
    expect(keepClosedCommand()).toEqual({ type: 'usage.keepClosed' });
    expect(raiseCommand(0.8)).toEqual({ type: 'usage.raiseLimit', newLimit: 0.8 });
    expect(dismissCommand(3)).toEqual({ type: 'needsYou.dismiss', issueNumber: 3 });
    expect(retryCommand(3, 1, 'gold')).toEqual({
      type: 'needsYou.retry',
      issueNumber: 3,
      rungIndex: 1,
      tier: 'gold',
    });
  });
});

describe('retryRungs', () => {
  it('never offers Opus to bronze', () => {
    expect(retryRungs('bronze', escalation, tiers).map((r) => r.model)).toEqual([
      'haiku',
      'sonnet',
    ]);
  });
  it('offers every model rung to silver and gold', () => {
    for (const tier of ['silver', 'gold'] as const) {
      expect(retryRungs(tier, escalation, tiers).map((r) => r.model)).toEqual([
        'haiku',
        'sonnet',
        'opus',
      ]);
    }
  });
});

describe('factoryIssues', () => {
  it('lists issues with agent and the latest rung', () => {
    const events: WorldEvent[] = [
      { kind: 'escalation', factory: 'o/r', issue: 7, rung: 1, reason: 'x', timestamp: 1 },
    ];
    expect(factoryIssues(factory(), events)).toEqual([{ issue: 7, agent: 'worker-1', rung: 1 }]);
    expect(factoryIssues(factory(), [])[0]?.rung).toBeNull();
  });
});

describe('pendingNeedsYou', () => {
  const needs: WorldEvent = { kind: 'needs_you', factory: 'o/r', issue: 7, timestamp: 5 };
  const f = factory({ nameplate: 'needs-you' });
  it('finds the unresolved issue with a summary', () => {
    expect(pendingNeedsYou([f], [needs])?.issue).toBe(7);
  });
  it('skips dismissed, resolved and non-needs-you factories', () => {
    expect(pendingNeedsYou([f], [needs], new Set([7]))).toBeNull();
    expect(
      pendingNeedsYou(
        [f],
        [{ kind: 'issue_finished', factory: 'o/r', issue: 7, timestamp: 6 }, needs],
      ),
    ).toBeNull();
    expect(pendingNeedsYou([factory()], [needs])).toBeNull();
  });
  it('marks an owner-signoff event as waiting for sign-off, not an escalation', () => {
    const item = pendingNeedsYou([f], [{ ...needs, reason: 'owner-signoff' }]);
    expect(item?.signoff).toBe(true);
    expect(item?.summary).toContain('Waiting for your sign-off');
    expect(pendingNeedsYou([f], [needs])?.signoff).toBeUndefined();
  });
});
