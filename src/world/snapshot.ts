/**
 * World snapshot builder: assembles the world state from factory and usage data.
 *
 * Pure function that takes injected dependencies (FactoryStore, usage limits,
 * dispatcher queue, event log, escalation history) and builds a WorldSnapshot.
 * Testable with fake implementations of each dependency.
 */

import type { FactoryStoreState } from '../factory/types.js';
import type { UsageLimitsState } from '../usage/limits.js';
import type { UsageReading } from '../usage/readings.js';
import type { Event } from '../events/types.js';
import type { EscalationConfig } from '../config/types.js';
import type {
  WorldSnapshot,
  Factory,
  Zone,
  Agent,
  DockQueueItem,
  Usage,
  WorldEvent,
  NameplateState,
  AlertLevel,
  VisibleRole,
  IssueState,
  FactoryTier,
  AgentSummary,
  ProposalSummary,
} from './types.js';
import { RECYCLING_BIN_CAPACITY } from './types.js';
import type { SummarySource } from '../summariser/index.js';
import { LineAssigner } from './lines.js';

/** Spread-in `summary` field for an agent, when one has been produced. */
function summaryOf(deps: SnapshotDeps, agentId: string): { summary?: AgentSummary } {
  const summary = deps.summaries?.get(agentId);
  return summary ? { summary } : {};
}

/** The model `genesis run` last logged for this issue's worker round or review, if any. */
function modelOf(deps: SnapshotDeps, factory: string, issue: number | undefined, role: 'worker' | 'reviewer'): string | undefined {
  if (issue === undefined) return undefined;
  for (let i = deps.eventLog.length - 1; i >= 0; i--) {
    const e = deps.eventLog[i];
    if (e.kind === 'run_progress' && role === 'worker' && e.stage === 'worker_round' && e.factory === factory && e.issue === issue && e.model) {
      return e.model;
    }
    if (e.kind === 'review_verdict' && role === 'reviewer' && e.role === 'reviewer' && e.factory === factory && e.issue === issue) {
      return e.model;
    }
  }
  return undefined;
}

/** The round `genesis run` last logged for this issue, falling back to the ladder's count of rounds used. */
function roundOf(deps: SnapshotDeps, factory: string, issue: number | undefined): number | undefined {
  if (issue === undefined) return undefined;
  const ticket = deps.activeIssues.find((a) => a.factory === factory && a.issue === issue);
  if (ticket?.round !== undefined) return ticket.round;
  for (let i = deps.eventLog.length - 1; i >= 0; i--) {
    const e = deps.eventLog[i];
    if (e.kind !== 'run_progress' || e.factory !== factory || e.issue !== issue) continue;
    if (e.stage === 'worker_round') return e.round ?? 1;
    if (e.stage === 'picked') break;
  }
  return ticket?.roundsUsed ? ticket.roundsUsed : undefined;
}

/** The ladder's first model rung: who a fresh issue starts with. */
function firstRungModel(escalation: EscalationConfig): string | undefined {
  const rung = escalation.find((step) => step !== 'needs_you');
  return typeof rung === 'object' ? rung.model : undefined;
}

