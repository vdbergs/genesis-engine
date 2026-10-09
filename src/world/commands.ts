/**
 * World commands: handle client control actions (open/close, raise limits, retry escalations).
 *
 * Discriminated union of commands with their handlers. Each command validates input,
 * updates state, and appends events to the log. Invalid input returns a typed error.
 */

import { RETRY_RUNG_LABEL_PREFIX } from '../runner/issueRunner.js';
import type { GenesisConfig } from '../config/types.js';
import type { FactoryStore } from '../factory/store.js';
import type { EventLog } from '../events/index.js';
import type { Event } from '../events/types.js';
import type { UsageLimitsState } from '../usage/limits.js';
import { raiseLimit, setFactoryOpen } from '../usage/limits.js';
import type { Approvals } from '../approvals/index.js';
import type { LadderConfig } from '../escalation/ladder.js';
import { capIndexFor, terminalIndex } from '../escalation/ladder.js';
import type { GitHubClient } from '../github/types.js';
import { approveProposal, rejectProposal, ProposalStateError, type ProposalStore } from '../ceo/index.js';

/** Factory.open: open a factory to accept new issues. */
export interface FactoryOpenCommand {
  type: 'factory.open';
  factoryId: string;
}

/** Factory.close: close a factory gracefully (running work finishes, no new issues). */
export interface FactoryCloseCommand {
  type: 'factory.close';
  factoryId: string;
}

/** Factory.openAll: open all known factories. */
export interface FactoryOpenAllCommand {
  type: 'factory.openAll';
}

/** Factory.closeAll: close all known factories gracefully. */
export interface FactoryCloseAllCommand {
  type: 'factory.closeAll';
}

/** Usage.raiseLimit: raise the weekly Claude usage limit. */
export interface UsageRaiseLimitCommand {
  type: 'usage.raiseLimit';
  newLimit: number;
}

/** Usage.keepClosed: keep factory closed until limit is manually raised again. */
export interface UsageKeepClosedCommand {
  type: 'usage.keepClosed';
}

/** Needs-you.retry: move an issue back to a chosen rung to retry with a different model. */
export interface NeedsYouRetryCommand {
  type: 'needsYou.retry';
  issueNumber: number;
  rungIndex: number;
  tier: 'bronze' | 'silver' | 'gold';
}

/** Needs-you.dismiss: dismiss a needs-you escalation without further retries. */
export interface NeedsYouDismissCommand {
  type: 'needsYou.dismiss';
  issueNumber: number;
}

/** Approval.approve: let a paused task run the action it asked about. */
export interface ApprovalApproveCommand {
  type: 'approval.approve';
  requestId: string;
}

/** Approval.deny: refuse; the task gets the note back as feedback. */
export interface ApprovalDenyCommand {
  type: 'approval.deny';
  requestId: string;
  note?: string;
}

/** CEO.approve: approve a proposal and file it as a GitHub issue. */
export interface CeoApproveCommand {
  type: 'ceo.approve';
  proposalId: string;
}

/** CEO.reject: reject a proposal. */
export interface CeoRejectCommand {
  type: 'ceo.reject';
  proposalId: string;
  reason?: string;
}

/** Discriminated union of all command types. */
export type WorldCommand =
  | FactoryOpenCommand
  | FactoryCloseCommand
  | FactoryOpenAllCommand
  | FactoryCloseAllCommand
  | UsageRaiseLimitCommand
  | UsageKeepClosedCommand
  | NeedsYouRetryCommand
  | NeedsYouDismissCommand
  | ApprovalApproveCommand
  | ApprovalDenyCommand
  | CeoApproveCommand
  | CeoRejectCommand;

/** Typed error results for each command. */
export type CommandError =
  | { command: 'factory.open' | 'factory.close'; reason: 'factory_id_unknown' }
  | { command: 'usage.raiseLimit'; reason: 'invalid_raise_value' | 'factory_not_closed' }
  | { command: 'needsYou.retry'; reason: 'tier_cannot_reach_rung' | 'rung_index_invalid' | 'github_unavailable' }
  | { command: 'needsYou.dismiss'; reason: 'github_unavailable' }
  | {
      command: 'approval.approve' | 'approval.deny';
      reason: 'approvals_unavailable' | 'request_unknown' | 'already_decided';
    }
  | { command: 'ceo.approve' | 'ceo.reject'; reason: 'proposal_not_found' | 'proposal_not_pending' | 'github_unavailable' | 'proposals_unavailable' };

