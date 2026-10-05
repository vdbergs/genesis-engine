/**
 * Chores role: commit messages and PR descriptions from a local model.
 *
 * Commit messages and PR descriptions happen on every change and must be fast
 * and cheap. This role calls the chores model (Qwen 3.5 9B by default) through
 * the provider registry to generate them. Input diffs are trimmed to fit the
 * model's num_ctx so a local model never silently overflows context.
 *
 * Output is validated: a commit subject of 72 characters or less, a non-empty
 * body, and a PR description that includes "Closes #N". If the model output is
 * unusable, falls back to a simple template so a chore never blocks a commit.
 *
 * Plan role: Worker small chores (Qwen 3.5 9B, no effort).
 * Principle: happens on every change; must be instant and free.
 */

import type { RoleAssignment, ModelDefinition } from '../config/types.js';
import type { ModelProvider } from '../providers/types.js';

/** Issue info for commit/PR generation. */
export interface Issue {
  number: number;
  title: string;
  body: string;
}

/** Commit message split into subject and body. */
export interface CommitMessage {
  subject: string;
  body: string;
}

/** Generated commit message and PR description. */
export interface ChoresOutput {
  commit: CommitMessage;
  prDescription: string;
}

/**
 * Trim a diff to fit within a context window budget.
 *
 * Keeps leading stats and the most relevant hunks, dropping lines from the
 * middle to stay under the byte budget. Each hunk boundary is preserved.
 */
export function trimDiffToContext(
  diff: string,
  numCtx: number,
  estimatedTokensPerByte: number = 0.25,
): string {
  const budgetBytes = Math.floor(numCtx * estimatedTokensPerByte);

  if (diff.length <= budgetBytes) {
    return diff;
  }

  const lines = diff.split('\n');
  const result: string[] = [];
  let currentSize = 0;
  let inHunk = false;

  // Add lines until we exceed budget, preserving hunk structure
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineSize = line.length + 1; // +1 for newline

    // Always keep header lines (diff, index, ---, +++)
    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line === '--- /dev/null' ||
      line === '+++ /dev/null' ||
      line.startsWith('---') ||
      line.startsWith('+++') ||
      line.startsWith('@@')
    ) {
      result.push(line);
      currentSize += lineSize;
      if (line.startsWith('@@')) {
        inHunk = true;
      }
      continue;
    }

    // For content lines, check if adding this line would exceed budget
    if (inHunk && currentSize + lineSize > budgetBytes) {
      // Stop here and add truncation marker
      if (result.length > 5) {
        result.push('... (diff trimmed to fit context) ...');
      }
      break;
    }

    result.push(line);
    currentSize += lineSize;
  }

  return result.join('\n');
}

/**
 * Parse a commit message string into subject and body.
 *
 * Subject is the first line (up to 72 chars).
 * Body is everything after the first blank line.
 */
export function parseCommitMessage(text: string): CommitMessage {
  const lines = text.split('\n');
  let subject = lines[0] || '';

  // Trim subject to 72 chars if needed
  if (subject.length > 72) {
    subject = subject.substring(0, 72).trim();
  }

  // Find body (after first blank line)
  let bodyStart = 1;
  while (bodyStart < lines.length && lines[bodyStart]?.trim() === '') {
    bodyStart++;
  }

  const body = lines.slice(bodyStart).join('\n').trim();

  return { subject, body };
}

/**
 * Generate a commit message for a given diff and issue.
 *
 * Calls the chores model to summarize the change. If the model returns
 * something unusable (no body, no subject), falls back to a template based on
 * the issue title and files changed.
 */
