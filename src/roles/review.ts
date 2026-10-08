/**
 * Reviewer and critic roles for the Genesis Engine orchestrator.
 *
 * The reviewer reads the diff and checks for bugs and security issues.
 * The critic runs tests and judges the result against the issue requirements.
 * Both return a structured verdict: approve or reject with notes.
 * Malformed JSON output is retried once; if still malformed, rejected.
 * Model and effort come from config roles, with tier overrides applied.
 */

import type { GenesisConfig, RoleAssignment, TierName } from '../config/types.js';
import { clampClaudeEffort, type ModelProvider } from '../providers/types.js';
import type { GitHubIssue } from '../github/types.js';

/** Structured verdict returned by reviewer and critic. */
export interface Verdict {
  verdict: 'approve' | 'reject';
  notes: string[];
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

/** Truncate very large diffs with a clear marker. */
function truncateDiff(diff: string): string {
  if (diff.length <= MAX_DIFF_LENGTH) {
    return diff;
  }
  return diff.slice(0, MAX_DIFF_LENGTH) + '\n\n[... diff truncated ...]';
}

/** Parse JSON verdict from model output, returning undefined if malformed. */
export function parseVerdict(text: string): Verdict | undefined {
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
      const result: Verdict = {
        verdict: parsed.verdict,
        notes: parsed.notes,
      };
      if ('risk' in parsed && Array.isArray(parsed.risk)) {
        result.risk = parsed.risk.filter((r: unknown) => typeof r === 'string');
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

/**
 * Review a diff for bugs and security issues.
 *
 * @param issue the GitHub issue being worked on
 * @param diff the pull request diff
 * @param provider model provider
 * @param config orchestrator config
 * @param tier factory tier (bronze, silver, gold) for tier overrides
 * @returns verdict: approve, reject with notes, or reject on malformed output
 */
export async function reviewDiff(
  issue: GitHubIssue,
  diff: string,
  provider: ModelProvider,
  config: GenesisConfig,
  tier: TierName = 'silver',
  previousNotes: string[] = [],
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- placeholder until the prompt renders the verify output
  _testOutput?: string,
): Promise<Verdict> {
  const role = getEffectiveRole(config, 'reviewer', tier);
  const modelName = role.model;
  const effort = clampClaudeEffort(role.effort);

  const truncated = truncateDiff(diff);
  const systemPrompt = `You are a code reviewer for a software factory. \
Review the diff carefully for bugs, security issues, and violations of best practices. \
Respond with a strict JSON object: { "verdict": "approve" | "reject", "notes": ["note1", "note2"], "risk": ["risk1"] }. \
Notes explain your decision. Risk flags highlight security or operational concerns. \
Be concise and focus on real issues, not style preferences.`;

  const body = issue.body.slice(0, MAX_ISSUE_BODY_LENGTH);
  const userPrompt = `Review this change for issue #${issue.number} "${issue.title}".\n\nIssue body (the requirements):\n${body}\n\nDiff:\n${truncated}${previousNotesSection(previousNotes)}`;

  // First attempt
  let response = await provider.complete({
    caller: 'reviewer',
    ticket: issue.number,
    model: modelName,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    effort,
  });

  let verdict = parseVerdict(response.text);
  if (verdict) {
    return verdict;
  }

  // Retry once on malformed output
  response = await provider.complete({
    caller: 'reviewer',
    ticket: issue.number,
    model: modelName,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
      {
        role: 'assistant',
        content: response.text,
      },
      {
        role: 'user',
        content:
          'Your response was not valid JSON. Please respond with only a JSON object in the format: { "verdict": "approve" | "reject", "notes": ["..."], "risk": ["..."] }',
      },
    ],
    effort,
  });

  verdict = parseVerdict(response.text);
  if (verdict) {
    return verdict;
  }

  // Still malformed after retry: reject
  return {
    verdict: 'reject',
    notes: ['Reviewer returned malformed verdict (invalid JSON after retry)'],
  };
}

/**
 * Critique the test output and result against the issue requirements.
 *
 * @param issue the GitHub issue being worked on
 * @param diff the pull request diff
 * @param testOutput output from running the test suite
 * @param provider model provider
 * @param config orchestrator config
 * @param tier factory tier (bronze, silver, gold) for tier overrides
 * @returns verdict: approve, reject with notes, or reject on malformed output
 */
export async function critique(
  issue: GitHubIssue,
  diff: string,
  testOutput: string,
  provider: ModelProvider,
  config: GenesisConfig,
  tier: TierName = 'silver',
  previousNotes: string[] = [],
): Promise<Verdict> {
  const role = getEffectiveRole(config, 'critic', tier);
  const modelName = role.model;
  const effort = clampClaudeEffort(role.effort);

  const truncated = truncateDiff(diff);
  const systemPrompt = `You are a QA critic for a software factory. \
Judge whether the change fulfills the issue requirements by reviewing the diff and test output. \
Respond with a strict JSON object: { "verdict": "approve" | "reject", "notes": ["note1", "note2"], "risk": ["risk1"] }. \
Notes explain your decision and reference the specific requirements. \
Risk flags highlight operational or compliance concerns. \
Be concise and factual.`;

  const userPrompt = `Judge this change for issue #${issue.number} "${issue.title}":\n\nIssue body:\n${issue.body.slice(0, MAX_ISSUE_BODY_LENGTH)}\n\nDiff:\n${truncated}\n\nTest output:\n${testOutput}${previousNotesSection(previousNotes)}`;

  // First attempt
  let response = await provider.complete({
    caller: 'critic',
    ticket: issue.number,
    model: modelName,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    effort,
  });

  let verdict = parseVerdict(response.text);
  if (verdict) {
    return verdict;
  }

  // Retry once on malformed output
  response = await provider.complete({
    caller: 'critic',
    ticket: issue.number,
    model: modelName,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
      {
        role: 'assistant',
        content: response.text,
      },
      {
        role: 'user',
        content:
          'Your response was not valid JSON. Please respond with only a JSON object in the format: { "verdict": "approve" | "reject", "notes": ["..."], "risk": ["..."] }',
      },
    ],
    effort,
  });

  verdict = parseVerdict(response.text);
  if (verdict) {
    return verdict;
  }

  // Still malformed after retry: reject
  return {
    verdict: 'reject',
    notes: ['Critic returned malformed verdict (invalid JSON after retry)'],
  };
}

/**
 * The notes the last rejected round got, so a reviewer checks each one off instead of
 * starting fresh (and moving the goalposts). Empty when there are none.
 */
export function previousNotesSection(notes: string[]): string {
  if (notes.length === 0) return '';
  return (
    '\n\nNotes from the previous rejected round (the worker was asked to fix these). ' +
    'For each, say in your notes whether it is now addressed. Reject only for notes still open or ' +
    'for real problems this change introduced; do not raise new minor points about unchanged code.\n' +
    notes.map((n) => `- ${n}`).join('\n')
  );
}
