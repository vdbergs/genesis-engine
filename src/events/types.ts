/**
 * Event log types: model calls, escalations, verdicts, usage, and factory lifecycle.
 *
 * Events are recorded as JSONL (one JSON object per line) to a daily file
 * in the state directory. Never log prompts, code, or secrets — only metadata
 * (role, model, tokens, durations, rung positions, pass/fail status).
 */

import type { ModelName, RoleName } from '../config/types.js';
import type { LayaReading } from '../dispatcher/triage.js';
import type { NeedsYouReason } from '../needs-you/reasons.js';

/** Model call event: tokens, duration, whether via proxy (always true). */
export interface ModelCallEvent {
  kind: 'model_call';
  factory: string;
  issue: number;
  role: RoleName;
  model: ModelName;
  effort: 'low' | 'medium';
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  viaProxy: true;
  timestamp: number;
}

/** Escalation event: issue moved from one rung to another. */
export interface EscalationEvent {
  kind: 'escalation';
  factory: string;
  issue: number;
  fromRung: number;
  toRung: number;
  reason: string;
  timestamp: number;
}

/** Review verdict event: issue passed or failed review at a rung. */
export interface ReviewVerdictEvent {
  kind: 'review_verdict';
  factory: string;
  issue: number;
  /** Who gave the verdict; plan_reviewer reviews the plan before coding. */
  role: RoleName | 'plan_reviewer' | 'qa' | 'artist';
  rung: number;
  pass: boolean;
  /** Model that produced the verdict. */
  model?: string;
  /** Verdict: 'approve' or 'reject' ('split' from the plan reviewer). */
  verdict?: 'approve' | 'reject' | 'split';
  /** Notes from the reviewer or critic. */
  notes?: string[];
  /** Non-blocking followups from the reviewer or critic (never a reason to reject). */
  followups?: string[];
  timestamp: number;
}

/** Usage event: tokens consumed, adjusted for compression. */
export interface UsageEvent {
  kind: 'usage_event';
  factory: string;
  provider: string;
  tokens: number;
  timestamp: number;
}

/** Factory lifecycle: open or close (paired transitions). */
export interface FactoryOpenCloseEvent {
  kind: 'factory_open_close';
  factory: string;
  event: 'open' | 'close';
  timestamp: number;
}

/** Context compaction: a handoff note written when context is full. */
export interface CompactionEvent {
  kind: 'compaction';
  factory: string;
  issue: number;
  model: ModelName;
  reason: string;
  timestamp: number;
}

/** An agent asked the owner for permission (an ask-level action). */
export interface ApprovalRequestedEvent {
  kind: 'approval_requested';
  factory: string;
  issue?: number;
  requestId: string;
  requestedBy: string;
  /** The command or change, secrets redacted. */
  action: string;
  why: string;
  timestamp: number;
}

/** An approval was decided: by the owner (ask) or by the policy (deny). */
export interface ApprovalDecisionEvent {
  kind: 'approval_decision';
  factory: string;
  issue?: number;
  /** Absent for policy denials, which never become a request. */
  requestId?: string;
  requestedBy: string;
  action: string;
  decision: 'approve' | 'deny';
  /** `owner` or `policy`. */
  decidedBy: string;
  via: 'client' | 'cli' | 'notifier' | 'policy';
  note?: string;
  timestamp: number;
}

/** Poller alert: usage alert, limit reached, or pause event. */
export interface PollerAlertEvent {
  kind: 'poller_alert';
  factory: string;
  eventType: 'alert' | 'weekly_limit' | 'five_hour_pause' | 'five_hour_resume' | 'weekly_reset' | 'readings_unavailable';
  fraction?: number; // Usage fraction for alert/limit events
  message: string;
  timestamp: number;
}

/** Headroom proxy down: health check failed; skipping work. */
export interface HeadroomDownEvent {
  kind: 'headroom_down';
  factory: string;
  consecutiveFailures: number;
  timestamp: number;
}

/** One watchdog restart of the Headroom service, and whether the proxy came back. */
export interface HeadroomRestartEvent {
  kind: 'headroom_restart';
  /** Marks the entry in the outage log as an automatic restart by the watchdog. */
  reason: 'watchdog-restart';
  factory: string;
  attempt: number;
  outcome: 'restarted' | 'failed' | 'timeout';
  timestamp: number;
}

