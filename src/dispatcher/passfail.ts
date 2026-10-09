/**
 * Pass/fail: Laya's mechanical checks on a finished round, whether the test output shows green
 * and whether the diff stays inside the ticket's scope. When Laya is unavailable the verdict is
 * a pass with the fallback flag, so the Claude reviewer and critic decide as they do today.
 */

import type { LayaConfig } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import { LayaInvalidOutputError, modelFor, type LayaDecider } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import { classifyFallback, type FallbackReason } from './fallback.js';
import type { LayaDecisionLog } from './laya-log.js';
import type { LiveDecisions } from './spot-check.js';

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
  /** Live pass/fail: Laya decides whatever `authoritative` says, and the cloud model is only the fallback and the spot-check. */
  live?: LiveDecisions;
}

export async function checkPassFail(
  input: { issue: GitHubIssue; diff: string; testOutput: string },
  options: PassFailOptions,
): Promise<PassFailResult> {
  const { issue, diff, testOutput } = input;
  const live = options.live && !options.live.guard.isShadowed('pass_fail') ? options.live : undefined;
  const askCloud = (): Promise<string> =>
    live!.cloud(
      `Should this finished round pass? It passes when the test output shows green and the diff stays inside the ticket's scope.\n\nTicket: ${issue.title}\n\n${issue.body}\n\nTest output:\n${testOutput}\n\nDiff:\n${diff}`,
      ['pass', 'fail'],
    );
  let result: PassFailResult;
  let spotChecked = false;
  let fallbackReason: FallbackReason | undefined;
  try {
    // No test output means nothing to judge, so the green check is skipped rather than failed.
    const hasTests = testOutput.trim() !== '';
    const [green, scope] = await Promise.all([
      hasTests
        ? options.decider.decide({ kind: 'noul', decision: 'pass_fail', question: `Does this test output show green?\n\n${testOutput}` })
        : Promise.resolve({ kind: 'noul' as const, probability: 1 }),
      options.decider.decide({
        kind: 'noul',
        decision: 'pass_fail',
        question: `Does this diff stay inside the scope of the ticket?\n\nTicket: ${issue.title}\n\n${issue.body}\n\nDiff:\n${diff}`,
      }),
    ]);
    if (green.kind !== 'noul' || scope.kind !== 'noul') {
      throw new LayaInvalidOutputError('Laya answered the wrong question kind');
    }
    const verdict = green.probability >= 0.5 && scope.probability >= 0.5 ? 'pass' : 'fail';
    const reason = `tests green: ${hasTests ? green.probability.toFixed(2) : 'no test output'}; in scope: ${scope.probability.toFixed(2)}`;
    // Not authoritative: Laya is only logged and the Claude review decides.
    result =
      live || options.settings.authoritative
      ? { verdict, reason, decidedBy: 'laya', fallback: false }
      : { verdict: 'pass', reason: `not authoritative, Laya says ${verdict} (${reason})`, decidedBy: 'claude', fallback: false };
    if (live) {
      const checked = await live.spotCheck.sample('pass_fail', verdict, askCloud);
      spotChecked = checked.sampled;
      if (checked.drifted) {
        live.guard.flipToShadow('pass_fail');
        fallbackReason = 'spot_check_drift';
        result = { ...result, reason: `${reason}; spot-check drifted, pass/fail is back in shadow` };
      }
    }
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    fallbackReason = classifyFallback(error);
    result = {
      verdict: 'pass',
      reason: `Laya unavailable, Claude review decides (${error.message})`,
      decidedBy: 'claude',
      fallback: true,
    };
  }
  if (live && result.fallback) {
    try {
      const verdict = (await askCloud()) === 'fail' ? 'fail' : 'pass';
      result = { verdict, reason: `${result.reason}; cloud says ${verdict}`, decidedBy: 'claude', fallback: true };
    } catch (cloudError) {
      if (!(cloudError instanceof ProviderError)) throw cloudError;
    }
  }
  await options.log?.({
    role: 'pass_fail',
    fallback: result.fallback,
    detail: `${result.verdict}: ${result.reason}`,
    model: modelFor(options.settings, 'pass_fail'),
    ...(live && { spotChecked, mode: 'live' as const }),
    ...(fallbackReason && { fallbackReason }),
  });
  return result;
}
