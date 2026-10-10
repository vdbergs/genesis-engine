/**
 * Plan review: before any code is written, the model that will do the work writes a
 * short plan, and the plan reviewer (`roles.plan_reviewer`) checks it against the issue.
 * A rejected plan goes back with the notes, up to `plan_review.max_rounds`.
 * Most rejected rounds on 2026-10-05 were for missing tests, unmet criteria and
 * out-of-scope changes; a plan that names a test for every acceptance criterion and
 * says what it will not touch catches those before a whole worker round is spent.
 *
 * A plan still rejected after the last round does not block the issue: the worker
 * goes ahead with the reviewer's notes, and the code review decides as before.
 *
 * The reviewer (2026-10-08 overhaul, `.genesis/manual/review-contract.md`): with Claude on the
 * subscription it runs in a read-only session that can open files (runAgentPlanReviewer), so it
 * checks the repository itself instead of asking for "confirm X exists". It blocks only on a
 * missed acceptance criterion, a missing test for one, out-of-scope work or a plan that is clearly
 * wrong in this repo, with at most 3 notes; everything else is a followup, handed to the worker as
 * optional advice. On round 2+ it sees its own earlier notes and the plan it rejected.
 */

import type { GenesisConfig, RoleAssignment } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import { clampClaudeEffort, type ModelProvider } from '../providers/types.js';
import { MAX_ISSUE_BODY_LENGTH } from './review.js';

/** Turns the read-only planner session gets when `planner.max_turns` is not set. */
export const DEFAULT_PLANNER_MAX_TURNS = 30;

/** The planner session's turn limit: the SDK limit and the prompt's budget line both use it. */
export function plannerMaxTurns(config: GenesisConfig): number {
  return config.planner?.max_turns ?? DEFAULT_PLANNER_MAX_TURNS;
}

/** Most repository paths listed for the planner, so it plans against real files. */
export const MAX_PLAN_FILES = 400;

/** Turns the read-only plan reviewer session gets. */
export const PLAN_REVIEWER_MAX_TURNS = 15;

/** Most blocking notes the plan reviewer may give (a prompt rule). */
export const MAX_PLAN_BLOCKING_NOTES = 3;

/** Characters of the previous plan shown to the reviewer on round 2+. */
const MAX_PREVIOUS_PLAN_LENGTH = 6000;

/** Why the plan reviewer may reject a plan: every reject carries one of these codes. */
export const PLAN_REJECT_REASONS = ['missing_acceptance', 'too_big', 'unclear_scope', 'duplicate', 'untested-acceptance', 'other'] as const;
export type PlanRejectReason = (typeof PLAN_REJECT_REASONS)[number];
/** The code a reject gets when the reviewer's reply has no valid one. */
export const FALLBACK_REJECT_REASON: PlanRejectReason = 'other';

export function isPlanRejectReason(value: unknown): value is PlanRejectReason {
  return PLAN_REJECT_REASONS.some((reason) => reason === value);
}

/** The plan reviewer's verdict: the same shape as the code reviewers' (`review.ts`). */
export interface PlanVerdict {
  verdict: 'approve' | 'reject' | 'split';
  /** Why it was rejected (only on a reject). */
  reason?: PlanRejectReason;
  /** Blocking problems only (empty on an approve). */
  notes: string[];
  /** Non-blocking advice: never a reason to reject; handed to the worker as optional. */
  followups: string[];
  /** The suggested child tickets (only on a `split`). */
  children?: SplitChild[];
}

/** A child ticket the plan reviewer suggests when one round cannot do the whole ticket. */
export interface SplitChild {
  title: string;
  /** The acceptance criteria this child takes. */
  acceptance: string[];
}

/** Fewest and most child tickets a `split` may suggest. */
export const MIN_SPLIT_CHILDREN = 2;
export const MAX_SPLIT_CHILDREN = 4;

export interface PlanRound {
  plan: string;
  verdict: PlanVerdict;
}

