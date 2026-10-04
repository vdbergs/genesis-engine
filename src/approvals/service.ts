/**
 * Approvals service: the gate every agent action passes through.
 *
 * `request()` evaluates the policy. Allow returns at once. Deny returns the
 * rule as feedback. Ask creates a Needs-you request, records it, notifies the
 * owner and waits for that one request only, so a pending ask never blocks
 * another task or another factory. Every deny and every owner decision is
 * written to the event log with who, what, approve/deny and when.
 */

import type { Event } from '../events/types.js';
import { ApprovalPolicy } from './policy.js';
import type { ApprovalStore, DecideResult } from './store.js';
import type {
  ApprovalAction,
  ApprovalRequest,
  DecisionVia,
  GateOutcome,
  PolicyDecision,
} from './types.js';

/** Minimal event sink; EventLog and FakeEventLog both fit. */
export interface ApprovalEventSink {
  record(event: Event): void;
}

/** Who is asking and why. */
export interface RequestContext {
  factory: string;
  issue?: number;
  /** Agent id, e.g. `worker-1`. */
  requestedBy: string;
  why: string;
  /** Optional diff to show the owner. */
  diff?: string;
}

export interface ApprovalsOptions {
  policy: ApprovalPolicy;
  store: ApprovalStore;
  events: ApprovalEventSink;
  /** Called after an ask is recorded (HUD feed, phone notifier). Failures are ignored. */
  onRequested?: (request: ApprovalRequest) => void | Promise<void>;
  /** How often a waiting task re-reads the store for decisions made in another process. */
  pollMs?: number;
  now?: () => number;
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(gh[pousr]_[A-Za-z0-9]{20,})/g,
  /\b(sk-[A-Za-z0-9_-]{16,})/g,
  /\b(AKIA[0-9A-Z]{16})\b/g,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  /((?:token|secret|password|passwd|api[_-]?key)\s*[=:]\s*)\S+/gi,
];

/** Hide anything that looks like a credential before it reaches the log or the screen. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (_match, lead: string) =>
      /^(?:gh|sk-|AKIA)/.test(lead) ? '[redacted]' : `${lead}[redacted]`,
    );
  }
  return out;
}

/** The exact command or change, in words the owner can judge. */
export function describeAction(action: ApprovalAction): string {
  switch (action.kind) {
    case 'file.edit':
      return `edit ${action.path}`;
    case 'file.delete':
      return `delete ${action.path}`;
    case 'command':
      return action.command;
    case 'git':
      return `git ${action.op}${action.ref ? ` ${action.ref}` : ''}`;
    case 'config':
      return `change config key ${action.key}`;
    case 'usage':
      return 'raise the usage limit';
    case 'credential':
      return `touch credentials: ${action.target}`;
    case 'network':
      return `network change: ${action.target}`;
    case 'service':
      return `add external service ${action.name}`;
    case 'agent':
      return `${action.op} an agent`;
    case 'pr':
      return action.op === 'open' ? 'open a pull request' : 're-queue QA';
    case 'disable':
      return `disable ${action.target}`;
    default:
      return JSON.stringify(action);
  }
}

export class Approvals {
  private readonly policy: ApprovalPolicy;
  private readonly store: ApprovalStore;
  private readonly events: ApprovalEventSink;
  private readonly onRequested: ApprovalsOptions['onRequested'];
  private readonly pollMs: number;
  private readonly now: () => number;
  private readonly waiters = new Map<string, Array<() => void>>();

  constructor(options: ApprovalsOptions) {
    this.policy = options.policy;
    this.store = options.store;
    this.events = options.events;
    this.onRequested = options.onRequested;
    this.pollMs = options.pollMs ?? 500;
    this.now = options.now ?? Date.now;
  }

  /** What the policy says, without asking anyone or logging. */
  evaluate(action: ApprovalAction): PolicyDecision {
    return this.policy.evaluate(action);
  }

