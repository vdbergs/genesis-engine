/**
 * Triage: sets a new ticket's size and risk, asking Laya (the local decision model) when it is
 * configured. The rules always run, so their answer is logged and used whenever Laya is down or
 * not authoritative. With `local.laya.authoritative` on, Laya's answers decide while it is up.
 */

import type { GenesisConfig, LayaConfig, LayaThresholds } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import { LocalSystemOneProvider, type LayaDecider } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import { RuleClassifier, type IssueClassification, type IssueClassifier } from './classify.js';

export type LayaReading =
  | {
      status: 'answered';
      difficulty: { score: number; probability: number };
      risk: { probability: number };
    }
  | { status: 'unavailable'; reason: string }
  | { status: 'not_configured' };

export interface TriageResult {
  size: IssueClassification['size'];
  risky: boolean;
  decidedBy: 'laya' | 'rules';
  rules: { size: IssueClassification['size']; risky: boolean };
  laya: LayaReading;
}

export interface TriageOptions {
  classifier: IssueClassifier;
  laya?: { decider: LayaDecider; settings: LayaConfig };
}

export type TriageFn = (issue: GitHubIssue) => Promise<TriageResult>;

function ticketText(issue: GitHubIssue): string {
  return `Ticket: ${issue.title}\n\n${issue.body}`;
}

export function sizeFromDifficulty(score: number, thresholds: LayaThresholds): IssueClassification['size'] {
  if (score < thresholds.small_below) return 'small';
  if (score >= thresholds.large_at_or_above) return 'large';
  return 'normal';
}

export async function triageIssue(issue: GitHubIssue, options: TriageOptions): Promise<TriageResult> {
  const rules = options.classifier.classify(issue);
  const ruleAnswer = { size: rules.size, risky: rules.risky };

  if (!options.laya) {
    return { ...ruleAnswer, decidedBy: 'rules', rules: ruleAnswer, laya: { status: 'not_configured' } };
  }

  const { decider, settings } = options.laya;
  let laya: LayaReading;
  try {
    const [difficulty, risk] = await Promise.all([
      decider.decide({
        kind: 'score',
        question: `How hard is this change to make, from 0 (trivial) to 1 (very hard)? ${ticketText(issue)}`,
      }),
      decider.decide({
        kind: 'noul',
        question: `Does this change touch authentication, payments, data migrations or deleting data? ${ticketText(issue)}`,
      }),
    ]);
    if (difficulty.kind !== 'score' || risk.kind !== 'noul') {
      throw new ProviderError('ProviderError', 'Laya answered the wrong question kind');
    }
    laya = {
      status: 'answered',
      difficulty: { score: difficulty.score, probability: difficulty.probability },
      risk: { probability: risk.probability },
    };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    laya = { status: 'unavailable', reason: error.message };
  }

  if (laya.status === 'answered' && settings.authoritative) {
    return {
      size: sizeFromDifficulty(laya.difficulty.score, settings.thresholds),
      risky: laya.risk.probability >= settings.thresholds.risk_at_or_above,
      decidedBy: 'laya',
      rules: ruleAnswer,
      laya,
    };
  }
  return { ...ruleAnswer, decidedBy: 'rules', rules: ruleAnswer, laya };
}

/** Triage from the shipped config: Laya is asked when `local.laya` is set up. */
export function createTriage(config: GenesisConfig): TriageFn {
  const classifier = new RuleClassifier(
    config.dispatcher.rules ?? { risk_keywords: [], risk_labels: [], small_keywords: [] },
  );
  const layaSettings = config.local.laya;
  const laya = layaSettings ? { decider: new LocalSystemOneProvider(layaSettings), settings: layaSettings } : undefined;
  return (issue) => triageIssue(issue, { classifier, laya });
}