export interface PlanResult {
  /** The last plan written (approved or not). */
  plan: string;
  approved: boolean;
  /** The reviewer's blocking notes on the last plan (empty when approved). */
  notes: string[];
  /** The reviewer's non-blocking advice on the last plan. */
  followups: string[];
  rounds: PlanRound[];
  /** Set when the reviewer asked to split the ticket: the runner files these instead of building. */
  split?: SplitChild[];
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
  onVerdict?: (round: PlanRound, revision: number) => void;
  /** Called (and awaited) as each step starts, e.g. to move the ticket on the board. */
  onStage?: (stage: 'writing' | 'reviewing') => Promise<void> | void;
  /** Called when a written plan fails the shape check (attempt 1 or 2), before the reviewer would start. */
  onShapeRejected?: (errors: string[], attempt: number) => void;
  /**
   * Writes the plan in a read-only session that can open files (see runAgentPlanner).
   * Without it the plan is a single model call that sees only the file list.
   */
  write?: (system: string, prompt: string) => Promise<string>;
  /**
   * Reviews the plan in a read-only session that can open files (see runAgentPlanReviewer) and
   * returns the reviewer's reply (the JSON verdict). Without it, or when the session fails, the
   * review is a single model call (non-Claude and api_key setups).
   */
  review?: (system: string, prompt: string) => Promise<string>;
}

/** Most bullets in a plan's Build list, and most criteria in its Acceptance list. */
export const MAX_BUILD_BULLETS = 6;
export const MAX_ACCEPTANCE_CRITERIA = 5;

const WRITER_BASE = `You are the engineer about to work on a ticket (from the local board) in a TypeScript repository. \
Before writing any code, write a short implementation plan (at most 40 lines, plain markdown) with these sections:
1. Files: every file the plan will change or create, each as a backticked repo path (for example "src/a.ts" in backticks), one per line with a short why. A plan without this list is rejected.
2. Approach: how you will do it, naming the real functions and modules you will use or change.
3. Tests: for every acceptance criterion, the test file (*.test.ts) or test case that proves it and what it checks (a criterion with no named test is sent back), and the exact command that runs it on its own line as "Run:" followed by the backticked command (for example Run: \`npx vitest run src/x.test.ts\`).
4. Out of scope: what you will not change (no reformatting or tidying of unrelated files).
Also give a "Build" list (at most ${MAX_BUILD_BULLETS} bullets) and an "Acceptance" list (1-${MAX_ACCEPTANCE_CRITERIA} criteria), each under its own heading, as bullets; a plan without an Acceptance list is rejected.
Plan only what the ticket asks for.`;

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

function issueText(issue: GitHubIssue): string {
  return `Issue #${issue.number} "${issue.title}"\n\n${issue.body.slice(0, MAX_ISSUE_BODY_LENGTH)}`;
}

const bullets = (items: string[]): string => items.map((n) => `- ${n}`).join('\n');

/**
 * The writer's plan for the issue, taking the reviewer's last verdict into account:
 * `feedback` is its blocking notes (must address), `advice` its followups (optional).
 */