/** Snapshot builder dependencies: injected for testability. */
export interface SnapshotDeps {
  /** Pending CEO proposals (status `proposed`). */
  proposals?: ProposalSummary[];
  /** Proposals filed automatically today. */
  autoFiled?: ProposalSummary[];
  /** Factory open/closed state. */
  factoryStore: FactoryStoreState;
  /** Issues the senior rescue worker has taken over, per factory id (replay only; GitHub labels don't say). */
  rescueIssues?: Record<string, number>;
  /** Usage limits state machine. */
  usageLimits: UsageLimitsState;
  /** Configured `usage.raise_options`; the limit prompt offers those above the current limit. */
  raiseOptions: number[];
  /** Escalation ladder config. */
  escalation: EscalationConfig;
  /** Queued issues waiting to be started. */
  queuedIssues: IssueState[];
  /** Issues currently in progress (factory, issue, rung). */
  activeIssues: Array<{
    factory: string;
    issue: number;
    /** Ladder position, when the caller knows it (GitHub labels don't say). */
    rungIndex?: number;
    roundsUsed?: number;
    /** The worker round the issue is on, when the caller knows it (replay). */
    round?: number;
    /** From the issue's `genesis:*` label; `review` and `approved` put the reviewer to work. */
    stage?: 'working' | 'review' | 'approved';
  }>;
  /** Live usage reading (the usage file); absent or `unknown` shows the meters empty, never a made-up value. */
  usageReading?: UsageReading;
  /** Configured factory ids, listed even before the store has a record for them. */
  factoryIds?: string[];
  /** Open pull requests per factory id. */
  openPulls?: Record<string, Array<{ number: number; title: string }>>;
  /** Issues waiting on the owner per factory id (labelled needs-you, not parked). */
  needsYouIssues?: Record<string, number[]>;
  /** Issue titles by number. */
  issueTitles?: Record<string, string>;
  /** Event log records. */
  eventLog: Event[];
  /** Factory tier assignments (id -> tier). */
  factoryTiers: Record<string, FactoryTier>;
  /** Headroom tokens saved today. */
  headroomTokensSavedToday: number;
  /** Proxy health status. */
  proxyHealthy: boolean;
  /** Terminal summaries per agent (optional: absent until the summariser is wired in). */
  summaries?: SummarySource;
  /** Count of tickets in the warehouse waiting for a flight. */
  warehouse?: number;
  /** Shipped, unflown tickets the next flight will carry. */
  pendingCrates?: number;
  /** Epoch ms of the next scheduled flight departure, or null if none is scheduled. */
  nextDeparture?: number | null;
  /** Set while a drain is requested: how many tickets are still finishing. */
  draining?: { tickets: number } | null;
  /** Changes merged to main since the running build started and not yet live (absent when none). */
  pendingChanges?: { count: number; urgent: number; oldestAt: number; due: boolean; detectedAt: number } | null;
  /** Set in replay mode: the playback speed. */
  replay?: { speed: number };
  /** How many lines (worker slots) each factory shows: `caps.max_concurrent_claude_sessions`; 1 when absent. */
  lineCount?: number;
  /** Remembers which line each running ticket holds across snapshots; a fresh one per snapshot when absent. */
  lines?: LineAssigner;
  /** Rejected proposals so far (`ProposalStore.rejectedCount()`); the snapshot sends how many sit in the recycling bin. */
  rejectedProposals?: number;
  /** Current time in epoch ms. */
  nowMs: number;
}

/** The id of the worker agent for a zero-based line. */
export function lineAgentId(line: number): string {
  return `worker-${line + 1}`;
}

/** Map alert level from usage metrics. */
function computeAlertLevel(
  weeklyFraction: number,
  weeklyLimit: number,
  fiveHourFraction: number,
  fiveHourPause: number,
): AlertLevel {
  // Red: at any limit.
  if (weeklyFraction >= weeklyLimit || fiveHourFraction >= fiveHourPause) {
    return 'red';
  }
  // Amber: approaching limit (within 10%), or at any alert threshold.
  if (weeklyFraction >= weeklyLimit * 0.9 || weeklyFraction >= 0.3) {
    return 'amber';
  }
  return 'green';
}

/** Raise options above the current limit. */
function computeRaiseOptions(currentLimit: number, options: number[]): number[] {
  return options.filter((o) => o > currentLimit);
}

/** Map a World alert level from usage thresholds. */
export function mapUsageToAlertLevel(
  state: UsageLimitsState,
  readings: { weeklyFraction: number; fiveHourFraction: number },
): AlertLevel {
  return computeAlertLevel(
    readings.weeklyFraction,
    state.weeklyLimit,
    readings.fiveHourFraction,
    0.8, // five_hour_pause threshold
  );
}

