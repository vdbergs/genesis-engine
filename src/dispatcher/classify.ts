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

interface KeywordRule {
  keyword: string;
  pattern: RegExp;
}

/**
 * The pattern for one keyword or phrase: whole words only, case-insensitive, any run of
 * whitespace between a phrase's words, and an optional plural "s"/"es" ("password" matches
 * "passwords" but not "passwordless"; "drop table" matches "DROP  TABLE" but "drop" alone does not
 * match "dropdown"). A word character is a letter, digit or underscore, so "auth" matches in
 * "src/auth/" and "auth-token" but not in "author" or "oauth".
 */
export function keywordPattern(keyword: string): RegExp {
  const words = keyword.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(String.raw`(?<![\p{L}\p{N}_])${words.join(String.raw`\s+`)}(?:e?s)?(?![\p{L}\p{N}_])`, 'iu');
}

/** True when `text` contains `keyword` as a whole word or phrase (see {@link keywordPattern}). */
export function matchesKeyword(text: string, keyword: string): boolean {
  return keywordPattern(keyword).test(text);
}

function keywordRules(keywords: string[]): KeywordRule[] {
  const seen = new Set<string>();
  const rules: KeywordRule[] = [];
  for (const raw of keywords) {
    const keyword = raw.trim().toLowerCase();
    if (keyword === '' || seen.has(keyword)) continue;
    seen.add(keyword);
    rules.push({ keyword, pattern: keywordPattern(keyword) });
  }
  return rules;
}

/**
 * Rule-based classifier: v1 dispatcher that uses keywords and labels
 * to determine size and risk.
 *
 * Risk detection: keywords like "auth", "payment", "migration" or labels
 * like "risk:auth" flag an issue as risky, unless a label override
 * ("size:*" or "risk:*") is present.
 *
 * Size detection: keywords like "typo", "spelling", or a "size:small" label
 * mark an issue as small. Keywords that override with "size:*" label.
 * "Large" is reserved for future use (not assigned by rules).
 *
 * Keywords match whole words and phrases, case-insensitively (see
 * {@link keywordPattern}): until 2026-10-08 they matched substrings, so
 * "token savings" and "drop back to shadow" made tickets risky.
 */
export class RuleClassifier implements IssueClassifier {
  private riskKeywords: KeywordRule[];
  private riskLabelSet: Set<string>;
  private smallKeywords: KeywordRule[];

  constructor(config: RulesClassifierConfig) {
    this.riskKeywords = keywordRules(config.risk_keywords);
    this.riskLabelSet = new Set(config.risk_labels.map((l) => l.toLowerCase()));
    this.smallKeywords = keywordRules(config.small_keywords);
  }

  classify(issue: GitHubIssue): IssueClassification {
    const reasons: string[] = [];
    const text = `${issue.title} ${issue.body}`;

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
      for (const { keyword, pattern } of this.smallKeywords) {
        if (pattern.test(text)) {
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
      for (const { keyword, pattern } of this.riskKeywords) {
        if (pattern.test(text)) {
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
