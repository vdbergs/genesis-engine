/**
 * Escalation ladder: rungs, attempt counts, early triggers and tiers.
 *
 * Pure logic over the `escalation` and `tiers` config types from
 * `src/config/types.ts` (plan sections "Escalation ladder" and
 * "Factory tiers"). An issue climbs one rung each time its current model runs
 * out of attempts; it never starts higher unless the tier says so (Gold).
 * Risky work starts on the first rung like everything else: it only skips
 * the local rung. No model IDs appear here, only config keys.
 *
 * Ladder shape (plan order):
 *  1. local model, only when flagged small: {@link LOCAL_MAX_ROUNDS} attempts;
 *  2. first `escalation` rung (Muse Spark in the default config);
 *  3. next rung (Sonnet in the default config);
 *  4. next rung (Opus in the default config), also the Gold start;
 *  5. `needs_you`.
 *
 * Assumptions (recorded for review):
 * - The conditional local rung is not part of `escalation` in the config
 *   sketch, so the ladder synthesises it with {@link LOCAL_MAX_ROUNDS}
 *   attempts. Its model key comes from the `small_edits` role in config
 *   and can be overridden per call via {@link LadderOptions.localModel}.
 * - Risky work starts at the first model rung, like normal work. Until
 *   2026-10-08 it started at index 1 (Opus in the default config) with only
 *   that rung's rounds, so one turn-limited round sent it to needs_you.
 * - Priority when flags combine: tier `start_rung` (Gold) beats `risky`,
 *   which beats `small` (risky work skips local but starts on the first rung).
 * - A tier `max_rung` is enforced by position: any rung after the last
 *   `escalation` entry with that model key jumps to `needs_you`. An unknown
 *   `max_rung` (not present in `escalation`) is ignored.
 */

import type {
  Effort,
  EscalationConfig,
  LimitsConfig,
  ModelName,
  RolesConfig,
  TierName,
  TiersConfig,
} from '../config/types.js';

/** Rung index for the conditional local rung (not an `escalation` entry). */
export const LOCAL_RUNG_INDEX = -1;

/** Attempts on the conditional local rung before moving up. */
export const LOCAL_MAX_ROUNDS = 2;

/** Worker turns without passing tests that move an issue up one rung early. */
export const STUCK_TURN_THRESHOLD = 40;

/** Dispatcher flags that pick the starting rung. */
export interface IssueFlags {
  /** Small chores start on the local rung. Skipped when `risky` or Gold. */
  small?: boolean;
  /** Risky work (auth, payments, migrations, deletions) skips the local rung; it starts on the first rung. */
  risky?: boolean;
}

/** The config slices the ladder reads. Everything else is derived. */
export interface LadderConfig {
  escalation: EscalationConfig;
  tiers: TiersConfig;
  /** `roles.small_edits.model` is used for the local rung. */
  roles: RolesConfig;
  /** `limits.claude_max_effort` caps rung effort; defaults to medium. */
  limits?: LimitsConfig;
}

/** Per-call options. */
export interface LadderOptions {
  /** Model key for the conditional local rung. */
  localModel?: ModelName;
}

/** Position of an issue on the ladder. */
export interface LadderState {
  tier: TierName;
  flags: IssueFlags;
  /**
   * `LOCAL_RUNG_INDEX` for the conditional local rung, otherwise an index
   * into `escalation`. At or past the first `needs_you` entry the issue is
   * flagged for a human (see {@link isNeedsYou}).
   */
  rungIndex: number;
  /** Review/critic rejections consumed at the current rung. */
  roundsUsed: number;
}

/** One round outcome for the current rung. */
export interface RoundResult {
  /** True when the reviewer/critic rejected the round. A pass keeps state. */
  rejected: boolean;
  /** Worker turns since the last passing test; >= 40 escalates one rung. */
  turnsWithoutPass?: number;
}

/** Model key and effort for the current rung, or the human flag. */
export type RungAssignment =
  { kind: 'model'; model: ModelName; effort?: Effort } | { kind: 'needs_you' };

/**
 * Clamp a rung effort to the cap (plan principle 3: never above medium).
 * `low` always passes through; missing, medium and anything higher (from raw
 * config) resolve to the cap, so Claude requests always carry an explicit
 * effort within the cap.
 */
export function clampRungEffort(effort: string | undefined, cap: Effort = 'medium'): Effort {
  if (effort === 'low') {
    return 'low';
  }
  return cap;
}

/** Index of the first `needs_you` entry, else one past the end. */
export function terminalIndex(escalation: EscalationConfig): number {
  const at = escalation.findIndex((step) => step === 'needs_you');
  return at >= 0 ? at : escalation.length;
}

function indexOfModel(escalation: EscalationConfig, model: ModelName): number {
  return escalation.findIndex((step) => typeof step !== 'string' && step.model === model);
}

function firstModelIndex(escalation: EscalationConfig, terminal: number): number {
  const at = escalation.findIndex((step) => typeof step !== 'string');
  return at >= 0 ? at : terminal;
}

function lastModelIndex(escalation: EscalationConfig, terminal: number): number {
  for (let i = terminal - 1; i >= 0; i--) {
    if (typeof escalation[i] !== 'string') {
      return i;
    }
  }
  return firstModelIndex(escalation, terminal);
}

/**
 * Highest rung index this tier may run on, or `undefined` when uncapped.
 * Unknown `max_rung` keys (absent from `escalation`) are ignored.
 */