  /**
   * Ask permission for an action. Resolves when the task may proceed (allowed)
   * or must take the feedback and carry on (denied). Rejects only if `signal`
   * aborts while an ask is waiting; the request stays pending for the owner.
   */
  async request(
    action: ApprovalAction,
    ctx: RequestContext,
    options: { signal?: AbortSignal } = {},
  ): Promise<GateOutcome> {
    const decision = this.policy.evaluate(action);
    const summary = redactSecrets(describeAction(action));

    if (decision.level === 'allow') return { allowed: true, level: 'allow' };

    if (decision.level === 'deny') {
      this.events.record({
        kind: 'approval_decision',
        factory: ctx.factory,
        issue: ctx.issue,
        requestedBy: ctx.requestedBy,
        action: summary,
        decision: 'deny',
        decidedBy: 'policy',
        via: 'policy',
        note: decision.reason,
        timestamp: this.now(),
      });
      return {
        allowed: false,
        level: 'deny',
        feedback: `Denied by policy: ${summary} is never allowed (${decision.reason}).`,
      };
    }

    const request = this.store.create({
      factory: ctx.factory,
      issue: ctx.issue,
      requestedBy: ctx.requestedBy,
      action,
      kind: decision.kind,
      subject: decision.subject,
      summary,
      diff: ctx.diff === undefined ? undefined : redactSecrets(ctx.diff),
      why: ctx.why,
      createdAt: this.now(),
    });
    this.events.record({
      kind: 'approval_requested',
      factory: request.factory,
      issue: request.issue,
      requestId: request.id,
      requestedBy: request.requestedBy,
      action: summary,
      why: request.why,
      timestamp: request.createdAt,
    });
    try {
      await this.onRequested?.(request);
    } catch (error) {
      console.warn(`Approval notifier failed for ${request.id}: ${String(error)}`);
    }

    const decided = await this.waitFor(request.id, options.signal);
    if (decided.status === 'approved') {
      return { allowed: true, level: 'ask', requestId: decided.id };
    }
    const note = decided.note ? ` Owner's note: ${decided.note}` : '';
    return {
      allowed: false,
      level: 'ask',
      requestId: decided.id,
      feedback: `The owner denied: ${summary}.${note}`,
    };
  }

  /** Answer a pending request (from the HUD, the CLI or the notifier). */
  decide(
    id: string,
    decision: 'approve' | 'deny',
    via: DecisionVia,
    note?: string,
  ): DecideResult {
    const result = this.store.decide(id, {
      decision,
      decidedBy: 'owner',
      via,
      note,
      at: this.now(),
    });
    if (!result.ok) return result;

    const r = result.request;
    this.events.record({
      kind: 'approval_decision',
      factory: r.factory,
      issue: r.issue,
      requestId: r.id,
      requestedBy: r.requestedBy,
      action: r.summary,
      decision,
      decidedBy: 'owner',
      via,
      note: note === undefined ? undefined : redactSecrets(note),
      timestamp: r.decidedAt ?? this.now(),
    });
    for (const wake of this.waiters.get(id) ?? []) wake();
    return result;
  }

  list(filter: { status?: ApprovalRequest['status']; factory?: string } = {}): ApprovalRequest[] {
    return this.store.list(filter);
  }

  get(id: string): ApprovalRequest | undefined {
    return this.store.get(id);
  }

  /** Wait on one request; other requests are independent promises. */
  private waitFor(id: string, signal?: AbortSignal): Promise<ApprovalRequest> {
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const rest = (this.waiters.get(id) ?? []).filter((w) => w !== wake);
        if (rest.length > 0) this.waiters.set(id, rest);
        else this.waiters.delete(id);
      };
      const onAbort = (): void => {
        cleanup();
        reject(new Error(`Waiting for approval ${id} was aborted`));
      };
      const check = (): void => {
        const current = this.store.get(id);
        if (current && current.status !== 'pending') {
          cleanup();
          resolve(current);
          return;
        }
        timer = setTimeout(check, this.pollMs);
      };

      const wake = (): void => {
        if (timer) clearTimeout(timer);
        check();
      };

      if (signal?.aborted) {
        reject(new Error(`Waiting for approval ${id} was aborted`));
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), wake]);
      check();
    });
  }
}