export async function writeCommitMessage(
  diff: string,
  issue: Issue,
  provider: ModelProvider,
  roleConfig: RoleAssignment,
  modelDef: ModelDefinition,
): Promise<CommitMessage> {
  // Trim diff to fit the model's context window
  const trimmedDiff = trimDiffToContext(
    diff,
    modelDef.num_ctx ?? 131072, // Default to Qwen's context size
  );

  const prompt = `You are generating a commit message for this GitHub issue change.

Issue #${issue.number}: ${issue.title}
${issue.body ? `Description: ${issue.body}\n` : ''}
Diff:
\`\`\`
${trimmedDiff}
\`\`\`

Write a commit message with:
- First line: a concise subject (under 72 characters)
- Blank line
- Body: explain the why and what, 2-3 sentences

Return ONLY the commit message, no other text.`;

  try {
    const response = await provider.complete({
      caller: 'chores',
      model: roleConfig.model,
      messages: [
        {
          role: 'system',
          content:
            'You are writing concise, clear commit messages that explain the purpose of a change.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
    });

    const msg = parseCommitMessage(response.text);

    // Validate: subject and body must both be present
    if (!msg.subject || !msg.body) {
      return generateCommitFallback(issue, diff);
    }

    return msg;
  } catch {
    return generateCommitFallback(issue, diff);
  }
}

/**
 * Fallback commit message when the model fails or returns invalid output.
 *
 * Uses the issue title and a summary of changed files.
 */
function generateCommitFallback(issue: Issue, diff: string): CommitMessage {
  const fileLines = diff
    .split('\n')
    .filter((line) => line.startsWith('diff --git'))
    .slice(0, 5)
    .map((line) => {
      const match = line.match(/b\/(.+)$/);
      return match ? match[1] : '';
    })
    .filter(Boolean);

  const filesStr = fileLines.length > 0 ? ` (${fileLines.join(', ')})` : '';
  const subject = `fix(#${issue.number}): ${issue.title.substring(0, 65 - filesStr.length)}`;

  return {
    subject: subject.substring(0, 72),
    body: `Resolves #${issue.number}.`,
  };
}

/**
 * Generate a PR description for a given diff, issue, and optional notes.
 *
 * Calls the chores model to create a well-formatted PR description.
 * The output must include "Closes #N" or it falls back to a template.
 */
export async function writePrDescription(
  diff: string,
  issue: Issue,
  provider: ModelProvider,
  roleConfig: RoleAssignment,
  modelDef: ModelDefinition,
  notes?: string,
): Promise<string> {
  // Trim diff to fit the model's context window
  const trimmedDiff = trimDiffToContext(
    diff,
    modelDef.num_ctx ?? 131072, // Default to Qwen's context size
  );

  let prompt = `You are generating a GitHub PR description for this issue resolution.

Issue #${issue.number}: ${issue.title}
${issue.body ? `Description: ${issue.body}\n` : ''}`;

  if (notes) {
    prompt += `\nNotes: ${notes}\n`;
  }

  prompt += `Diff:
\`\`\`
${trimmedDiff}
\`\`\`

Write a PR description that:
- Opens with a one-line summary (what changed)
- Includes "Closes #${issue.number}" on its own line
- Has 2-3 bullet points explaining why this change matters
- Mentions any testing approach if relevant

Return ONLY the PR description, no other text.`;

  try {
    const response = await provider.complete({
      caller: 'chores',
      model: roleConfig.model,
      messages: [
        {
          role: 'system',
          content:
            'You are writing clear, concise GitHub PR descriptions that help reviewers understand the change.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
    });

    const description = response.text.trim();

    // Validate: must include "Closes #N"
    if (description.includes(`Closes #${issue.number}`)) {
      return description;
    }

    return generatePrDescriptionFallback(issue, diff);
  } catch {
    return generatePrDescriptionFallback(issue, diff);
  }
}

/**
 * Fallback PR description when the model fails or returns invalid output.
 *
 * Uses the issue title and a summary of changed files.
 */
function generatePrDescriptionFallback(issue: Issue, diff: string): string {
  const fileLines = diff
    .split('\n')
    .filter((line) => line.startsWith('diff --git'))
    .map((line) => {
      const match = line.match(/b\/(.+)$/);
      return match ? match[1] : '';
    })
    .filter(Boolean);

  let description = `## Summary

${issue.title}\n`;

  if (fileLines.length > 0) {
    description += `\n**Files changed:**\n${fileLines.map((f) => `- ${f}`).join('\n')}\n`;
  }

  description += `\nCloses #${issue.number}`;

  return description;
}