export async function writePlan(
  options: Pick<PlanIssueOptions, 'issue' | 'provider' | 'writer' | 'files' | 'write'> & { maxTurns?: number },
  feedback: string[] = [],
  advice: string[] = [],
  shapeProblems: string[] = [],
): Promise<string> {
  const files = (options.files ?? []).slice(0, MAX_PLAN_FILES);
  const parts = [issueText(options.issue)];
  if (files.length > 0) parts.push(`Repository files:\n${files.join('\n')}`);
  if (feedback.length > 0) {
    parts.push(
      `The plan reviewer rejected your last plan for these blocking problems:\n${bullets(feedback)}\nWrite a new plan that addresses every one of them.`,
    );
    if (advice.length > 0) {
      parts.push(`Optional advice from the plan reviewer (use it if it helps; it is not required):\n${bullets(advice)}`);
    }
  }
  if (shapeProblems.length > 0) {
    parts.push(
      `Your last plan failed the automatic plan check (not a reviewer) for these problems:\n${bullets(shapeProblems)}\nWrite a new plan that fixes every one of them.`,
    );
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

const REVIEWER_BAR = `You review an implementation plan for a ticket before any code is written. \
The bar is: a capable engineer could start work from this plan. \
Reject ONLY when the plan:
1. misses an acceptance criterion of the ticket,
2. has no test for an acceptance criterion,
3. changes things outside the ticket's scope,
4. is clearly infeasible or wrong in this repository (for example it relies on a module or function that does not exist, or contradicts how the code works), or
5. has no Files section listing the files it changes as backticked repo paths.
Use "split" instead when the plan shows the ticket cannot be done in one worker round of about 30 turns \
(many files across server and client, or several independent features): suggest ${MIN_SPLIT_CHILDREN}-${MAX_SPLIT_CHILDREN} child tickets, \
each with a title and the acceptance criteria it takes, in the order they should be built. \
Give at most ${MAX_PLAN_BLOCKING_NOTES} blocking notes, the most important first; each must be specific and actionable. \
Everything else (extra edge cases, requests for more detail, style, naming, caveats, docs, "worth considering", questions for the owner) goes in "followups": \
followups are optional advice for the engineer and never a reason to reject. \
When a requirement is ambiguous, accept any reasonable reading the plan states and put the question in followups.`;

/** The reasons the LLM reviewer may pick; untested-acceptance is decided by the deterministic check only. */
const REVIEWER_REASONS = PLAN_REJECT_REASONS.filter((reason) => reason !== 'untested-acceptance');

const REVIEWER_REPLY = `Reply with only a strict JSON object: \
{ "verdict": "approve" | "reject" | "split", "notes": ["blocking problem", ...], "followups": ["optional advice", ...], \
"reason": "${REVIEWER_REASONS.join('" | "')}", \
"children": [{ "title": "Part 1: ...", "acceptance": ["criterion", ...] }, ...] }. \
"notes" holds blocking problems only and is empty when you approve. "reason" is required on a "reject" (the main reason) and left out otherwise. \
"children" is only for "split" (then "notes" says why).`;

/** The reviewer's system prompt; with a read-only session it checks the repository itself. */
export function planReviewerSystem(withTools: boolean, maxTurns = PLAN_REVIEWER_MAX_TURNS): string {
  const access = withTools
    ? `You are in a read-only session in the repository (Read, Glob, Grep). \
When the plan names files, functions or modules, open or search for them yourself to check they exist and work as the plan assumes: \
never ask anyone to "confirm X exists" or "verify Y"; check it yourself, or drop the point. \
Keep it short: you have ${maxTurns} turns in total; check only what decides the verdict and reply by turn ${Math.ceil((2 * maxTurns) / 3)}.`
    : `You cannot open files. Never reject because you cannot verify that a file or function exists, \
and never ask anyone to "confirm X exists": if you doubt it, say so in followups.`;
  return `${REVIEWER_BAR}\n\n${access}\n\n${REVIEWER_REPLY}`;
}

/** The reviewer's user prompt: the ticket and plan, and on round 2+ its own earlier review. */
export function planReviewerPrompt(issue: GitHubIssue, plan: string, previous?: PlanRound): string {
  const parts = [issueText(issue)];
  if (previous) {
    const earlierPlan =
      previous.plan.length > MAX_PREVIOUS_PLAN_LENGTH ? `${previous.plan.slice(0, MAX_PREVIOUS_PLAN_LENGTH)}\n[...]` : previous.plan;
    parts.push(
      `You reviewed an earlier plan for this ticket and rejected it. That plan was:\n${earlierPlan}`,
      `Your blocking notes on it were:\n${bullets(previous.verdict.notes)}`,
    );
    if (previous.verdict.followups.length > 0) {
      parts.push(`Your followups (optional advice) on it were:\n${bullets(previous.verdict.followups)}`);
    }
    parts.push(
      'Below is the revised plan. Check each of your earlier blocking notes: is it fixed or not? ' +
        'Put in "notes" only the earlier notes that are still not addressed (say which one and why). ' +
        'Do not contradict your earlier notes. Do not add new non-blocking points. ' +
        'Reject only for an earlier note that is still open or a new problem that clearly meets the blocking bar; ' +
        'if every earlier note is addressed, approve.',
    );
  }
  parts.push(`Plan:\n${plan}`);
  return parts.join('\n\n');
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((n) => typeof n === 'string')) return undefined;
  return (value as string[]).map((n) => n.trim()).filter((n) => n !== '');
}

/** The 2-4 valid children of a `split` reply, or undefined when any is malformed. */
function splitChildren(value: unknown): SplitChild[] | undefined {
  if (!Array.isArray(value) || value.length < MIN_SPLIT_CHILDREN || value.length > MAX_SPLIT_CHILDREN) return undefined;
  const children: SplitChild[] = [];
  for (const raw of value as unknown[]) {
    if (typeof raw !== 'object' || raw === null) return undefined;
    const child = raw as { title?: unknown; acceptance?: unknown };
    if (typeof child.title !== 'string' || child.title.trim() === '') return undefined;
    const acceptance = stringArray(child.acceptance);
    if (!acceptance || acceptance.length === 0) return undefined;
    children.push({ title: child.title.trim(), acceptance });
  }
  return children;
}

/**
 * Parse the plan reviewer's JSON reply. `followups` is optional (older replies have none).
 * A rejection without a blocking note is an approval (a reject needs a reason), and an
 * approval's notes are kept as followups. Undefined when the reply is not a verdict.
 */
export function parsePlanVerdict(text: string): PlanVerdict | undefined {
  const json = text.match(/\{[\s\S]*\}/);
  if (!json) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json[0]);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const fields = parsed as { verdict?: unknown; notes?: unknown; followups?: unknown; children?: unknown; reason?: unknown };
  if (fields.verdict !== 'approve' && fields.verdict !== 'reject' && fields.verdict !== 'split') return undefined;
  const notes = stringArray(fields.notes);
  if (!notes) return undefined;
  const followups = stringArray(fields.followups) ?? [];
  if (fields.verdict === 'split') {
    const children = splitChildren(fields.children);
    return children ? { verdict: 'split', notes, followups, children } : undefined;
  }
  if (fields.verdict === 'approve' || notes.length === 0) {
    return { verdict: 'approve', notes: [], followups: fields.verdict === 'approve' ? [...notes, ...followups] : followups };
  }
  // A reject with a missing or unknown reason code is still a reject: it counts as 'other'.
  return { verdict: 'reject', reason: isPlanRejectReason(fields.reason) ? fields.reason : FALLBACK_REJECT_REASON, notes, followups };
}

