/**
 * Approval policy types: allow / ask / deny for agent actions.
 *
 * Every action an agent wants to take is described as an {@link ApprovalAction}.
 * The policy turns it into a (kind, subject) pair and matches it against the
 * `approvals` rules in genesis.config.yaml. Deny beats ask, ask beats allow,
 * and anything no rule matches is ask.
 */

/** The three levels a rule can carry. */
export type ApprovalLevel = 'allow' | 'ask' | 'deny';

/** Git operations an agent can perform. Pushes and branch changes are named by `ref`. */
export type GitOp =
  | 'commit'
  | 'commit-secrets'
  | 'push'
  | 'push-force'
  | 'delete-branch'
  | 'rewrite-history'
  | 'update-from-main';

/** What an agent wants to do. Rules match on the action's kind and subject. */
export type ApprovalAction =
  /** Edit or create a file. `worktree` is the issue worktree root. */
  | { kind: 'file.edit'; path: string; worktree: string }
  /** Delete a file. */
  | { kind: 'file.delete'; path: string; worktree: string }
  /** A shell command, possibly chained. */
  | { kind: 'command'; command: string }
  | { kind: 'git'; op: GitOp; ref?: string }
  /** Change a key in genesis.config.yaml (dotted path, e.g. `models.opus.id`). */
  | { kind: 'config'; key: string }
  /** Usage limit changes, e.g. `raise-limit`. */
  | { kind: 'usage'; op: 'raise-limit' }
  | { kind: 'credential'; target: string }
  /** Network, firewall or proxy change. */
  | { kind: 'network'; target: string }
  /** Adding a new external service or provider. */
  | { kind: 'service'; name: string }
  | { kind: 'agent'; op: 'reset' | 'reassign' }
  | { kind: 'pr'; op: 'open' | 'requeue-qa' }
  /** Turning off a safety net. */
  | { kind: 'disable'; target: 'qa' | 'ci' | 'headroom' };

export type { ApprovalRuleConfig as ApprovalRule, ApprovalsConfig } from '../config/types.js';

/** The policy's verdict on one action. */
export interface PolicyDecision {
  level: ApprovalLevel;
  kind: string;
  subject: string;
  /** The rule that decided it, or null when nothing matched and the default applied. */
  rule: { level: ApprovalLevel; kind: string; match: string } | null;
  reason: string;
}

/** Where a decision came from. */
export type DecisionVia = 'client' | 'cli' | 'notifier' | 'policy';

export type ApprovalStatus = 'pending' | 'approved' | 'denied';

/** A pending or decided ask: a Needs-you item with Approve / Deny. */
export interface ApprovalRequest {
  id: string;
  factory: string;
  issue?: number;
  /** Who asked: an agent id such as `worker-1`. */
  requestedBy: string;
  action: ApprovalAction;
  kind: string;
  subject: string;
  /** The exact command or change, as shown to the owner (secrets redacted). */
  summary: string;
  /** Optional diff for edits. */
  diff?: string;
  /** Why the action is needed. */
  why: string;
  status: ApprovalStatus;
  createdAt: number;
  decidedAt?: number;
  /** Who decided: `owner` or `policy`. */
  decidedBy?: string;
  via?: DecisionVia;
  /** Owner's note, passed back to the task as feedback on a denial. */
  note?: string;
}

/** What the task gets back from asking permission. */
export type GateOutcome =
  | { allowed: true; level: 'allow' | 'ask'; requestId?: string }
  | { allowed: false; level: 'deny' | 'ask'; feedback: string; requestId?: string };
