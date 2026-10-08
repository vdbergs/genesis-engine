/**
 * Plan review: before any code is written, the model that will do the work writes a
 * short plan, and the plan reviewer (`roles.plan_reviewer`, Sonnet) checks it against
 * the issue. A rejected plan goes back with the notes, up to `plan_review.max_rounds`.
 * Most rejected rounds on 2026-10-05 were for missing tests, unmet criteria and
 * out-of-scope changes; a plan that names a test for every acceptance criterion and
 * says what it will not touch catches those before a whole worker round is spent.
 *
 * A plan still rejected after the last round does not block the issue: the worker
 * goes ahead with the reviewer's notes, and the code review decides as before.
 */

import type { GenesisConfig, RoleAssignment } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import { clampClaudeEffort, type ModelProvider } from '../providers/types.js';
import { MAX_ISSUE_BODY_LENGTH, parseVerdict, type Verdict } from './review.js';

/** Turns the read-only planner session gets when `planner.max_turns` is not set. */
export const DEFAULT_PLANNER_MAX_TURNS = 30;

/** The planner session's turn limit: the SDK limit and the prompt's budget line both use it. */
export function plannerMaxTurns(config: GenesisConfig): number {
  return config.planner?.max_turns ?? DEFAULT_PLANNER_MAX_TURNS;
}

/** Most repository paths listed for the planner, so it plans against real files. */
export const MAX_PLAN_FILES = 400;

export interface PlanRound {
  plan: string;
  verdict: Verdict;
}

export interface PlanResult {
  /** The last plan written (approved or not). */
  plan: string;
  approved: boolean;
  /** The reviewer's notes on the last plan (empty when approved without notes). */
  notes: string[];
  rounds: PlanRound[];
}

export interface PlanIssueOptions {
  issue: GitHubIssue;
  provider: ModelProvider;
  config: GenesisConfig;
  /** The model and effort that will do the work: it writes the plan. */
  writer: RoleAssignment;
  /** Repository files (relative paths), for context. */
  files?: string[];
  maxRounds?: number;
  /** Called after each review, e.g. to record it in the event log. */
  onVerdict?: (round: PlanRound) => void;
  /** Called (and awaited) as each step starts, e.g. to move the ticket on the board. */
  onStage?: (stage: 'writing' | 'reviewing') => Promise<void> | void;
  /**
   * Writes the plan in a read-only session that can open files (see runAgentPlanner).
   * Without it the plan is a single model call that sees only the file list.
   */
  write?: (system: string, prompt: string) => Promise<string>;
}

const WRITER_BASE = `You are the engineer about to work on a GitHub issue in a TypeScript repository. \
Before writing any code, write a short implementation plan (at most 40 lines, plain markdown) with these sections:
1. Files: the files you will create or change, and why.
2. Approach: how you will do it, naming the real functions and modules you will use or change.
3. Tests: for every acceptance criterion, the test that proves it (file and what it checks).
4. Out of scope: what you will not change (no reformatting or tidying of unrelated files).
Plan only what the issue asks for.`;

/** With a read-only session the writer opens the code first; without one it answers directly. */
export function writerSystemWithTools(maxTurns: number): string {
  const writeBy = Math.ceil((2 * maxTurns) / 3);
  return `${WRITER_BASE} \
Open the files you need first (read-only: Read, Glob, Grep) so the plan names real files and functions, \
then reply with the plan only. \
You have ${maxTurns} turns in total. Explore briefly and start writing the plan by turn ${writeBy} (about two thirds of your turns). \
If you are in your last 2 turns, stop exploring and reply with the plan using what you have.`;
}
const WRITER_SYSTEM = `${WRITER_BASE} Reply with the plan as text only: do not use any tools or read files.`;

const REVIEWER_SYSTEM = `You review an implementation plan before any code is written. \
Approve when it covers every acceptance criterion with a concrete test, stays within the issue's scope, \
and is feasible in this repository. Reject otherwise, with specific, actionable notes. \
Respond with a strict JSON object: { "verdict": "approve" | "reject", "notes": ["..."] }.`;

