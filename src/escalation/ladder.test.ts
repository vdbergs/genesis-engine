/**
 * Tests for the escalation ladder.
 *
 * Table-driven full climbs per tier plus the flag starts, the 40-turn early
 * trigger and the medium effort clamp. Fakes only: the ladder is pure logic
 * over the `escalation`/`tiers` config, so no models or GitHub are touched.
 */
import { describe, expect, it } from 'vitest';
import type { EscalationConfig, ModelName, RolesConfig, TierName, TiersConfig } from '../config/types.js';
import {
  clampRungEffort,
  currentAssignment,
  isNeedsYou,
  LOCAL_MAX_ROUNDS,
  onRoundResult,
  startRung,
  STUCK_TURN_THRESHOLD,
  type LadderConfig,
  type LadderState,
} from './ladder.js';

function makeLadder(): LadderConfig {
  const escalation: EscalationConfig = [
    { model: 'haiku', max_rounds: 3 },
    { model: 'sonnet', effort: 'medium', max_rounds: 2 },
    { model: 'opus', effort: 'medium', max_rounds: 2 },
    'needs_you',
  ];
  const tiers: TiersConfig = {
    bronze: { critic: { model: 'sonnet', effort: 'low' }, max_rung: 'sonnet' },
    silver: { critic: { model: 'sonnet', effort: 'medium' } },
    gold: { critic: { model: 'opus', effort: 'medium' }, start_rung: 'opus' },
  };
  const roles: RolesConfig = {
    visual_app: { model: 'opus', effort: 'medium' },
    ceo_plan: { model: 'opus', effort: 'medium' },
    ceo_chat: { model: 'opus', effort: 'low' },
    dispatcher: { model: 'laya' },
    manager: { model: 'haiku' },
    worker: { model: 'haiku' },
    chores: { model: 'gemma' },
    small_edits: { model: 'gemma' },
    reviewer: { model: 'sonnet', effort: 'medium' },
    critic: { model: 'sonnet', effort: 'medium' },
    qa_report: { model: 'haiku' },
    summariser: { model: 'qwen' },
    chief_engineer: { model: 'opus', effort: 'medium' },
  };
  return { escalation, tiers, roles, limits: { claude_max_effort: 'medium' } };
}

/** Model key at the current rung, or 'needs_you'. */
function modelAt(state: LadderState, ladder: LadderConfig): string {
  const assignment = currentAssignment(state, ladder);
  return assignment.kind === 'needs_you' ? 'needs_you' : assignment.model;
}

/** Apply `count` reviewer/critic rejections. */
function reject(state: LadderState, ladder: LadderConfig, count = 1): LadderState {
  let next = state;
  for (let i = 0; i < count; i++) {
    next = onRoundResult(next, { rejected: true }, ladder);
  }
  return next;
}

/** Walk `rejections` rounds, recording the model after each (plus the start). */
function walk(
  tier: TierName,
  ladder: LadderConfig,
  rejections: number,
  flags: { small?: boolean; risky?: boolean } = {},
): string[] {
  let state = startRung(tier, flags, ladder);
  const visited = [modelAt(state, ladder)];
  for (let i = 0; i < rejections; i++) {
    state = onRoundResult(state, { rejected: true }, ladder);
    visited.push(modelAt(state, ladder));
  }
  return visited;
}

describe('escalation ladder full climbs', () => {
  it.each([
    {
      tier: 'bronze' as TierName,
      // Haiku 3, Sonnet 2, then needs_you: Bronze never reaches Opus.
      sequence: ['haiku', 'haiku', 'haiku', 'sonnet', 'sonnet', 'needs_you'],
    },
    {
      tier: 'silver' as TierName,
      // Haiku 3, Sonnet 2, Opus 2, then needs_you.
      sequence: ['haiku', 'haiku', 'haiku', 'sonnet', 'sonnet', 'opus', 'opus', 'needs_you'],
    },
    {
      tier: 'gold' as TierName,
      // Gold starts at Opus: Opus 2, then needs_you.
      sequence: ['opus', 'opus', 'needs_you'],
    },
  ])('$tier climbs $sequence', ({ tier, sequence }) => {
    const ladder = makeLadder();
    expect(walk(tier, ladder, sequence.length - 1)).toEqual(sequence);
  });

  it('never runs Opus on Bronze', () => {
    const ladder = makeLadder();
    const visited = walk('bronze', ladder, 6);
    expect(visited).not.toContain('opus');
    expect(visited.at(-1)).toBe('needs_you');
  });

  it('stays terminal once flagged needs_you', () => {
    const ladder = makeLadder();
    const state = reject(startRung('silver', {}, ladder), ladder, 7);
    expect(isNeedsYou(state, ladder.escalation)).toBe(true);
    expect(modelAt(state, ladder)).toBe('needs_you');
    const again = onRoundResult(state, { rejected: true }, ladder);
    expect(again).toEqual(state);
  });
});