/** Success result with emitted events. */
export interface CommandSuccess {
  ok: true;
  events: Event[];
}

/** Error result with typed reason. */
export interface CommandFailure {
  ok: false;
  error: CommandError;
}

/** Result of handling a command. */
export type CommandResult = CommandSuccess | CommandFailure;

/** Dependencies injected for testability. */
export interface CommandDependencies {
  config: GenesisConfig;
  factoryStore: FactoryStore;
  eventLog: EventLog;
  usageState: UsageLimitsState;
  ladderConfig: LadderConfig;
  /** Approval requests; required for the approval.* commands. */
  approvals?: Approvals;
  /** GitHub client; ceo.approve needs it, needsYou.retry/dismiss update the issue through it. */
  github?: GitHubClient;
  /** Proposal store; required for the ceo.* commands. */
  proposalStore?: ProposalStore;
}

/**
 * Handle a world command: validate input, update state, log events.
 * Never throws; invalid input returns a typed error.
 */
export async function handleCommand(
  cmd: WorldCommand,
  deps: CommandDependencies,
): Promise<CommandResult> {
  const events: Event[] = [];

  switch (cmd.type) {
    case 'factory.open': {
      const ok = deps.factoryStore.isOpen(cmd.factoryId);
      if (!ok) {
        await deps.factoryStore.open(cmd.factoryId);
        events.push({
          kind: 'factory_open_close',
          factory: cmd.factoryId,
          event: 'open',
          timestamp: Date.now(),
        });
      }
      break;
    }

    case 'factory.close': {
      const ok = deps.factoryStore.isOpen(cmd.factoryId);
      if (ok) {
        await deps.factoryStore.close(cmd.factoryId, 'manual-close');
        events.push({
          kind: 'factory_open_close',
          factory: cmd.factoryId,
          event: 'close',
          timestamp: Date.now(),
        });
      }
      break;
    }

    case 'factory.openAll': {
      const knownIds = deps.factoryStore.knownFactoryIds();
      for (const factoryId of knownIds) {
        if (!deps.factoryStore.isOpen(factoryId)) {
          await deps.factoryStore.open(factoryId);
          events.push({
            kind: 'factory_open_close',
            factory: factoryId,
            event: 'open',
            timestamp: Date.now(),
          });
        }
      }
      break;
    }

    case 'factory.closeAll': {
      const knownIds = deps.factoryStore.knownFactoryIds();
      for (const factoryId of knownIds) {
        if (deps.factoryStore.isOpen(factoryId)) {
          await deps.factoryStore.close(factoryId, 'manual-close');
          events.push({
            kind: 'factory_open_close',
            factory: factoryId,
            event: 'close',
            timestamp: Date.now(),
          });
        }
      }
      break;
    }

    case 'usage.raiseLimit': {
      if (deps.usageState.factoryOpen) {
        return {
          ok: false,
          error: {
            command: 'usage.raiseLimit',
            reason: 'factory_not_closed',
          },
        };
      }
      const validOptions = deps.config.usage.raise_options;
      if (!validOptions.includes(cmd.newLimit)) {
        return {
          ok: false,
          error: {
            command: 'usage.raiseLimit',
            reason: 'invalid_raise_value',
          },
        };
      }
      const newState = raiseLimit(deps.usageState, cmd.newLimit);
      Object.assign(deps.usageState, newState);
      break;
    }

    case 'usage.keepClosed': {
      const newState = setFactoryOpen(deps.usageState, false);
      Object.assign(deps.usageState, newState);
      break;
    }

    case 'needsYou.retry': {
      if (cmd.rungIndex < 0) {
        return {
          ok: false,
          error: {
            command: 'needsYou.retry',
            reason: 'rung_index_invalid',
          },
        };
      }

      const cap = capIndexFor(cmd.tier, deps.ladderConfig.escalation, deps.ladderConfig.tiers);
      if (cap !== undefined && cmd.rungIndex > cap) {
        return {
          ok: false,
          error: {
            command: 'needsYou.retry',
            reason: 'tier_cannot_reach_rung',
          },
        };
      }

      const terminal = terminalIndex(deps.ladderConfig.escalation);
      if (cmd.rungIndex >= terminal) {
        return {
          ok: false,
          error: {
            command: 'needsYou.retry',
            reason: 'rung_index_invalid',
          },
        };
      }
      // Hand the issue back to the run loop, starting at the chosen rung.
      if (deps.github) {
        const step = deps.ladderConfig.escalation[cmd.rungIndex];
        const model = typeof step === 'string' ? step : step.model;
        try {
          for (let i = 0; i < terminal; i++) {
            await deps.github.removeLabel(cmd.issueNumber, `${RETRY_RUNG_LABEL_PREFIX}${i}`);
          }
          await deps.github.addLabels(cmd.issueNumber, [`${RETRY_RUNG_LABEL_PREFIX}${cmd.rungIndex}`]);
          await deps.github.removeLabel(cmd.issueNumber, 'needs-you');
          await deps.github.removeLabel(cmd.issueNumber, 'genesis:parked');
          await deps.github.comment(cmd.issueNumber, `**Owner:** retry from rung ${cmd.rungIndex} (${model}).`);
        } catch {
          return { ok: false, error: { command: 'needsYou.retry', reason: 'github_unavailable' } };
        }
      }
      break;
    }

    case 'needsYou.dismiss': {
      // Parked: it keeps needs-you (so the run loop leaves it) but stops asking.
      if (deps.github) {
        try {
          await deps.github.addLabels(cmd.issueNumber, ['genesis:parked']);
          await deps.github.comment(cmd.issueNumber, '**Owner:** parked; not retrying for now.');
        } catch {
          return { ok: false, error: { command: 'needsYou.dismiss', reason: 'github_unavailable' } };
        }
      }
      break;
    }

    case 'approval.approve':
    case 'approval.deny': {
      if (!deps.approvals) {
        return {
          ok: false,
          error: { command: cmd.type, reason: 'approvals_unavailable' },
        };
      }
      // Approvals records its own decision event, so nothing is pushed here.
      const result = deps.approvals.decide(
        cmd.requestId,
        cmd.type === 'approval.approve' ? 'approve' : 'deny',
        'client',
        cmd.type === 'approval.deny' ? cmd.note : undefined,
      );
      if (!result.ok) {
        return {
          ok: false,
          error: {
            command: cmd.type,
            reason: result.reason === 'not_found' ? 'request_unknown' : 'already_decided',
          },
        };
      }
      break;
    }

    case 'ceo.approve': {
      if (!deps.proposalStore) {
        return {
          ok: false,
          error: { command: 'ceo.approve', reason: 'proposals_unavailable' },
        };
      }
      if (!deps.github) {
        return {
          ok: false,
          error: { command: 'ceo.approve', reason: 'github_unavailable' },
        };
      }
      if (!deps.proposalStore.get(cmd.proposalId)) {
        return {
          ok: false,
          error: { command: 'ceo.approve', reason: 'proposal_not_found' },
        };
      }
      try {
        await approveProposal(deps.proposalStore, deps.github, cmd.proposalId);
      } catch (error) {
        if (!(error instanceof ProposalStateError)) throw error;
        return {
          ok: false,
          error: { command: 'ceo.approve', reason: 'proposal_not_pending' },
        };
      }
      break;
    }

    case 'ceo.reject': {
      if (!deps.proposalStore) {
        return {
          ok: false,
          error: { command: 'ceo.reject', reason: 'proposals_unavailable' },
        };
      }
      try {
        const rejected = rejectProposal(deps.proposalStore, cmd.proposalId, cmd.reason);
        if (!rejected) {
          return {
            ok: false,
            error: { command: 'ceo.reject', reason: 'proposal_not_found' },
          };
        }
        events.push({ kind: 'proposal_rejected', proposalId: rejected.id, title: rejected.proposal.title, timestamp: Date.now() });
      } catch (error) {
        if (!(error instanceof ProposalStateError)) throw error;
        return {
          ok: false,
          error: { command: 'ceo.reject', reason: 'proposal_not_pending' },
        };
      }
      break;
    }
  }

  for (const event of events) {
    deps.eventLog.record(event);
  }

  return { ok: true, events };
}
