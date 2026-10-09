import type { WorldCommand } from '@world/commands';
import type { Factory, FactoryTier, WorldEvent } from '@world/types';
import type { EscalationConfig, TiersConfig } from '@config/types';
import { capIndexFor, terminalIndex } from '@escalation/ladder';

/** What the panels need from the data layer; the real `sendCommand` plugs in here. */
export interface CommandSink {
  send(command: WorldCommand): Promise<unknown>;
}

/** A sink that only logs, for use before the data layer is wired. */
export const loggingSink: CommandSink = {
  send(command) {
    console.log('[genesis] command', command);
    return Promise.resolve({ ok: true, events: [] });
  },
};

export const factorySwitchCommand = (factoryId: string, open: boolean): WorldCommand => ({
  type: open ? 'factory.open' : 'factory.close',
  factoryId,
});

export const bulkCommand = (open: boolean): WorldCommand => ({
  type: open ? 'factory.openAll' : 'factory.closeAll',
});

export const approveProposalCommand = (proposalId: string): WorldCommand => ({
  type: 'ceo.approve',
  proposalId,
});

export const rejectProposalCommand = (proposalId: string, reason?: string): WorldCommand => ({
  type: 'ceo.reject',
  proposalId,
  ...(reason ? { reason } : {}),
});

export const keepClosedCommand = (): WorldCommand => ({ type: 'usage.keepClosed' });

export const raiseCommand = (newLimit: number): WorldCommand => ({
  type: 'usage.raiseLimit',
  newLimit,
});

export const dismissCommand = (issueNumber: number): WorldCommand => ({
  type: 'needsYou.dismiss',
  issueNumber,
});

export const retryCommand = (
  issueNumber: number,
  rungIndex: number,
  tier: FactoryTier,
): WorldCommand => ({ type: 'needsYou.retry', issueNumber, rungIndex, tier });

export interface RungOption {
  index: number;
  model: string;
}

/** The rungs a tier may retry at: model rungs up to the tier's cap (Bronze stops at Sonnet). */
export function retryRungs(
  tier: FactoryTier,
  escalation: EscalationConfig,
  tiers: TiersConfig,
): RungOption[] {
  const end = terminalIndex(escalation);
  const cap = capIndexFor(tier, escalation, tiers) ?? end - 1;
  const out: RungOption[] = [];
  escalation.forEach((step, index) => {
    if (typeof step !== 'string' && index < end && index <= cap) {
      out.push({ index, model: step.model });
    }
  });
  return out;
}

export interface FactoryIssueRow {
  issue: number;
  agent: string;
  /** Escalation rung from the latest escalation event, or null if still on the first. */
  rung: number | null;
}

/** Issues agents are working on, with the latest rung seen in the events (newest first). */
export function factoryIssues(factory: Factory, events: WorldEvent[]): FactoryIssueRow[] {
  const rows: FactoryIssueRow[] = [];
  for (const zone of factory.zones) {
    for (const agent of zone.agents) {
      if (agent.currentIssue === null) continue;
      const issue = agent.currentIssue;
      const esc = events.find(
        (e) => e.kind === 'escalation' && e.factory === factory.id && e.issue === issue,
      );
      rows.push({
        issue,
        agent: agent.id,
        rung: esc && esc.kind === 'escalation' ? esc.rung : null,
      });
    }
  }
  return rows;
}

export interface NeedsYouItem {
  factory: Factory;
  issue: number;
  summary: string;
  /** The ticket is waiting for the owner's sign-off, not out of rungs. */
  signoff?: boolean;
}

/** The newest unresolved needs-you issue in a needs-you factory, if any. */
export function pendingNeedsYou(
  factories: Factory[],
  events: WorldEvent[],
  dismissed: ReadonlySet<number> = new Set(),
): NeedsYouItem | null {
  for (const e of events) {
    if (e.kind !== 'needs_you' || dismissed.has(e.issue)) continue;
    const factory = factories.find((f) => f.id === e.factory);
    if (!factory || factory.nameplate !== 'needs-you') continue;
    if (factory.needsYou && !factory.needsYou.includes(e.issue)) continue;
    const resolved = events.some(
      (x) =>
        x.kind === 'issue_finished' &&
        x.factory === e.factory &&
        x.issue === e.issue &&
        x.timestamp >= e.timestamp,
    );
    if (resolved) continue;
    const note = events.find(
      (x) =>
        (x.kind === 'summary' || x.kind === 'escalation') &&
        x.factory === e.factory &&
        x.issue === e.issue,
    );
    const summary =
      note?.kind === 'summary'
        ? note.text
        : note?.kind === 'escalation'
          ? note.reason
          : `Issue #${e.issue} needs your decision.`;
    if (e.reason === 'owner-signoff') return { factory, issue: e.issue, summary: 'Waiting for your sign-off. Approve or request changes in the review inbox.', signoff: true };
    return { factory, issue: e.issue, summary };
  }
  return null;
}