/** Headroom health went from healthy to unhealthy; repeated unhealthy checks write no further start. */
export interface HeadroomOutageStartEvent {
  kind: 'headroom_outage_start';
  factory: string;
  timestamp: number;
}

/** Headroom recovered; `durationMs` is the time since the matching start. */
export interface HeadroomOutageEndEvent {
  kind: 'headroom_outage_end';
  factory: string;
  durationMs: number;
  timestamp: number;
}

/** A model call waited on, or was refused by, an unhealthy Headroom proxy. */
export interface HeadroomBlockedEvent {
  kind: 'headroom_blocked';
  /** `retry`: waiting to read health again; `recovered`: healthy after retries; `failed`: gave up. */
  outcome: 'retry' | 'recovered' | 'failed';
  reason: string;
  attempt: number;
  waitMs: number;
  caller?: string;
  timestamp: number;
}

/** A step of `genesis run` on one issue: picked, worker round, PR opened, merged, needs-you. */
export type RunProgressEvent = RunProgressBase &
  (
    | { stage: 'picked' | 'worker_round' | 'pr_opened' | 'main_merged' | 'browser_tests' | 'review_filed' | 'design_requested' | 'design_done' | 'merged'; reason?: undefined }
    // Needs-you always says why; events logged before reason codes existed lack it and count as `other`.
    | { stage: 'needs_you'; reason: NeedsYouReason }
  );

interface RunProgressBase {
  kind: 'run_progress';
  factory: string;
  issue: number;
  /** Worker round number, for `worker_round`. */
  round?: number;
  /** Model on the ladder rung, for `worker_round`. */
  model?: string;
  /** Pull request number, for `pr_opened` and `merged`. */
  pr?: number;
  /**
   * What happened, for `main_merged` (Genesis merged the base into an approved branch itself),
   * or the request's title for `review_filed`, `design_requested` and `design_done`.
   */
  detail?: string;
  /** For `design_done`: the design went to the owner's review inbox instead of back to the line. */
  askOwner?: boolean;
  timestamp: number;
}

/** Scheduled run start or skip: records when the internal scheduler starts or skips a run. */
export interface RunScheduledEvent {
  kind: 'run_scheduled';
  factory: string;
  action: 'start' | 'skip';
  reason: string;
  timestamp: number;
}

/** A flight: the warehouse flew to GitHub (shipped), could not (grounded), or the slot was skipped for want of cargo. */
export interface FlightEvent {
  kind: 'flight';
  factory: string;
  flight: number;
  status: 'shipped' | 'grounded' | 'skipped';
  /** Ticket numbers on board. */
  items: number[];
  commit?: string;
  message: string;
  timestamp: number;
}

/**
 * A full check's turn at the check slots: it waited (`queued`), took a slot (`started`) or gave it
 * back (`ended`). `id` pairs one check's events; `ticket` is absent for a flight's own verify.
 */
export interface CheckSlotEvent {
  kind: 'check_slot';
  phase: 'queued' | 'started' | 'ended';
  id: number;
  ticket?: number;
  timestamp: number;
}

/** The dispatcher's size and risk for a new ticket: the rules' answer, Laya's, and which one decided. */
export interface DispatchDecisionEvent {
  kind: 'dispatch_decision';
  factory: string;
  issue: number;
  size: 'small' | 'normal' | 'large';
  risky: boolean;
  decidedBy: 'laya' | 'rules' | 'cloud';
  rules: { size: 'small' | 'normal' | 'large'; risky: boolean };
  laya: LayaReading;
  timestamp: number;
}

// Why a round ended without a merge: the pipeline part that failed.
export const ROUND_FAILURE_REASONS = [
  'plan_rejected',
  'review_changes',
  'unit_tests',
  'browser_tests',
  'full_check',
  'drift',
  'other',
] as const;
export type RoundFailureReason = (typeof ROUND_FAILURE_REASONS)[number];

/** A round ended without a merge; `step` is the failing step in words, `round` the index in this pick. */
export interface RoundFailedEvent {
  kind: 'round_failed';
  factory: string;
  issue: number;
  round: number;
  reason: RoundFailureReason;
  step: string;
  /** The start of the failing output, for the next round's worker. */
  excerpt?: string;
  timestamp: number;
}

