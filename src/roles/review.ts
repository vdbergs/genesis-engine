/**
 * Reviewer and critic roles for the Genesis Engine orchestrator.
 *
 * The reviewer reads the diff and checks for bugs, regressions and security problems.
 * The critic judges the change against the ticket's acceptance criteria.
 * Both return a structured verdict: approve or reject with blocking notes, plus
 * non-blocking followups. Both hold the same blocking bar (BLOCKING_BAR).
 * Malformed JSON output is retried once; if still malformed, rejected.
 * Model and effort come from config roles, with tier overrides applied.
 */

import type { GenesisConfig, RoleAssignment, TierName } from '../config/types.js';
import { clampClaudeEffort, type ClaudeEffort, type ModelProvider } from '../providers/types.js';
import type { GitHubIssue } from '../github/types.js';

/**
 * Structured verdict returned by the reviewer, the critic and the plan reviewer.
 * `notes` are blocking problems only; `followups` are non-blocking points (nits,
 * nice-to-haves, owner questions) that never justify a reject.
 */
export interface ReviewVerdict {
  verdict: 'approve' | 'reject';
  /** Blocking problems only (empty on a clean approve). */
  notes: string[];
  /** Non-blocking: nits, nice-to-haves, owner questions; never a reason to reject. */
  followups: string[];
  risk?: string[];
}

/**
 * The older verdict shape, without a required `followups`. Every `ReviewVerdict` is one;
 * kept so code that builds a verdict by hand keeps compiling.
 */
export interface Verdict {
  verdict: 'approve' | 'reject';
  notes: string[];
  followups?: string[];
  risk?: string[];
}

/**
 * Maximum diff characters sent to the reviewer and critic (about 50k tokens).
 * Sonnet and Opus have 1M-token windows. The old 8,000 limit showed them under a fifth
 * of a typical 1,000-line change, so every large issue was rejected (#95, #113).
 */
export const MAX_DIFF_LENGTH = 200_000;

/** Maximum issue-body characters sent with a review. */
export const MAX_ISSUE_BODY_LENGTH = 20_000;

/** Maximum test-output characters sent with a review: the tail, where the summaries are. */
export const MAX_TEST_OUTPUT_LENGTH = 8_000;

/** Truncate very large diffs with a clear marker. */
function truncateDiff(diff: string): string {
  if (diff.length <= MAX_DIFF_LENGTH) {
    return diff;
  }
  return diff.slice(0, MAX_DIFF_LENGTH) + '\n\n[... diff truncated ...]';
}

/** Keep the tail of long test output (the summary lines are at the end). */
export function tailTestOutput(output: string): string {
  if (output.length <= MAX_TEST_OUTPUT_LENGTH) return output;
  return '[... earlier output trimmed ...]\n' + output.slice(-MAX_TEST_OUTPUT_LENGTH);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * Parse a JSON verdict from model output, returning undefined if malformed.
 * A reply without `followups` gets []. A reject without any notes has no blocking
 * reason, so it becomes an approve (followups kept).
 */
export function parseVerdict(text: string): ReviewVerdict | undefined {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return undefined;

  try {
    const parsed = JSON.parse(jsonMatch[0]) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'verdict' in parsed &&
      (parsed.verdict === 'approve' || parsed.verdict === 'reject') &&
      'notes' in parsed &&
      Array.isArray(parsed.notes) &&
      parsed.notes.every((n: unknown) => typeof n === 'string')
    ) {
      const notes = parsed.notes as string[];
      const result: ReviewVerdict = {
        verdict: parsed.verdict === 'reject' && notes.length === 0 ? 'approve' : parsed.verdict,
        notes,
        followups: 'followups' in parsed ? stringList(parsed.followups) : [],
      };
      if ('risk' in parsed && Array.isArray(parsed.risk)) {
        result.risk = stringList(parsed.risk);
      }
      return result;
    }
  } catch {
    // parsing failed, return undefined
  }
  return undefined;
}

/**
 * Get the effective role assignment, applying tier overrides if present.
 * For reviewers, tier overrides are in `tiers[tier].reviewer`.
 * For critics, tier overrides are in `tiers[tier].critic`.
 */
export function getEffectiveRole(
  config: GenesisConfig,
  roleName: 'reviewer' | 'critic',
  tier: TierName,
): RoleAssignment {
  const baseRole = config.roles[roleName];
  if (roleName === 'critic') {
    const tierOverride = config.tiers[tier].critic;
    return tierOverride || baseRole;
  }
  if (roleName === 'reviewer') {
    const tierOverride = config.tiers[tier].reviewer;
    return tierOverride || baseRole;
  }
  return baseRole;
}

/** The JSON shape both review prompts ask for. */
const VERDICT_FORMAT =
  '{ "verdict": "approve" | "reject", "notes": ["blocking problem"], "followups": ["non-blocking point"], "risk": ["risk"] }';

/** The blocking bar the reviewer and the critic share. */
export const BLOCKING_BAR = `The engineers doing the work are capable models. The bar is: would a senior engineer merge this, with comments?

Reject ONLY for:
- a bug or a regression,
- an acceptance criterion that is not met,
- a missing test for an acceptance criterion,
- a security problem,
- changes outside the ticket's scope.

Everything else is a followup, and the verdict is approve: style, naming, extra edge cases, docs, "worth considering", and anything you cannot verify from what you were given.
The full verify (typecheck, lint, tests, build) and, for client/ changes, the browser tests already ran and passed before you see this change. Never ask for evidence of them.
If a requirement is ambiguous, accept any reasonable reading the worker chose and put the question in followups for the owner.
If you are given your blocking notes from the last round, say for each one whether it is fixed or still open. Do not raise new non-blocking points about code the change did not touch.`;