export interface ReviewPlanOptions {
  /** The previous round (the rejected plan and its verdict), so the reviewer stays consistent. */
  previous?: PlanRound;
  /** The read-only session reviewer; see {@link PlanIssueOptions.review}. */
  review?: PlanIssueOptions['review'];
}

const NO_FILES_NOTE =
  'The plan has no Files section: list every file the plan will change as backticked repo paths (for example `src/a.ts`), one per line.';

/** The plan reviewer's verdict on a plan; malformed output counts as a rejection. */
export async function reviewPlan(
  issue: GitHubIssue,
  plan: string,
  provider: ModelProvider,
  config: GenesisConfig,
  options: ReviewPlanOptions = {},
): Promise<PlanVerdict> {
  if (plannedFiles(plan).length === 0) return { verdict: 'reject', notes: [NO_FILES_NOTE], followups: [] };
  const untested = untestedAcceptance(issue.body, plan);
  if (untested.length > 0) {
    const notes = untested.map((criterion) => `No test is named for the acceptance criterion "${criterion}": in the Tests section, name the test file (*.test.ts) or test case that checks it.`);
    return { verdict: 'reject', reason: 'untested-acceptance', notes, followups: [] };
  }
  const prompt = planReviewerPrompt(issue, plan, options.previous);
  let text: string | undefined;
  if (options.review) {
    try {
      text = await options.review(planReviewerSystem(true), prompt);
    } catch (error) {
      // A failed session (turn limit, crash) must not lose the plan: review with a single call.
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`Issue #${issue.number}: plan reviewer session failed, reviewing with a single call: ${reason}`);
    }
  }
  if (text === undefined) {
    const role = config.roles.plan_reviewer ?? config.roles.reviewer;
    const response = await provider.complete({
      caller: 'reviewer',
      ticket: issue.number,
      model: role.model,
      messages: [
        { role: 'system', content: planReviewerSystem(false) },
        { role: 'user', content: prompt },
      ],
      effort: clampClaudeEffort(role.effort),
    });
    text = response.text;
  }
  return parsePlanVerdict(text) ?? { verdict: 'reject', reason: FALLBACK_REJECT_REASON, notes: ['Plan reviewer returned a malformed verdict'], followups: [] };
}

