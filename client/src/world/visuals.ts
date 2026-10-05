/**
 * State-to-visual mapping for zones, figures and docks. Everything here is pure
 * and deterministic: the same snapshot always gives the same scene, so replaying
 * events moves figures and props only because the state changed.
 */

import type { AgentActivity, VisibleRole, Zone } from '@world/types';

/** Context fill where clutter starts and where it is full. */
export const CLUTTER_START = 0.3;
export const CLUTTER_FULL = 0.7;
/** Clutter pieces on a zone at full context. */
export const MAX_CLUTTER = 24;

/** Clutter pieces for a context fill 0-1: none up to 30%, building evenly to full at 70%. */
export function clutterCount(contextFill: number): number {
  const t = (contextFill - CLUTTER_START) / (CLUTTER_FULL - CLUTTER_START);
  return Math.round(Math.min(Math.max(t, 0), 1) * MAX_CLUTTER);
}

export type ClutterKind = 'paper' | 'part' | 'spot';
const CLUTTER_KINDS: readonly ClutterKind[] = ['paper', 'part', 'spot'];

export interface ClutterSlot {
  kind: ClutterKind;
  x: number;
  z: number;
  /** Rotation about the vertical axis. */
  angle: number;
  size: number;
}

const GOLDEN_ANGLE = 2.399963;

/** Fixed spot for clutter piece `index`; pieces never move as the count changes. */
export function clutterSlot(index: number): ClutterSlot {
  const kind = CLUTTER_KINDS[index % CLUTTER_KINDS.length];
  const theta = index * GOLDEN_ANGLE;
  const radius = 0.5 + ((index * 0.618034) % 1);
  const base = kind === 'paper' ? 0.22 : kind === 'part' ? 0.14 : 0.3;
  return {
    kind,
    x: Math.cos(theta) * radius,
    z: Math.sin(theta) * radius,
    angle: index * 1.7,
    size: base * (0.8 + 0.1 * (index % 4)),
  };
}

/** Highest context fill among a zone's agents. */
export function zoneContextFill(zone: Zone): number {
  return zone.agents.reduce((max, a) => Math.max(max, a.contextFill), 0);
}

/** The issue a zone is working on: the first of its own agents that has one, else null. */
export function zoneIssue(zone: Zone): number | null {
  for (const agent of zone.agents) {
    if (agent.currentIssue !== null) return agent.currentIssue;
  }
  return null;
}

/** Joint angles in radians; limbs swing about x (forward/back). */
export interface Pose {
  leftArm: number;
  rightArm: number;
  leftLeg: number;
  rightLeg: number;
  /** Head nod about x. */
  headX: number;
  /** Head tilt about z. */
  headZ: number;
  /** Vertical bob of the whole body. */
  bob: number;
}

/** How fast each role moves, relative to a worker. */
const ROLE_TEMPO: Record<VisibleRole, number> = {
  worker: 1,
  reviewer: 0.7,
  critic: 0.7,
  'rescue-senior': 1.3,
  'rescue-chief': 1.3,
  'cleaning-crew': 1.1,
};

/** Pose of a figure at `timeMs` for an activity. */
export function poseFor(activity: AgentActivity, role: VisibleRole, timeMs: number): Pose {
  const tempo = ROLE_TEMPO[role];
  const s = (hz: number): number => Math.sin((timeMs / 1000) * hz * tempo * Math.PI * 2);
  const pose: Pose = {
    leftArm: 0,
    rightArm: 0,
    leftLeg: 0,
    rightLeg: 0,
    headX: 0,
    headZ: 0,
    bob: 0,
  };
  switch (activity) {
    case 'idle':
      return pose;
    case 'working':
      // Hands out at the bench, hammering in turn.
      pose.leftArm = -0.9 + 0.35 * s(2.5);
      pose.rightArm = -0.9 - 0.35 * s(2.5);
      pose.headX = 0.2;
      return pose;
    case 'reviewing':
      // Holding a clipboard up, head tilted, slow nod.
      pose.leftArm = -1.1;
      pose.rightArm = -1.3;
      pose.headZ = 0.3;
      pose.headX = 0.1 + 0.1 * s(0.6);
      return pose;
    case 'walking':
      pose.leftArm = 0.7 * s(1.8);
      pose.rightArm = -0.7 * s(1.8);
      pose.leftLeg = -0.6 * s(1.8);
      pose.rightLeg = 0.6 * s(1.8);
      pose.bob = 0.03 * Math.abs(s(1.8));
      return pose;
    case 'compacting':
      // Squeezing a stack of paper over the head.
      pose.leftArm = -2.6 + 0.15 * s(3);
      pose.rightArm = -2.6 - 0.15 * s(3);
      pose.bob = -0.05 + 0.03 * s(3);
      return pose;
  }
}

export interface Vec2 {
  x: number;
  z: number;
}

export const ZONE_SPACING = 3.4;

/** Zone origin within its factory: one row behind the building, centred on it. */
export function zoneOffset(index: number, count: number): Vec2 {
  return { x: (index - (count - 1) / 2) * ZONE_SPACING, z: -6.5 };
}

/** Where a figure stands in its zone: at the bench to work or review, at the side to rest. */
export function figureSpot(index: number, activity: AgentActivity): Vec2 {
  if (activity === 'idle') return { x: 1.25, z: 0.2 + index * 0.45 };
  return { x: -0.9 + index * 0.6, z: 0.6 };
}

/** Where the review press stands in a factory (factory-local); clear of the zones and the dock. */
export const REVIEW_PRESS_POS: Vec2 = { x: -5, z: 0 };

/** Reviewers stand this many abreast along the 2-wide press, and rest this many deep beside it. */
const PRESS_ROW = 4;
/** Rows past this reuse the first spots, so a crowd stays at the press. */
const PRESS_ROWS = 3;

/** Where a reviewer or critic stands, relative to the review press: at its front to review, to the side to rest. */
export function pressSpot(index: number, activity: AgentActivity): Vec2 {
  const slot = index % (PRESS_ROW * PRESS_ROWS);
  const along = slot % PRESS_ROW;
  const row = Math.floor(slot / PRESS_ROW);
  if (activity === 'idle') return { x: 1.5 + row * 0.5, z: -0.6 + along * 0.45 };
  return { x: -0.9 + along * 0.6, z: 0.9 + row * 0.5 };
}

/** Crates stack at most this high, then a new stack starts. */
export const CRATE_STACK = 3;
const CRATE_COLUMNS = 3;
/** More crates than this are not drawn; the queue is long enough to read as full. */
export const MAX_CRATES = 36;

/** Crate position (centre) for the nth PR in the queue. */
export function crateSpot(index: number): { x: number; y: number; z: number } {
  const level = index % CRATE_STACK;
  const stack = Math.floor(index / CRATE_STACK);
  return {
    x: (stack % CRATE_COLUMNS) * 0.95,
    y: 0.4 + level * 0.8,
    z: Math.floor(stack / CRATE_COLUMNS) * 0.75,
  };
}