/** A worker round started; says whether the brief carried the previous round's failure. */
export interface RoundStartedEvent {
  kind: 'round_started';
  factory: string;
  issue: number;
  round: number;
  prior_reason_included: boolean;
  timestamp: number;
}

/** Why Laya was replaced by the cloud model, or dropped back to shadow after a spot check. */
export type FallbackReason = 'unreachable' | 'invalid_output' | 'spot_check_drift' | 'cold-start' | 'other';

/** A Laya routing or pass/fail decision; `fallback` is true when Claude's path decided instead. */
export interface LayaDecisionEvent {
  kind: 'laya_decision';
  factory: string;
  issue: number;
  role: 'routing' | 'pass_fail' | 'triage';
  fallback: boolean;
  detail: string;
  /** Set on live decisions. */
  model?: string;
  spotChecked?: boolean;
  mode?: 'shadow' | 'live';
  /** Set on fallbacks, and on a drop back to shadow after a spot check. */
  fallbackReason?: FallbackReason;
  timestamp: number;
}

/** The owner rejected a CEO proposal; the world carries it to the recycling yard. */
export interface ProposalRejectedEvent {
  kind: 'proposal_rejected';
  proposalId: string;
  title: string;
  timestamp: number;
}

/** Laya fell back to the cloud model (`started`, with the reason) or came back (`recovered`). */
export interface LayaFallbackEvent {
  kind: 'laya_fallback';
  factory: string;
  phase: 'started' | 'recovered';
  reason?: string;
  /** Why Laya was replaced: it ran past its time limit, or Ollama could not be reached. */
  cause?: 'timeout' | 'unreachable';
  fallbackReason?: FallbackReason;
  timestamp: number;
}

/** A pull request's CI went red and the Chief Engineer acted on it; `cause` says why. */
export interface CiRedEvent {
  kind: 'ci_red';
  factory: string;
  pr: number;
  issue?: number;
  cause: 'drift' | 'stale_lockfile' | 'other';
  timestamp: number;
}

/** A drift revert was requeued once on a fresh branch from local main instead of raised as needs-you. */
export interface DriftRequeueEvent {
  kind: 'drift_requeue';
  factory: string;
  pr: number;
  issue?: number;
  timestamp: number;
}

/** A worker round's full check ended; `pass` says whether the tests passed. */
export interface FullCheckResultEvent {
  kind: 'full_check_result';
  factory: string;
  issue: number;
  pass: boolean;
  timestamp: number;
}

/** A session ran out of turns; `lastStep` is the last tool it called. */
export interface TurnLimitEvent {
  kind: 'turn_limit';
  factory: string;
  issue: number;
  role: string;
  turns: number;
  lastStep: string;
  timestamp: number;
}

/** The worker's self-check (the plan's test commands) before review: passed first time, after one self-fix, or failed. */
export interface SelfCheckResultEvent {
  kind: 'self_check_result';
  factory: string;
  issue: number;
  round: number;
  outcome: 'first_time' | 'after_fix' | 'failed' | 'plan_problem';
  timestamp: number;
}

/** A ticket branch was rebased onto local main just before its full check. */
export interface RebasedBeforeCheckEvent {
  kind: 'rebased_before_check';
  factory: string;
  issue: number;
  /** The main commit the branch was based on before the rebase. */
  mainBefore: string;
  /** The main commit it was rebased onto. */
  mainAfter: string;
  timestamp: number;
}

/** The CEO filed a proposal without the owner (`ceo.auto_approve`); the owner can still reject the ticket. */
export interface CeoAutoApprovedEvent {
  kind: 'ceo_auto_approved';
  factory: string;
  issue: number;
  title: string;
  category: string;
  timestamp: number;
}

/** An audit run: it started, its report was written, its suggestions went to the CEO. */
export interface AuditEvent {
  kind: 'audit';
  factory: string;
  phase: 'started' | 'report_written' | 'handed_to_ceo';
  /** Where the report is, for `report_written`. */
  report?: string;
  /** How many suggestions were added as proposals, for `handed_to_ceo`. */
  proposals?: number;
  timestamp: number;
}

