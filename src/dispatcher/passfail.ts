/**
 * Pass/fail: Laya's mechanical checks on a finished round, whether the test output shows green
 * and whether the diff stays inside the ticket's scope. When Laya is unavailable the verdict is
 * a pass with the fallback flag, so the Claude reviewer and critic decide as they do today.
 */

import type { LayaConfig } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { LayaDecider } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import type { LayaDecisionLog } from './laya-log.js';

export interface PassFailResult {
  verdict: 'pass' | 'fail';
  /** Never empty. */
  reason: string;
  decidedBy: 'laya' | 'claude';
  fallback: boolean;
}

export interface PassFailOptions {
  decider: LayaDecider;
  settings: LayaConfig;
  log?: LayaDecisionLog;
}

export async function checkPassFail(
  input: { issue: GitHubIssue; diff: string; testOutput: string },
  options: PassFailOptions,
): Promise<PassFailResult> {
  const { issue, diff, testOutput } = input;
  let result: PassFailResult;
  try {
    // No test output means nothing to judge, so the green check is skipped rather than failed.
    const hasTests = testOutput.trim() !== '';
    const [green, scope] = await Promise.all([
      hasTests
        ? options.decider.decide({ kind: 'noul', question: `Does this test output show green?\n\n${testOutput}` })
        : Promise.resolve({ kind: 'noul' as const, probability: 1 }),
      options.decider.decide({
        kind: 'noul',
        question: `Does this diff stay inside the scope of the ticket?\n\nTicket: ${issue.title}\n\n${issue.body}\n\nDiff:\n${diff}`,
      }),
    ]);
    if (green.kind !== 'noul' || scope.kind !== 'noul') {
      throw new ProviderError('ProviderError', 'Laya answered the wrong question kind');
    }
    const verdict = green.probability >= 0.5 && scope.probability >= 0.5 ? 'pass' : 'fail';
    const reason = `tests green: ${hasTests ? green.probability.toFixed(2) : 'no test output'}; in scope: ${scope.probability.toFixed(2)}`;
    // Not authoritative: Laya is only logged and the Claude review decides.
    result = options.settings.authoritative
      ? { verdict, reason, decidedBy: 'laya', fallback: false }
      : { verdict: 'pass', reason: `not authoritative, Laya says ${verdict} (${reason})`, decidedBy: 'claude', fallback: false };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    result = {
      verdict: 'pass',
      reason: `Laya unavailable, Claude review decides (${error.message})`,
      decidedBy: 'claude',
      fallback: true,
    };
  }
  await options.log?.({ role: 'pass_fail', fallback: result.fallback, detail: `${result.verdict}: ${result.reason}` });
  return result;
}
