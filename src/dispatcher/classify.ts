/**
 * Issue classifier: determine size, risk flags, and reasoning.
 *
 * The interface allows different implementations: v1 uses RuleClassifier,
 * and future versions may plug in a model-backed classifier (e.g., Laya).
 */

import type { RulesClassifierConfig } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';

/**
 * Classification result: size tier, risk flag, and human-readable reasons.
 *
 * @param size small = local model can handle it, normal = muse spark, large = needs escalation
 * @param risky true if the issue touches auth, payments, migrations, or file deletion
 * @param reasons list of strings explaining the classification (used for debugging)
 */
export interface IssueClassification {
  size: 'small' | 'normal' | 'large';
  risky: boolean;
  reasons: string[];
}

/**
 * Classify an issue by analyzing its title, body, and labels.
 * Used by the dispatcher to set escalation rules and difficulty flags.
 */
export interface IssueClassifier {
  classify(issue: GitHubIssue): IssueClassification;
}

/**
 * Rule-based classifier: v1 dispatcher that uses keywords and labels
 * to determine size and risk.
 *
 * Risk detection: keywords like "auth", "payment", "migration" or labels
 * like "risk:auth" flag an issue as risky, unless a label override
 * ("size:*" or "risk:*") is present.
 *
 * Size detection: keywords like "typo", "docs", or a "size:small" label
 * mark an issue as small. Keywords that override with "size:*" label.
 * "Large" is reserved for future use (not assigned by rules).
 */
export class RuleClassifier implements IssueClassifier {
  private config: RulesClassifierConfig;
  private riskKeywordSet: Set<string>;
  private riskLabelSet: Set<string>;
  private smallKeywordSet: Set<string>;

  constructor(config: RulesClassifierConfig) {
    this.config = config;
    this.riskKeywordSet = new Set(config.risk_keywords.map((k) => k.toLowerCase()));
    this.riskLabelSet = new Set(config.risk_labels.map((l) => l.toLowerCase()));
    this.smallKeywordSet = new Set(config.small_keywords.map((k) => k.toLowerCase()));
  }

  classify(issue: GitHubIssue): IssueClassification {
    const reasons: string[] = [];
    const text = `${issue.title} ${issue.body}`.toLowerCase();

    // Check label overrides first (highest priority).
    const lowerLabels = issue.labels.map((l) => l.toLowerCase());

    // Size label override
    let sizeOverride: 'small' | 'normal' | 'large' | undefined;
    for (const label of lowerLabels) {
      if (label.startsWith('size:')) {
        const size = label.substring(5);
        if (size === 'small' || size === 'normal' || size === 'large') {
          sizeOverride = size;
          reasons.push(`size:${size} label overrides keywords`);
          break;
        }
      }
    }

    // Risk label override
    let riskOverride: boolean | undefined;
    for (const label of lowerLabels) {
      if (label.startsWith('risk:')) {
        riskOverride = true;
        reasons.push(`${label} label marks as risky`);
        break;
      }
    }

    // Determine size
    let size: 'small' | 'normal' | 'large' = 'normal';
    if (sizeOverride !== undefined) {
      size = sizeOverride;
    } else {
      // Check small keywords
      let isSmall = false;
      for (const keyword of this.smallKeywordSet) {
        if (text.includes(keyword)) {
          reasons.push(`found keyword: ${keyword}`);
          isSmall = true;
          break;
        }
      }
      if (isSmall) {
        size = 'small';
        reasons.push(`classified as small`);
      }
    }

    // Determine risk
    let risky = false;
    if (riskOverride !== undefined) {
      risky = riskOverride;
    } else {
      // Check risk keywords
      for (const keyword of this.riskKeywordSet) {
        if (text.includes(keyword)) {
          risky = true;
          reasons.push(`found risk keyword: ${keyword}`);
          break;
        }
      }

      // Check risk labels
      if (!risky) {
        for (const label of lowerLabels) {
          if (this.riskLabelSet.has(label)) {
            risky = true;
            reasons.push(`found risk label: ${label}`);
            break;
          }
        }
      }
    }

    return { size, risky, reasons };
  }
}