export function capIndexFor(
  tier: TierName,
  escalation: EscalationConfig,
  tiers: TiersConfig,
): number | undefined {
  const maxRung = tiers[tier]?.max_rung;
  if (maxRung === undefined) {
    return undefined;
  }
  let cap = -1;
  escalation.forEach((step, index) => {
    if (typeof step !== 'string' && step.model === maxRung) {
      cap = index;
    }
  });
  return cap >= 0 ? cap : undefined;
}

function advanceIndex(
  rungIndex: number,
  tier: TierName,
  escalation: EscalationConfig,
  tiers: TiersConfig,
): number {
  const terminal = terminalIndex(escalation);
  const next = rungIndex + 1;
  if (next >= terminal) {
    return terminal;
  }
  const cap = capIndexFor(tier, escalation, tiers);
  if (cap !== undefined && next > cap) {
    return terminal;
  }
  return next;
}

/**
 * Initial ladder state for an issue: the tier `start_rung` (Gold: Opus) when
 * configured, the local rung when flagged small (and not risky), otherwise
 * the first `escalation` rung, risky work included. A start above the tier
 * `max_rung` normalises to `needs_you`.
 */
export function startRung(tier: TierName, flags: IssueFlags, ladder: LadderConfig): LadderState {
  const { escalation, tiers } = ladder;
  const terminal = terminalIndex(escalation);
  let rungIndex: number;
  const startOverride = tiers[tier]?.start_rung;
  if (startOverride !== undefined) {
    const at = indexOfModel(escalation, startOverride);
    rungIndex = at >= 0 ? at : lastModelIndex(escalation, terminal);
  } else if (tier === 'gold') {
    rungIndex = lastModelIndex(escalation, terminal);
  } else if (flags.small && !flags.risky) {
    rungIndex = LOCAL_RUNG_INDEX;
  } else {
    rungIndex = firstModelIndex(escalation, terminal);
  }
  const cap = capIndexFor(tier, escalation, tiers);
  if (rungIndex !== LOCAL_RUNG_INDEX && cap !== undefined && rungIndex > cap) {
    rungIndex = terminal;
  }
  if (rungIndex !== LOCAL_RUNG_INDEX && rungIndex >= terminal) {
    rungIndex = terminal;
  }
  return { tier, flags: { ...flags }, rungIndex, roundsUsed: 0 };
}

/** True once the issue has climbed past the last model rung. */
export function isNeedsYou(state: LadderState, escalation: EscalationConfig): boolean {
  if (state.rungIndex === LOCAL_RUNG_INDEX) {
    return false;
  }
  return state.rungIndex >= terminalIndex(escalation);
}

/** Attempts allowed at the current rung (local rung: {@link LOCAL_MAX_ROUNDS}). */
export function maxRoundsFor(state: LadderState, escalation: EscalationConfig): number {
  if (state.rungIndex === LOCAL_RUNG_INDEX) {
    return LOCAL_MAX_ROUNDS;
  }
  const step = escalation[state.rungIndex];
  if (typeof step !== 'string' && step !== undefined) {
    return step.max_rounds;
  }
  return 0;
}

/**
 * Count one round: rejections accumulate per rung and move up when
 * `max_rounds` is used up; a pass keeps state. A worker at or past
 * {@link STUCK_TURN_THRESHOLD} turns without passing tests moves up one rung
 * immediately (single rung even when combined with a rejection). Terminal
 * state is unchanged.
 */
export function onRoundResult(
  state: LadderState,
  result: RoundResult,
  ladder: LadderConfig,
): LadderState {
  const { escalation, tiers } = ladder;
  if (isNeedsYou(state, escalation)) {
    return state;
  }
  if (
    result.turnsWithoutPass !== undefined &&
    Number.isFinite(result.turnsWithoutPass) &&
    result.turnsWithoutPass >= STUCK_TURN_THRESHOLD
  ) {
    return {
      ...state,
      rungIndex: advanceIndex(state.rungIndex, state.tier, escalation, tiers),
      roundsUsed: 0,
    };
  }
  if (!result.rejected) {
    return state;
  }
  const roundsUsed = state.roundsUsed + 1;
  if (roundsUsed >= maxRoundsFor(state, escalation)) {
    return {
      ...state,
      rungIndex: advanceIndex(state.rungIndex, state.tier, escalation, tiers),
      roundsUsed: 0,
    };
  }
  return { ...state, roundsUsed };
}

/**
 * Model key and effort for the current rung, with effort clamped to
 * `limits.claude_max_effort` (medium by default). The local rung reports the
 * local model key with effort clamped to the cap (principle 3: explicit effort).
 */
export function currentAssignment(
  state: LadderState,
  ladder: LadderConfig,
  options?: LadderOptions,
): RungAssignment {
  const { escalation, limits, roles } = ladder;
  const cap: Effort = limits?.claude_max_effort ?? 'medium';
  if (isNeedsYou(state, escalation)) {
    return { kind: 'needs_you' };
  }
  if (state.rungIndex === LOCAL_RUNG_INDEX) {
    const localModel = options?.localModel ?? roles.small_edits.model;
    const localEffort = roles.small_edits.effort;
    return { kind: 'model', model: localModel, effort: clampRungEffort(localEffort, cap) };
  }
  const step = escalation[state.rungIndex];
  if (typeof step !== 'string' && step !== undefined) {
    return { kind: 'model', model: step.model, effort: clampRungEffort(step.effort, cap) };
  }
  return { kind: 'needs_you' };
}