function issueText(issue: GitHubIssue): string {
  return `Issue #${issue.number} "${issue.title}"\n\n${issue.body.slice(0, MAX_ISSUE_BODY_LENGTH)}`;
}

/** The writer's plan for the issue, taking earlier reviewer notes into account. */
export async function writePlan(
  options: Pick<PlanIssueOptions, 'issue' | 'provider' | 'writer' | 'files' | 'write'> & { maxTurns?: number },
  feedback: string[] = [],
): Promise<string> {
  const files = (options.files ?? []).slice(0, MAX_PLAN_FILES);
  const parts = [issueText(options.issue)];
  if (files.length > 0) parts.push(`Repository files:\n${files.join('\n')}`);
  if (feedback.length > 0) {
    parts.push(`The plan reviewer rejected your last plan:\n${feedback.map((n) => `- ${n}`).join('\n')}\nWrite a new plan that addresses every note.`);
  }
  if (options.write) return (await options.write(writerSystemWithTools(options.maxTurns ?? DEFAULT_PLANNER_MAX_TURNS), parts.join('\n\n'))).trim();
  const response = await options.provider.complete({
    caller: 'worker',
    ticket: options.issue.number,
    model: options.writer.model,
    messages: [
      { role: 'system', content: WRITER_SYSTEM },
      { role: 'user', content: parts.join('\n\n') },
    ],
    effort: clampClaudeEffort(options.writer.effort),
  });
  return response.text.trim();
}

/** The plan reviewer's verdict on a plan; malformed output counts as a rejection. */
export async function reviewPlan(
  issue: GitHubIssue,
  plan: string,
  provider: ModelProvider,
  config: GenesisConfig,
): Promise<Verdict> {
  const role = config.roles.plan_reviewer ?? config.roles.reviewer;
  const response = await provider.complete({
    caller: 'reviewer',
    ticket: issue.number,
    model: role.model,
    messages: [
      { role: 'system', content: REVIEWER_SYSTEM },
      { role: 'user', content: `${issueText(issue)}\n\nPlan:\n${plan}` },
    ],
    effort: clampClaudeEffort(role.effort),
  });
  return parseVerdict(response.text) ?? { verdict: 'reject', notes: ['Plan reviewer returned a malformed verdict'] };
}

/** Write and review a plan, up to `maxRounds` times. */
export async function planIssue(options: PlanIssueOptions): Promise<PlanResult> {
  const maxRounds = Math.max(1, options.maxRounds ?? options.config.plan_review?.max_rounds ?? 2);
  const rounds: PlanRound[] = [];
  let feedback: string[] = [];
  for (let i = 0; i < maxRounds; i++) {
    await options.onStage?.('writing');
    const plan = await writePlan({ ...options, maxTurns: plannerMaxTurns(options.config) }, feedback);
    await options.onStage?.('reviewing');
    const verdict = await reviewPlan(options.issue, plan, options.provider, options.config);
    const round = { plan, verdict };
    rounds.push(round);
    options.onVerdict?.(round);
    if (verdict.verdict === 'approve') return { plan, approved: true, notes: verdict.notes, rounds };
    feedback = verdict.notes;
  }
  const last = rounds[rounds.length - 1]!;
  return { plan: last.plan, approved: false, notes: last.verdict.notes, rounds };
}

/** The brief handed to the worker: the plan, and the reviewer's notes when it was not approved. */
export function planBrief(result: PlanResult): string {
  if (result.approved) {
    return `Approved plan (follow it; if you must deviate, say why in your final message):\n${result.plan}`;
  }
  const notes = result.notes.map((n) => `- ${n}`).join('\n');
  return `Draft plan (the plan reviewer did not approve it; address these notes as you work):\n${notes}\n\nPlan:\n${result.plan}`;
}