/** System prompt for the reviewer. */
export const REVIEWER_SYSTEM_PROMPT = `You are the code reviewer in a software factory. You get a ticket, its diff and the output of the checks that already passed.
Focus on correctness, regressions, security, and tests for the acceptance criteria.

${BLOCKING_BAR}

Reply with only a JSON object: ${VERDICT_FORMAT}
"notes" holds blocking problems only (empty when you approve); every other point goes in "followups". "risk" flags security or operational concerns. Be concise.`;

/** System prompt for the critic. */
export const CRITIC_SYSTEM_PROMPT = `You are the QA critic in a software factory. You get a ticket, its diff and the output of the checks that already passed.
Judge whether the change meets each acceptance criterion of the ticket, from the diff and the test output. Name the criterion in any blocking note.

${BLOCKING_BAR}

Reply with only a JSON object: ${VERDICT_FORMAT}
"notes" holds blocking problems only (empty when you approve); every other point goes in "followups". "risk" flags operational or compliance concerns. Be concise.`;

/** Ask the model for a verdict, retrying once on malformed JSON; still malformed rejects. */
async function judge(
  caller: 'reviewer' | 'critic',
  label: string,
  ticket: number,
  role: RoleAssignment,
  systemPrompt: string,
  userPrompt: string,
  provider: ModelProvider,
): Promise<ReviewVerdict> {
  const model = role.model;
  const effort: ClaudeEffort = clampClaudeEffort(role.effort);
  const messages = [
    { role: 'system' as const, content: systemPrompt },
    { role: 'user' as const, content: userPrompt },
  ];

  let response = await provider.complete({ caller, ticket, model, messages, effort });
  let verdict = parseVerdict(response.text);
  if (verdict) return verdict;

  // Retry once on malformed output
  response = await provider.complete({
    caller,
    ticket,
    model,
    messages: [
      ...messages,
      { role: 'assistant', content: response.text },
      { role: 'user', content: `Your response was not valid JSON. Reply with only a JSON object in the format: ${VERDICT_FORMAT}` },
    ],
    effort,
  });
  verdict = parseVerdict(response.text);
  if (verdict) return verdict;

  // Still malformed after retry: reject
  return {
    verdict: 'reject',
    notes: [`${label} returned malformed verdict (invalid JSON after retry)`],
    followups: [],
  };
}

/** The ticket and diff both review prompts carry. */
function ticketSection(issue: GitHubIssue, diff: string): string {
  return (
    `Ticket #${issue.number} "${issue.title}".\n\n` +
    `Ticket body (the requirements):\n${issue.body.slice(0, MAX_ISSUE_BODY_LENGTH)}\n\n` +
    `Diff:\n${truncateDiff(diff)}`
  );
}

/** The tail of the verify output, which passed. Empty when there is none. */
function checksSection(testOutput: string | undefined): string {
  if (!testOutput?.trim()) return '';
  return `\n\nChecks already run (all passed):\n${tailTestOutput(testOutput)}`;
}

/**
 * Review a diff for bugs, regressions and security problems.
 *
 * @param issue the ticket being worked on
 * @param diff the change's diff
 * @param provider model provider
 * @param config orchestrator config
 * @param tier factory tier (bronze, silver, gold) for tier overrides
 * @param openNotes this reviewer's own blocking notes from earlier rounds that are still open
 * @param testOutput the worker's verify output (and browser-test tail), which passed
 * @returns verdict: approve, reject with blocking notes, or reject on malformed output
 */
export async function reviewDiff(
  issue: GitHubIssue,
  diff: string,
  provider: ModelProvider,
  config: GenesisConfig,
  tier: TierName = 'silver',
  openNotes: string[] = [],
  testOutput?: string,
): Promise<ReviewVerdict> {
  const role = getEffectiveRole(config, 'reviewer', tier);
  const userPrompt =
    `Review this change.\n\n${ticketSection(issue, diff)}` +
    `${checksSection(testOutput)}${previousNotesSection(openNotes)}`;
  return judge('reviewer', 'Reviewer', issue.number, role, REVIEWER_SYSTEM_PROMPT, userPrompt, provider);
}

/**
 * Judge a change against the ticket's acceptance criteria.
 *
 * @param issue the ticket being worked on
 * @param diff the change's diff
 * @param testOutput the worker's verify output (and browser-test tail), which passed
 * @param provider model provider
 * @param config orchestrator config
 * @param tier factory tier (bronze, silver, gold) for tier overrides
 * @param openNotes this critic's own blocking notes from earlier rounds that are still open
 * @returns verdict: approve, reject with blocking notes, or reject on malformed output
 */
export async function critique(
  issue: GitHubIssue,
  diff: string,
  testOutput: string,
  provider: ModelProvider,
  config: GenesisConfig,
  tier: TierName = 'silver',
  openNotes: string[] = [],
): Promise<ReviewVerdict> {
  const role = getEffectiveRole(config, 'critic', tier);
  const userPrompt =
    `Judge this change against the ticket's acceptance criteria.\n\n${ticketSection(issue, diff)}` +
    `${checksSection(testOutput)}${previousNotesSection(openNotes)}`;
  return judge('critic', 'Critic', issue.number, role, CRITIC_SYSTEM_PROMPT, userPrompt, provider);
}

/**
 * This role's own blocking notes from the last round that are still open, so it checks
 * each one off instead of starting fresh (and moving the goalposts). Empty when there are none.
 */
export function previousNotesSection(openNotes: string[]): string {
  if (openNotes.length === 0) return '';
  return (
    '\n\nYour blocking notes from the last round (check each: fixed or still open). ' +
    'Reject only for a note still open or a new blocking problem this change introduced.\n' +
    openNotes.map((n) => `- ${n}`).join('\n')
  );
}
