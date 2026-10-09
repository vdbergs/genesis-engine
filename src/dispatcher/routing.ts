/**
 * Routing: asks Laya which roster role and model tier a ticket belongs to. A reply that is
 * malformed, out of the options or late is a fallback: no role, and the tier stays as given.
 */

import type { LayaConfig, RoleName, TierName } from '../config/types.js';
import type { GitHubIssue } from '../github/types.js';
import { LayaInvalidOutputError, modelFor, type LayaDecider } from '../providers/local-systemone.js';
import { ProviderError } from '../providers/types.js';
import { classifyFallback, type FallbackReason } from './fallback.js';
import type { LayaDecisionLog } from './laya-log.js';
import type { LiveDecisions } from './spot-check.js';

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
  /** Live routing: Laya decides whatever `authoritative` says, and the cloud model is only the fallback and the spot-check. */
  live?: LiveDecisions;
}

export async function routeIssue(issue: GitHubIssue, options: RouteOptions): Promise<RouteResult> {
  const { decider, settings, tier, roles, log } = options;
  const text = `Ticket: ${issue.title}\n\n${issue.body}`;
  const live = options.live && !options.live.guard.isShadowed('routing') ? options.live : undefined;
  const askCloud = async (): Promise<RouteResult & { role: RoleName }> => {
    const [role, level] = await Promise.all([
      live!.cloud(`Which role should handle this ticket? ${text}`, roles),
      live!.cloud(`Which model tier should handle this ticket? ${text}`, TIERS),
    ]);
    return { role: role as RoleName, tier: level as TierName, decidedBy: 'claude', fallback: false };
  };
  let result: RouteResult;
  let detail: string;
  let spotChecked = false;
  let fallbackReason: FallbackReason | undefined;
  try {
    const [role, level] = await Promise.all([
      decider.decide({ kind: 'choice', decision: 'routing', question: `Which role should handle this ticket? ${text}`, options: roles }),
      decider.decide({ kind: 'choice', decision: 'routing', question: `Which model tier should handle this ticket? ${text}`, options: TIERS }),
    ]);
    if (role.kind !== 'choice' || level.kind !== 'choice') {
      throw new LayaInvalidOutputError('Laya answered the wrong question kind');
    }
    const chosenRole = roles.find((name) => name === role.choice);
    const chosenTier = TIERS.find((name) => name === level.choice);
    if (!chosenRole || !chosenTier) {
      throw new LayaInvalidOutputError('Laya chose a role or tier outside the options');
    }
    detail = `role ${chosenRole} (${role.probability.toFixed(2)}), tier ${chosenTier} (${level.probability.toFixed(2)})`;
    if (live || settings.authoritative) {
      result = { role: chosenRole, tier: chosenTier, decidedBy: 'laya', fallback: false };
      if (live) {
        const checked = await live.spotCheck.sample('routing', `${chosenRole}/${chosenTier}`, async () => {
          const cloud = await askCloud();
          return `${cloud.role}/${cloud.tier}`;
        });
        spotChecked = checked.sampled;
        if (checked.drifted) {
          live.guard.flipToShadow('routing');
          fallbackReason = 'spot_check_drift';
          detail = `${detail}; spot-check drifted, routing is back in shadow`;
        }
      }
    } else {
      // Not authoritative: Laya is only logged, today's tier stands.
      result = { tier, decidedBy: 'claude', fallback: false };
      detail = `not authoritative, ${detail}`;
    }
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    result = { tier, decidedBy: 'claude', fallback: true };
    fallbackReason = classifyFallback(error);
    detail = `unavailable (${error.message}), keeping tier ${tier}`;
    if (live) {
      try {
        const cloud = await askCloud();
        result = { ...cloud, fallback: true };
        detail = `unavailable (${error.message}), cloud chose role ${cloud.role}, tier ${cloud.tier}`;
      } catch (cloudError) {
        if (!(cloudError instanceof ProviderError)) throw cloudError;
        detail = `unavailable (${error.message}), cloud failed too (${cloudError.message}), keeping tier ${tier}`;
      }
    }
  }
  await log?.({
    role: 'routing',
    fallback: result.fallback,
    detail,
    model: modelFor(settings, 'routing'),
    ...(live && { spotChecked, mode: 'live' as const }),
    ...(fallbackReason && { fallbackReason }),
  });
  return result;
}
