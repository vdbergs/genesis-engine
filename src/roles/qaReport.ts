/**
 * QA report role: format critic results into a PR comment.
 *
 * Takes the issue, reviewer and critic verdicts, test output, and escalation
 * rung, and produces a concise, readable PR comment. Falls back to a plain
 * template if the model provider errors, so a report is always produced.
 *
 * Plan role: QA report and screenshot captions (Haiku 4.5, no effort).
 * Principle: formatting work; no need for deep reasoning.
 */

import type { RoleAssignment } from '../config/types.js';
import type { ModelProvider } from '../providers/types.js';

/** Verdict from the reviewer or critic. */
export interface Verdict {
  passed: boolean;
  notes?: string;
}

/** Summary of test run results. */
export interface TestSummary {
  passed: number;
  failed: number;
  firstFailure?: string;
}

/** Escalation rung as shown in the report. */
export interface RungDisplay {
  kind: 'model' | 'needs_you';
  model?: string;
}

/** Input to the QA report formatter. */
export interface QaReportInput {
  issue: {
    title: string;
    body: string;
  };
  reviewerVerdict: Verdict;
  criticVerdict: Verdict;
  testSummary: TestSummary;
  escalationRung: RungDisplay;
}

/**
 * Format critic results into a PR comment using the qa_report model.
 * Falls back to a plain template if the provider errors.
 */
export async function formatQaReport(
  input: QaReportInput,
  provider: ModelProvider,
  roleConfig: RoleAssignment,
): Promise<string> {
  const modelRequest = {
    model: roleConfig.model,
    caller: 'qa-report',
    messages: [
      {
        role: 'system' as const,
        content: `You are formatting a QA report for a pull request. Create a concise, readable report under 300 words with the verdict on the first line. Include the issue title, test results, reviewer/critic feedback, and escalation status if needed.`,
      },
      {
        role: 'user' as const,
        content: formatPrompt(input),
      },
    ],
  };

  try {
    const response = await provider.complete(modelRequest);
    return truncateToWords(response.text, 300);
  } catch {
    return generateFallbackTemplate(input);
  }
}

function formatPrompt(input: QaReportInput): string {
  const testStatus = `${input.testSummary.passed} passed, ${input.testSummary.failed} failed`;
  const reviewerStatus = input.reviewerVerdict.passed ? '✅ Approved' : '❌ Rejected';
  const criticStatus = input.criticVerdict.passed ? '✅ Approved' : '❌ Rejected';

  let prompt = `Issue: ${input.issue.title}\n\n`;
  prompt += `Reviewer: ${reviewerStatus}\n`;
  if (input.reviewerVerdict.notes) {
    prompt += `Notes: ${input.reviewerVerdict.notes}\n`;
  }
  prompt += `\n`;

  prompt += `Critic (QA): ${criticStatus}\n`;
  if (input.criticVerdict.notes) {
    prompt += `Notes: ${input.criticVerdict.notes}\n`;
  }
  prompt += `\n`;

  prompt += `Test Results: ${testStatus}\n`;
  if (input.testSummary.firstFailure) {
    prompt += `First Failure: ${input.testSummary.firstFailure}\n`;
  }
  prompt += `\n`;

  if (input.escalationRung.kind === 'needs_you') {
    prompt += `Escalation: Needs human review\n`;
  } else if (input.escalationRung.model) {
    prompt += `Escalation: Moving to ${input.escalationRung.model}\n`;
  }

  return prompt;
}

function generateFallbackTemplate(input: QaReportInput): string {
  const testStatus = `${input.testSummary.passed} passed, ${input.testSummary.failed} failed`;
  const reviewerStatus = input.reviewerVerdict.passed ? '✅ Approved' : '❌ Rejected';
  const criticStatus = input.criticVerdict.passed ? '✅ Approved' : '❌ Rejected';

  let report = `## QA Report: ${input.issue.title}\n\n`;

  report += `**Verdict:** ${reviewerStatus} (Reviewer), ${criticStatus} (Critic)\n\n`;

  report += `**Test Results:** ${testStatus}\n`;
  if (input.testSummary.failed > 0 && input.testSummary.firstFailure) {
    report += `\nFirst failure:\n\`\`\`\n${input.testSummary.firstFailure}\n\`\`\`\n`;
  }

  if (input.reviewerVerdict.notes) {
    report += `\n**Reviewer Notes:** ${input.reviewerVerdict.notes}\n`;
  }

  if (input.criticVerdict.notes) {
    report += `\n**Critic Notes:** ${input.criticVerdict.notes}\n`;
  }

  if (input.escalationRung.kind === 'needs_you') {
    report += `\n⚠️ This issue needs human review.\n`;
  } else if (input.escalationRung.model) {
    report += `\n→ Escalating to ${input.escalationRung.model}\n`;
  }

  return report;
}

/**
 * Truncate text to approximately the given word count.
 * Counts by splitting on whitespace, so actual character count may vary.
 */
export function truncateToWords(text: string, maxWords: number): string {
  const words = text.split(/\s+/);
  if (words.length <= maxWords) {
    return text;
  }
  return words.slice(0, maxWords).join(' ') + '…';
}