/** Write and review a plan, up to `maxRounds` times. */
export async function planIssue(options: PlanIssueOptions): Promise<PlanResult> {
  const maxRounds = Math.max(1, options.maxRounds ?? options.config.plan_review?.max_rounds ?? 2);
  const rounds: PlanRound[] = [];
  for (let i = 0; i < maxRounds; i++) {
    const previous = rounds.at(-1);
    await options.onStage?.('writing');
    const writeOptions = { ...options, maxTurns: plannerMaxTurns(options.config) };
    let plan = await writePlan(writeOptions, previous?.verdict.notes ?? [], previous?.verdict.followups ?? []);
    // A deterministic shape check before any reviewer session: one retry, which does not use up a round.
    let shape = validatePlanShape(plan);
    if (!shape.ok) {
      options.onShapeRejected?.(shape.errors, 1);
      await options.onStage?.('writing');
      plan = await writePlan(writeOptions, previous?.verdict.notes ?? [], previous?.verdict.followups ?? [], shape.errors);
      shape = validatePlanShape(plan);
      if (!shape.ok) {
        options.onShapeRejected?.(shape.errors, 2);
        return { plan, approved: false, notes: shape.errors, followups: [], rounds };
      }
    }
    await options.onStage?.('reviewing');
    const verdict = await reviewPlan(options.issue, plan, options.provider, options.config, { previous, review: options.review });
    const round = { plan, verdict };
    rounds.push(round);
    options.onVerdict?.(round, i + 1);
    if (verdict.verdict === 'split') {
      return { plan, approved: false, notes: verdict.notes, followups: verdict.followups, rounds, split: verdict.children };
    }
    if (verdict.verdict === 'approve') return { plan, approved: true, notes: [], followups: verdict.followups, rounds };
  }
  const last = rounds[rounds.length - 1]!;
  return { plan: last.plan, approved: false, notes: last.verdict.notes, followups: last.verdict.followups, rounds };
}

/**
 * The brief handed to the worker: the approved plan with the reviewer's optional advice, or a
 * draft the reviewer did not approve, with its blocking notes to address.
 */
export function planBrief(result: PlanResult): string {
  const advice = result.followups.length > 0 ? `\n\nAdvice from the plan reviewer (optional):\n${bullets(result.followups)}` : '';
  if (result.approved) {
    return `Approved plan (follow it; if you must deviate, say why in your final message):\n${result.plan}${advice}`;
  }
  return `Draft plan (the plan reviewer did not approve it; you must address these notes as you work):\n${bullets(result.notes)}\n\nPlan:\n${result.plan}${advice}`;
}

const STOP_WORDS = new Set(['that', 'this', 'with', 'from', 'when', 'then', 'into', 'than', 'have', 'each', 'does', 'which', 'there', 'their', 'should', 'would', 'test', 'tests']);

/** Lowercased key words (4+ letters or digits, not filler) cut to 5 characters, so "returns" matches "returned". */
function keyWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  return new Set(words.filter((word) => !STOP_WORDS.has(word)).map((word) => word.slice(0, 5)));
}

/** The bullets under the ticket's "## Acceptance criteria" heading; Owner checks are a separate section and not included. */
function acceptanceCriteria(body: string): string[] {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => /^#{1,6}\s*acceptance criteria\b/i.test(line));
  if (start === -1) return [];
  const criteria: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    const match = /^\s*[-*]\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/.exec(line);
    if (match) criteria.push(match[1]!);
  }
  return criteria;
}