describe('startRung flags', () => {
  it('starts small issues on the local rung with two attempts', () => {
    const ladder = makeLadder();
    const start = startRung('silver', { small: true }, ladder);
    const assignment = currentAssignment(start, ladder);
    expect(assignment).toEqual({ kind: 'model', model: 'gemma', effort: 'medium' });
    expect(modelAt(reject(start, ladder, 1), ladder)).toBe('gemma');
    expect(modelAt(reject(start, ladder, LOCAL_MAX_ROUNDS), ladder)).toBe('haiku');
  });

  it('follows the small_edits role from config', () => {
    const ladder = makeLadder();
    const start = startRung('silver', { small: true }, ladder);
    // Default small_edits is gemma
    expect(currentAssignment(start, ladder)).toEqual({ kind: 'model', model: 'gemma', effort: 'medium' });
    // When config changes small_edits to qwen, the local rung uses it
    const customRoles: RolesConfig = { ...ladder.roles, small_edits: { model: 'qwen' } };
    const customLadder = { ...ladder, roles: customRoles };
    expect(currentAssignment(start, customLadder)).toEqual({ kind: 'model', model: 'qwen', effort: 'medium' });
  });

  it('clamps local rung effort to medium when small_edits uses a Claude model', () => {
    const ladder = makeLadder();
    const start = startRung('silver', { small: true }, ladder);
    // When small_edits points to sonnet (a Claude model), it gets effort 'medium'
    const customRoles: RolesConfig = { ...ladder.roles, small_edits: { model: 'sonnet' } };
    const customLadder = { ...ladder, roles: customRoles };
    expect(currentAssignment(start, customLadder)).toEqual({
      kind: 'model',
      model: 'sonnet',
      effort: 'medium',
    });
  });

  it('lets callers override the local model key', () => {
    const ladder = makeLadder();
    const start = startRung('silver', { small: true }, ladder);
    expect(currentAssignment(start, ladder, { localModel: 'qwen' })).toEqual({
      kind: 'model',
      model: 'qwen',
      effort: 'medium',
    });
  });

  it.each(['silver', 'bronze'] as TierName[])(
    'starts risky %s issues at index 1 (second rung), skipping local',
    (tier) => {
      const ladder = makeLadder();
      const start = startRung(tier, { risky: true }, ladder);
      expect(currentAssignment(start, ladder)).toEqual({
        kind: 'model',
        model: 'sonnet',
        effort: 'medium',
      });
    },
  );

  it('prefers risky over small (risky work skips local)', () => {
    const ladder = makeLadder();
    const start = startRung('silver', { small: true, risky: true }, ladder);
    expect(modelAt(start, ladder)).toBe('sonnet');
  });

  it('starts risky at index 1 when available', () => {
    const base = makeLadder();
    // With [muse, muse, needs_you], risky starts at index 1 (second muse)
    const ladder: LadderConfig = {
      escalation: [
        { model: 'muse', effort: 'medium', max_rounds: 1 },
        { model: 'muse', effort: 'medium', max_rounds: 1 },
        'needs_you',
      ],
      tiers: base.tiers,
      roles: base.roles,
    };
    const start = startRung('silver', { risky: true }, ladder);
    expect(modelAt(start, ladder)).toBe('muse');
  });

  it('starts risky at the first model rung when no rung exists at index 1', () => {
    const base = makeLadder();
    // With [muse, needs_you], risky falls back to index 0 (first available)
    const ladder: LadderConfig = {
      escalation: [{ model: 'muse', effort: 'medium', max_rounds: 2 }, 'needs_you'],
      tiers: base.tiers,
      roles: base.roles,
    };
    const start = startRung('silver', { risky: true }, ladder);
    expect(modelAt(start, ladder)).toBe('muse');
  });

  it('starts risky at first model when only one rung exists', () => {
    const base = makeLadder();
    // With [opus, needs_you], risky starts at opus (the only option)
    const ladder: LadderConfig = {
      escalation: [{ model: 'opus', effort: 'medium', max_rounds: 2 }, 'needs_you'],
      tiers: base.tiers,
      roles: base.roles,
    };
    const start = startRung('silver', { risky: true }, ladder);
    expect(modelAt(start, ladder)).toBe('opus');
  });

  it('starts Gold at Opus even without flags', () => {
    const ladder = makeLadder();
    expect(currentAssignment(startRung('gold', {}, ladder), ladder)).toEqual({
      kind: 'model',
      model: 'opus',
      effort: 'medium',
    });
    expect(currentAssignment(startRung('gold', { small: true }, ladder), ladder)).toMatchObject({
      model: 'opus',
    });
  });

  it('counts rejections per rung instead of escalating on the first one', () => {
    const ladder = makeLadder();
    const start = startRung('silver', {}, ladder);
    expect(reject(start, ladder, 1).roundsUsed).toBe(1);
    expect(modelAt(reject(start, ladder, 1), ladder)).toBe('haiku');
    expect(reject(start, ladder, 2).roundsUsed).toBe(2);
  });

  it('keeps state on a pass', () => {
    const ladder = makeLadder();
    const start = startRung('silver', {}, ladder);
    const afterReject = onRoundResult(start, { rejected: true }, ladder);
    expect(onRoundResult(afterReject, { rejected: false }, ladder)).toEqual(afterReject);
  });
});