/** Map an event-log record to a WorldEvent (or null if not relevant to display). */
export function mapEventToWorldEvent(
  event: Event,
  /** The worker agent id of the line the ticket runs on; `worker-1` when unknown. */
  workerOf: (factory: string, issue: number) => string = () => 'worker-1',
): WorldEvent | null {
  switch (event.kind) {
    case 'model_call':
      // Model calls are implementation detail; not shown in world.
      return null;

    case 'escalation':
      return {
        kind: 'escalation',
        factory: event.factory,
        issue: event.issue,
        rung: event.toRung,
        reason: event.reason,
        timestamp: event.timestamp,
      };

    case 'review_verdict': {
      const role = mapRoleToVisible(event.role);
      return {
        kind: 'verdict',
        factory: event.factory,
        issue: event.issue,
        role,
        ...(event.role === 'plan_reviewer' ? { stage: 'plan' as const } : {}),
        pass: event.pass,
        timestamp: event.timestamp,
      };
    }

    case 'compaction':
      return {
        kind: 'compact',
        factory: event.factory,
        issue: event.issue,
        reason: event.reason,
        timestamp: event.timestamp,
      };

    case 'usage_event':
      // Usage events are internal accounting; not shown in world.
      return null;

    case 'flight':
      return { kind: 'flight', factory: event.factory, flight: event.flight, status: event.status, items: event.items.length, timestamp: event.timestamp };

    case 'check_slot':
      return { kind: 'check_slot', phase: event.phase, id: event.id, ...(event.ticket !== undefined ? { ticket: event.ticket } : {}), timestamp: event.timestamp };

    case 'proposal_rejected':
      return { kind: 'proposal_rejected', proposalId: event.proposalId, title: event.title, timestamp: event.timestamp };

    case 'laya_decision':
      return { kind: 'laya_decision', factory: event.factory, issue: event.issue, role: event.role, fallback: event.fallback, timestamp: event.timestamp };

    case 'audit':
      return {
        kind: 'audit',
        factory: event.factory,
        phase: event.phase,
        ...(event.report !== undefined ? { report: event.report } : {}),
        ...(event.proposals !== undefined ? { proposals: event.proposals } : {}),
        timestamp: event.timestamp,
      };

    case 'drain_started':
      return { kind: 'drain_started', factory: event.factory, tickets: event.tickets, timestamp: event.timestamp };

    case 'drain_finished':
      return { kind: 'drain_finished', factory: event.factory, timestamp: event.timestamp };
    case 'drain_stopped':
      return { kind: 'drain_stopped', factory: event.factory, ticket: event.ticket, minutes: event.minutes, timestamp: event.timestamp };

    case 'ticket_held':
      return { kind: 'ticket_held', factory: event.factory, ticket: event.ticket, blocker: event.blocker, timestamp: event.timestamp };

    case 'ticket_released':
      return { kind: 'ticket_released', factory: event.factory, ticket: event.ticket, timestamp: event.timestamp };

    case 'line_stalled':
    case 'line_resumed':
      return {
        kind: event.kind,
        factory: event.factory,
        agentId: event.line !== undefined ? lineAgentId(event.line) : workerOf(event.factory, event.ticket),
        ticket: event.ticket,
        timestamp: event.timestamp,
      };

    case 'headroom_outage_start':
      return { kind: 'headroom_outage_start', factory: event.factory, timestamp: event.timestamp };

    case 'headroom_outage_end':
      return { kind: 'headroom_outage_end', factory: event.factory, durationMs: event.durationMs, timestamp: event.timestamp };

    case 'run_progress':
      switch (event.stage) {
        case 'picked':
          return { kind: 'issue_started', factory: event.factory, issue: event.issue, timestamp: event.timestamp };
        case 'merged':
          return { kind: 'issue_finished', factory: event.factory, issue: event.issue, timestamp: event.timestamp };
        case 'needs_you':
          return { kind: 'needs_you', factory: event.factory, issue: event.issue, ...(event.reason === 'owner-signoff' ? { reason: event.reason } : {}), timestamp: event.timestamp };
        case 'worker_round':
          return {
            kind: 'summary',
            factory: event.factory,
            agentId: workerOf(event.factory, event.issue),
            issue: event.issue,
            text: `Worker round ${event.round ?? 1} on issue #${event.issue}${event.model ? ` (${event.model})` : ''}`,
            round: event.round ?? 1,
            timestamp: event.timestamp,
          };
        case 'review_filed':
          return {
            kind: 'summary',
            factory: event.factory,
            agentId: workerOf(event.factory, event.issue),
            issue: event.issue,
            text: `Sent a visual for review${event.detail ? `: ${event.detail}` : ''}`,
            timestamp: event.timestamp,
          };
        case 'design_requested':
          return {
            kind: 'summary',
            factory: event.factory,
            agentId: workerOf(event.factory, event.issue),
            issue: event.issue,
            text: `Asked the artist for a design${event.detail ? `: ${event.detail}` : ''}`,
            design: { phase: 'requested' },
            timestamp: event.timestamp,
          };
        case 'design_done':
          return {
            kind: 'summary',
            factory: event.factory,
            agentId: workerOf(event.factory, event.issue),
            issue: event.issue,
            text: `The artist delivered a design${event.detail ? `: ${event.detail}` : ''}`,
            design: { phase: 'done', ...(event.askOwner ? { askOwner: true } : {}) },
            timestamp: event.timestamp,
          };
        case 'pr_opened':
          return {
            kind: 'summary',
            factory: event.factory,
            agentId: workerOf(event.factory, event.issue),
            issue: event.issue,
            text: `Opened PR #${event.pr} for issue #${event.issue}`,
            timestamp: event.timestamp,
          };
      }
      return null;

    case 'poller_alert':
      if (event.eventType === 'weekly_limit') {
        return { kind: 'limit_reached', factory: event.factory, timestamp: event.timestamp };
      }
      if (event.eventType === 'alert') {
        return { kind: 'usage_alert', level: 'amber', message: event.message, timestamp: event.timestamp };
      }
      return null;

    case 'ceo_auto_approved':
      return {
        kind: 'summary',
        factory: event.factory,
        agentId: 'ceo',
        issue: event.issue,
        text: `CEO filed #${event.issue} automatically (${event.category}): ${event.title}`,
        timestamp: event.timestamp,
      };

    case 'factory_open_close':
      return event.event === 'open'
        ? { kind: 'factory_opened', factory: event.factory, timestamp: event.timestamp }
        : {
            kind: 'factory_closed',
            factory: event.factory,
            reason: 'manual-close',
            timestamp: event.timestamp,
          };

    default:
      return null;
  }
}