/** Genesis started draining for a restart: nothing new is picked, running tickets finish. */
export interface DrainStartedEvent {
  kind: 'drain_started';
  factory: string;
  /** Tickets still running when the drain began. */
  tickets?: number;
  timestamp: number;
}

/** The CEO announced a lunch break: a drain for a restart, started by the CEO or the owner. */
export interface LunchStartedEvent {
  kind: 'lunch_started';
  factory: string;
  reason: string;
  /** Tickets whose changes wait for the restart. */
  tickets: number[];
  timestamp: number;
}

/** The last running ticket is done; the drain is over and the process exits for its restart. */
export interface DrainFinishedEvent {
  kind: 'drain_finished';
  factory: string;
  timestamp: number;
}

/** The drain time limit stopped a ticket that was still running; its work is saved and it returns to the backlog. */
export interface DrainStoppedEvent {
  kind: 'drain_stopped';
  factory: string;
  ticket: number;
  /** Whole minutes the drain had lasted when the ticket was stopped. */
  minutes: number;
  timestamp: number;
}

/** The file-overlap scheduler holds a ticket back because `blocker` is running on the same files. */
export interface TicketHeldEvent {
  kind: 'ticket_held';
  factory: string;
  ticket: number;
  blocker: number;
  timestamp: number;
}

/** A held ticket is let go: the blocker is done, or the ticket was picked or closed. */
export interface TicketReleasedEvent {
  kind: 'ticket_released';
  factory: string;
  ticket: number;
  timestamp: number;
}

/** The Foreman fixed an operational problem itself (or opened an incident for one); `ticket` is absent for an incident. */
export interface ForemanFixEvent {
  kind: 'foreman_fix';
  factory: string;
  fix: 'holder_stopped' | 'stageless_requeued' | 'incident_opened';
  ticket?: number;
  detail: string;
  timestamp: number;
}

/** The Foreman's activity check found no progress on a ticket's line; `line` is absent when the line is not known. */
export interface LineStalledEvent {
  kind: 'line_stalled';
  factory: string;
  line?: number;
  ticket: number;
  timestamp: number;
}

/** A stalled line moves again (activity returned) or its round ended. */
export interface LineResumedEvent {
  kind: 'line_resumed';
  factory: string;
  line?: number;
  ticket: number;
  timestamp: number;
}

/** The plan reviewer's verdict, written once per plan_reviewer session. A reject always has a reason code. */
export interface PlanVerdictEvent {
  kind: 'plan_verdict';
  factory: string;
  issue: number;
  /** Plan revision the verdict is on (1 for the first plan). */
  revision: number;
  /** The plan_reviewer session that gave the verdict. */
  session: string;
  verdict: 'approve' | 'reject' | 'split';
  /** Why the plan was rejected (reject only). */
  reason?: string;
  timestamp: number;
}

/** Union of all event types. */
export type Event =
  | ModelCallEvent
  | EscalationEvent
  | ReviewVerdictEvent
  | PlanVerdictEvent
  | UsageEvent
  | FactoryOpenCloseEvent
  | CompactionEvent
  | ApprovalRequestedEvent
  | ApprovalDecisionEvent
  | PollerAlertEvent
  | HeadroomDownEvent
  | HeadroomRestartEvent
  | HeadroomOutageStartEvent
  | HeadroomOutageEndEvent
  | HeadroomBlockedEvent
  | RunProgressEvent
  | RunScheduledEvent
  | FlightEvent
  | CheckSlotEvent
  | DispatchDecisionEvent
  | LayaDecisionEvent
  | LayaFallbackEvent
  | ProposalRejectedEvent
  | CiRedEvent
  | DriftRequeueEvent
  | FullCheckResultEvent
  | TurnLimitEvent
  | SelfCheckResultEvent
  | RebasedBeforeCheckEvent
  | CeoAutoApprovedEvent
  | AuditEvent
  | RoundFailedEvent
  | RoundStartedEvent
  | DrainStartedEvent
  | LunchStartedEvent
  | DrainFinishedEvent
  | DrainStoppedEvent
  | TicketHeldEvent
  | TicketReleasedEvent
  | ForemanFixEvent
  | LineStalledEvent
  | LineResumedEvent;