describe('40-turn early trigger', () => {
  it(`moves up one rung at ${STUCK_TURN_THRESHOLD} turns without passing`, () => {
    const ladder = makeLadder();
    const start = startRung('silver', {}, ladder);
    const stuck = onRoundResult(
      start,
      { rejected: false, turnsWithoutPass: STUCK_TURN_THRESHOLD },
      ladder,
    );
    expect(modelAt(stuck, ladder)).toBe('sonnet');
    expect(stuck.roundsUsed).toBe(0);
  });

  it('moves a single rung even mid-count or combined with a rejection', () => {
    const ladder = makeLadder();
    const twoUsed = reject(startRung('silver', {}, ladder), ladder, 2);
    expect(twoUsed.roundsUsed).toBe(2);
    const stuck = onRoundResult(
      twoUsed,
      { rejected: true, turnsWithoutPass: STUCK_TURN_THRESHOLD + 5 },
      ladder,
    );
    expect(modelAt(stuck, ladder)).toBe('sonnet');
    expect(stuck.roundsUsed).toBe(0);
  });

  it('does not escalate below the threshold', () => {
    const ladder = makeLadder();
    const start = startRung('silver', {}, ladder);
    const almost = onRoundResult(
      start,
      { rejected: false, turnsWithoutPass: STUCK_TURN_THRESHOLD - 1 },
      ladder,
    );
    expect(almost).toEqual(start);
  });

  it('escalates Bronze straight to needs_you past its Sonnet cap', () => {
    const ladder = makeLadder();
    const sonnet = reject(startRung('bronze', {}, ladder), ladder, 3);
    expect(modelAt(sonnet, ladder)).toBe('sonnet');
    const stuck = onRoundResult(
      sonnet,
      { rejected: false, turnsWithoutPass: STUCK_TURN_THRESHOLD },
      ladder,
    );
    expect(modelAt(stuck, ladder)).toBe('needs_you');
  });
});

describe('effort clamp', () => {
  it('returns the rung effort within the medium cap', () => {
    const ladder = makeLadder();
    expect(currentAssignment(startRung('silver', {}, ladder), ladder)).toEqual({
      kind: 'model',
      model: 'haiku',
      effort: 'medium',
    });
  });

  it('clamps above-cap rung effort to medium', () => {
    expect(clampRungEffort('high')).toBe('medium');
    expect(clampRungEffort('max')).toBe('medium');
    expect(clampRungEffort(undefined)).toBe('medium');
    expect(clampRungEffort('medium')).toBe('medium');
    expect(clampRungEffort('low')).toBe('low');
  });

  it('honours a lower cap from limits', () => {
    expect(clampRungEffort('medium', 'low')).toBe('low');
    expect(clampRungEffort('low', 'low')).toBe('low');
  });
});

describe('config-driven rungs', () => {
  it('returns only model keys from the escalation config, never IDs', () => {
    const ladder = makeLadder();
    const keys = new Set(
      ladder.escalation.flatMap((step) => (typeof step === 'string' ? [] : [step.model])),
    );
    keys.add(ladder.roles.small_edits.model);
    for (const tier of ['bronze', 'silver', 'gold'] as TierName[]) {
      let state = startRung(tier, {}, ladder);
      for (let i = 0; i < 8; i++) {
        const assignment = currentAssignment(state, ladder);
        if (assignment.kind === 'model') {
          expect(keys.has(assignment.model)).toBe(true);
          expect(assignment.model).not.toContain('-');
          expect(assignment.model).not.toContain('/');
          expect(assignment.model).not.toContain(':');
        }
        state = onRoundResult(state, { rejected: true }, ladder);
      }
    }
  });

  it('follows a custom escalation order instead of hard-coded rungs', () => {
    const base = makeLadder();
    const ladder: LadderConfig = {
      escalation: [
        { model: 'haiku', effort: 'low', max_rounds: 1 },
        { model: 'muse', effort: 'medium', max_rounds: 1 },
        'needs_you',
      ],
      tiers: base.tiers,
      roles: base.roles,
    };
    expect(walk('silver', ladder, 2)).toEqual(['haiku', 'muse', 'needs_you']);
  });

  it('ignores an unknown tier cap instead of stranding the issue', () => {
    const base = makeLadder();
    const tiers: TiersConfig = {
      ...base.tiers,
      bronze: { critic: { model: 'sonnet', effort: 'low' }, max_rung: 'unknown' as ModelName },
    };
    expect(walk('bronze', { ...base, tiers }, 7)).toEqual([
      'haiku',
      'haiku',
      'haiku',
      'sonnet',
      'sonnet',
      'opus',
      'opus',
      'needs_you',
    ]);
  });
});