/** Map a RoleName to a VisibleRole for display. */
function mapRoleToVisible(role: string): VisibleRole {
  switch (role) {
    case 'reviewer':
      return 'reviewer';
    case 'critic':
      return 'critic';
    case 'worker':
      return 'worker';
    default:
      return 'worker';
  }
}

/** Compute the nameplate state for a factory. */
function computeNameplate(factoryOpen: boolean, closedReason: string | null, needsYou: number): NameplateState {
  if (!factoryOpen) {
    return closedReason === 'weekly-limit' ? 'paused-awaiting-CEO' : 'paused-awaiting-CEO';
  }
  return needsYou > 0 ? 'needs-you' : 'normal';
}

/**
 * Before `genesis run` and `genesis serve` agreed on factory ids, the run logged its
 * events under 'default'. With a single factory those events belong to it.
 */
export const LEGACY_FACTORY_ID = 'default';

/** Build the world snapshot from dependencies. */
export function buildSnapshot(deps: SnapshotDeps): WorldSnapshot {
  const nowMs = deps.nowMs;

  // Map usage metrics from the live reading; an unknown meter shows as empty, not as a guess.
  const reading = deps.usageReading;
  const weeklyFraction = reading?.weekly ?? 0;
  const fiveHourFraction = reading?.fiveHour ?? 0;

  const usage: Usage = {
    weeklyFraction,
    weeklyResetsAtMs: reading?.weeklyResetsAtMs ?? deps.usageLimits.lastWeeklyResetsAtMs ?? nowMs,
    fiveHourFraction,
    fiveHourResetsAtMs: reading?.fiveHourResetsAtMs ?? nowMs,
    currentLimit: deps.usageLimits.weeklyLimit,
    alertLevel: computeAlertLevel(
      weeklyFraction,
      deps.usageLimits.weeklyLimit,
      fiveHourFraction,
      0.8,
    ),
    awaitingCEO: !deps.usageLimits.factoryOpen && deps.usageLimits.closedReason === 'weekly-limit',
    headroomTokensSavedToday: deps.headroomTokensSavedToday,
    raiseOptions: computeRaiseOptions(deps.usageLimits.weeklyLimit, deps.raiseOptions),
  };

  // Build factories.
  const records = { ...deps.factoryStore.factories };
  for (const id of deps.factoryIds ?? []) {
    records[id] ??= { id, isOpen: true };
  }
  const lineCount = Math.max(1, deps.lineCount ?? 1);
  const lines = deps.lines ?? new LineAssigner();
  const lineOf = lines.assign(deps.activeIssues, lineCount);
  const factories: Factory[] = Object.values(records).map((record) => {
    const tier = deps.factoryTiers[record.id] ?? 'silver';
    const isOpen = record.isOpen;
    const closedReason = record.reason ?? null;
    const needsYou = deps.needsYouIssues?.[record.id];
    const nameplate = computeNameplate(isOpen, closedReason, needsYou?.length ?? 0);

    // One main zone: a worker per line, each holding its running ticket; the reviewer takes the
    // first ticket in review.
    const reviewing = deps.activeIssues.find((a) => a.factory === record.id && (a.stage === 'review' || a.stage === 'approved'));
    const workers: Agent[] = Array.from({ length: lineCount }, (_, line) => {
      const id = lineAgentId(line);
      const ticket = deps.activeIssues.find((a) => a.factory === record.id && lineOf.get(`${a.factory}#${a.issue}`) === line);
      const working = ticket !== undefined && ticket.stage !== 'review' && ticket.stage !== 'approved';
      const round = working ? roundOf(deps, record.id, ticket.issue) : undefined;
      return {
        id,
        name: `Line ${line + 1}`,
        role: 'worker',
        model: modelOf(deps, record.id, ticket?.issue, 'worker') ?? firstRungModel(deps.escalation) ?? 'muse',
        activity: working ? 'working' : 'idle',
        currentIssue: working ? ticket.issue : null,
        ...(round !== undefined ? { round } : {}),
        contextFill: 0,
        ...summaryOf(deps, id),
      };
    });
    const zones: Zone[] = [
      {
        id: 'main',
        agents: [
          ...workers,
          {
            id: 'reviewer-1',
            role: 'reviewer',
            model: modelOf(deps, record.id, (reviewing ?? deps.activeIssues.find((a) => a.factory === record.id))?.issue, 'reviewer') ?? 'sonnet',
            activity: reviewing ? 'reviewing' : 'idle',
            currentIssue: reviewing ? reviewing.issue : null,
            contextFill: 0,
            ...summaryOf(deps, 'reviewer-1'),
          },
          ...(deps.rescueIssues?.[record.id] !== undefined
            ? [
                {
                  id: 'rescue-senior-1',
                  role: 'rescue-senior' as const,
                  model: 'sonnet',
                  activity: 'working' as const,
                  currentIssue: deps.rescueIssues[record.id],
                  contextFill: 0,
                },
              ]
            : []),
        ],
      },
    ];

    // Dock queue: open pull requests waiting to merge.
    const dockQueue: DockQueueItem[] = (deps.openPulls?.[record.id] ?? []).map((pr) => ({
      number: pr.number,
      title: pr.title,
      waitingMs: 0,
    }));

    return {
      id: record.id,
      name: record.id.split('/')[1] ?? record.id,
      repo: `https://github.com/${record.id}`,
      tier,
      isOpen,
      nameplate,
      zones,
      dockQueue,
      ...(needsYou ? { needsYou } : {}),
    };
  });

  // Map event log to world events.
  const onlyFactory = factories.length === 1 ? factories[0].id : undefined;
  const events: WorldEvent[] = deps.eventLog
    .map((e) => mapEventToWorldEvent(e, (factory, issue) => lineAgentId(lines.lineOf(factory, issue) ?? 0)))
    .filter((e) => e !== null)
    .map((e) =>
      onlyFactory && 'factory' in e && e.factory === LEGACY_FACTORY_ID ? { ...e, factory: onlyFactory } : e,
    )
    .reverse(); // Newest first.

  return {
    schemaVersion: '1.0',
    ...(deps.issueTitles ? { issueTitles: deps.issueTitles } : {}),
    generatedAt: nowMs,
    hq: {
      usage,
      proxyHealthy: deps.proxyHealthy,
      ...(deps.warehouse !== undefined ? { warehouse: deps.warehouse } : {}),
      ...(deps.pendingCrates !== undefined ? { pendingCrates: deps.pendingCrates } : {}),
      ...(deps.nextDeparture !== undefined ? { nextDeparture: deps.nextDeparture } : {}),
      ...(deps.draining ? { draining: deps.draining } : {}),
      ...(deps.pendingChanges ? { pendingChanges: deps.pendingChanges } : {}),
      ...(deps.replay ? { replay: deps.replay } : {}),
      ...(deps.rejectedProposals !== undefined ? { recyclingBin: deps.rejectedProposals % RECYCLING_BIN_CAPACITY } : {}),
    },
    factories,
    proposals: deps.proposals ?? [],
    ...(deps.autoFiled ? { autoFiled: deps.autoFiled } : {}),
    events,
  };
}