/** The lines of the plan's "Tests" section that name a test file or a test case. */
function plannedTestLines(plan: string): string[] {
  const lines = plan.split('\n');
  const start = lines.findIndex((line) => /^\s*(?:#+\s*|\d+[.)]\s*)?(?:\*\*|__)?tests\b/i.test(line));
  if (start === -1) return [];
  const found: string[] = [];
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (i > start && /^\s*(?:#+\s|\d+[.)]\s)/.test(line)) break;
    if (/\.(?:test|spec)\.[cm]?[jt]sx?\b|\b(?:it|test)\(|\btest case\b/i.test(line)) found.push(line);
  }
  return found;
}

/**
 * The ticket's acceptance criteria that no line of the plan's Tests section covers. A criterion is
 * covered when a line naming a test file or case shares at least two of its key words (one when it
 * has only one). Owner checks are not acceptance criteria and are never flagged.
 */
export function untestedAcceptance(body: string, plan: string): string[] {
  const testLines = plannedTestLines(plan).map(keyWords);
  return acceptanceCriteria(body).filter((criterion) => {
    const words = keyWords(criterion);
    if (words.size === 0) return false;
    const need = Math.min(2, words.size);
    return !testLines.some((line) => [...words].filter((word) => line.has(word)).length >= need);
  });
}

/** The commands in the plan's "Tests" section: backticked commands on `Run:` lines, deduped and capped. */
export function plannedTestCommands(plan: string, max = 5): string[] {
  const lines = plan.split('\n');
  const start = lines.findIndex((line) => /^\s*(?:#+\s*|\d+[.)]\s*)?(?:\*\*|__)?tests\b/i.test(line));
  if (start === -1) return [];
  const commands = new Set<string>();
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (i > start && /^\s*(?:#+\s|\d+[.)]\s)/.test(line)) break;
    const match = /\bRun:\s*`([^`]+)`/i.exec(line);
    if (match) commands.add(match[1]!.trim());
  }
  return [...commands].slice(0, max);
}

/**
 * The repo paths in the plan's "Files" section (up to the next numbered or headed section): backticked
 * paths, and bare paths at the start of a bullet. Accepts "Files", "**Files to change**", "### Files" and "Files:".
 */
export function plannedFiles(plan: string): string[] {
  const lines = plan.split('\n');
  const start = lines.findIndex((line) => /^\s*(?:#+\s*|\d+[.)]\s*)?(?:\*\*|__)?files\b/i.test(line));
  if (start === -1) return [];
  const paths = new Set<string>();
  const add = (raw: string): void => {
    const path = raw.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
    if (/[\w-]\.\w+$/.test(path) && !path.includes('(')) paths.add(path.toLowerCase());
  };
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (i > start && /^\s*(?:#+\s|\d+[.)]\s)/.test(line)) break;
    for (const match of line.matchAll(/`([^`\s]+)`/g)) add(match[1]!);
    const bare = /^\s*[-*]\s+([^\s`*:,]+\/[^\s`*:,]+|[^\s`*:,/]+\.\w+)(?:[\s:,]|$)/.exec(line);
    if (bare) add(bare[1]!);
  }
  return [...paths];
}

/** The top-level numbered or bulleted steps under the plan's "Approach" heading (0 when there is none). */
export function planStepCount(plan: string): number {
  const lines = plan.split('\n');
  const start = lines.findIndex((line) => /^\s*(?:#+\s*|\d+[.)]\s*|[*][*])?approach\b/i.test(line));
  if (start === -1) return 0;
  let steps = 0;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*#+\s/.test(line)) break;
    if (/^(?:\d+[.)]|[-*])\s+\S/.test(line)) steps += 1;
  }
  return steps;
}

export type PlanShapeResult = { ok: true } | { ok: false; errors: string[] };

const SECTION_START = /^\s*(?:#+\s*|\d+[.)]\s*)?(?:\*\*|__)?(?:files|approach|tests|out of scope|build|acceptance)\b/i;

/** The top-level bullets under the first heading matching `heading` (0 items when there is no such heading). */
function sectionItems(plan: string, heading: RegExp): number {
  const lines = plan.split('\n');
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return 0;
  let items = 0;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*#+\s/.test(line) || SECTION_START.test(line)) break;
    if (/^(?:\d+[.)]|[-*])\s+\S/.test(line)) items += 1;
  }
  return items;
}

/**
 * A cheap check of the plan text before any reviewer session: the plan's own "Acceptance" list
 * (not the ticket's criteria) must be non-empty and have at most {@link MAX_ACCEPTANCE_CRITERIA} items,
 * and its "Build" list at most {@link MAX_BUILD_BULLETS} bullets. Headings are matched like
 * `planStepCount` does (case-insensitive, `##`, numbered or bold).
 */
export function validatePlanShape(plan: string): PlanShapeResult {
  const build = sectionItems(plan, /^\s*(?:#+\s*|\d+[.)]\s*)?(?:\*\*|__)?build\b/i);
  const acceptance = sectionItems(plan, /^\s*(?:#+\s*|\d+[.)]\s*)?(?:\*\*|__)?acceptance\b/i);
  const errors: string[] = [];
  if (acceptance === 0) errors.push('missing_acceptance: the plan has no Acceptance list; add a heading "Acceptance" with one bullet per criterion');
  if (build > MAX_BUILD_BULLETS) errors.push(`too_many_build_bullets: ${build} Build bullets, at most ${MAX_BUILD_BULLETS} allowed`);
  if (acceptance > MAX_ACCEPTANCE_CRITERIA) {
    errors.push(`too_many_acceptance: ${acceptance} Acceptance criteria, at most ${MAX_ACCEPTANCE_CRITERIA} allowed`);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true };
}
