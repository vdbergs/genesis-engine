/**
 * Routing: asks Laya which roster role and model tier a ticket belongs to. A reply that is
 * malformed, out of the options or late is a fallback: no role, and the tier stays as given.
 */

import type { LayaConfig, RoleName, TierName } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import type { LayaDecider } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import type { LayaDecisionLog } from './laya-log.js';

const TIERS: TierName[] = ['bronze', 'silver', 'gold'];

export interface RouteResult {
  /** Only set when Laya chose it. */
  role?: RoleName;
  tier: TierName;
  decidedBy: 'laya' | 'claude';
  fallback: boolean;
}

export interface RouteOptions {
  decider: LayaDecider;
  settings: LayaConfig;
  /** The tier used today; kept on fallback. */
  tier: TierName;
  roles: RoleName[];
  log?: LayaDecisionLog;
}

export async function routeIssue(issue: GitHubIssue, options: RouteOptions): Promise<RouteResult> {
  const { decider, settings, tier, roles, log } = options;
  const text = `Ticket: ${issue.title}\n\n${issue.body}`;
  let result: RouteResult;
  let detail: string;
  try {
    const [role, level] = await Promise.all([
      decider.decide({ kind: 'choice', question: `Which role should handle this ticket? ${text}`, options: roles }),
      decider.decide({ kind: 'choice', question: `Which model tier should handle this ticket? ${text}`, options: TIERS }),
    ]);
    if (role.kind !== 'choice' || level.kind !== 'choice') {
      throw new ProviderError('ProviderError', 'Laya answered the wrong question kind');
    }
    const chosenRole = roles.find((name) => name === role.choice);
    const chosenTier = TIERS.find((name) => name === level.choice);
    if (!chosenRole || !chosenTier) {
      throw new ProviderError('ProviderError', 'Laya chose a role or tier outside the options');
    }
    detail = `role ${chosenRole} (${role.probability.toFixed(2)}), tier ${chosenTier} (${level.probability.toFixed(2)})`;
    if (settings.authoritative) {
      result = { role: chosenRole, tier: chosenTier, decidedBy: 'laya', fallback: false };
    } else {
      // Not authoritative: Laya is only logged, today's tier stands.
      result = { tier, decidedBy: 'claude', fallback: false };
      detail = `not authoritative, ${detail}`;
    }
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    result = { tier, decidedBy: 'claude', fallback: true };
    detail = `unavailable (${error.message}), keeping tier ${tier}`;
  }
  await log?.({ role: 'routing', fallback: result.fallback, detail });
  return result;
}
