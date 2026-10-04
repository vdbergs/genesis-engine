/**
 * World snapshot builder: assembles the world state from factory and usage data.
 *
 * Pure function that takes injected dependencies (FactoryStore, usage limits,
 * dispatcher queue, event log, escalation history) and builds a WorldSnapshot.
 * Testable with fake implementations of each dependency.
 */

import type { FactoryStoreState } from '../factory/types.js';
import type { UsageLimitsState } from '../usage/limits.js';
import type { Event } from '../events/types.js';
import type { EscalationConfig } from '../config/types.js';
import type {
  WorldSnapshot,
  Factory,
  Zone,
  DockQueueItem,
  Usage,
  WorldEvent,
  NameplateState,
  AlertLevel,
  VisibleRole,
  IssueState,
  FactoryTier,
  AgentSummary,
} from './types.js';
import type { SummarySource } from '../summariser/index.js';

/** Spread-in `summary` field for an agent, when one has been produced. */
function summaryOf(deps: SnapshotDeps, agentId: string): { summary?: AgentSummary } {
  const summary = deps.summaries?.get(agentId);
  return summary ? { summary } : {};
}

/** Snapshot builder dependencies: injected for testability. */
export interface SnapshotDeps {
  /** Factory open/closed state. */
  factoryStore: FactoryStoreState;
  /** Usage limits state machine. */
  usageLimits: UsageLimitsState;
  /** Escalation ladder config. */
  escalation: EscalationConfig;
  /** Queued issues waiting to be started. */
  queuedIssues: IssueState[];
  /** Issues currently in progress (factory, issue, rung). */
  activeIssues: Array<{ factory: string; issue: number; rungIndex: number; roundsUsed: number }>;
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
  /** Current time in epoch ms. */
  nowMs: number;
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
export function mapEventToWorldEvent(event: Event): WorldEvent | null {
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
function computeNameplate(factoryOpen: boolean, closedReason: string | null): NameplateState {
  if (!factoryOpen) {
    return closedReason === 'weekly-limit' ? 'paused-awaiting-CEO' : 'paused-awaiting-CEO';
  }
  return 'normal';
}

/** Build the world snapshot from dependencies. */
export function buildSnapshot(deps: SnapshotDeps): WorldSnapshot {
  const nowMs = deps.nowMs;

  // Map usage metrics.
  const weeklyFraction = 0.5; // Placeholder; would come from live readings.
  const fiveHourFraction = 0.4;

  const usage: Usage = {
    weeklyFraction,
    weeklyResetsAtMs: deps.usageLimits.lastWeeklyResetsAtMs ?? nowMs,
    fiveHourFraction,
    fiveHourResetsAtMs: nowMs + 5 * 60 * 60 * 1000, // Placeholder.
    currentLimit: deps.usageLimits.weeklyLimit,
    alertLevel: computeAlertLevel(
      weeklyFraction,
      deps.usageLimits.weeklyLimit,
      fiveHourFraction,
      0.8,
    ),
    awaitingCEO: !deps.usageLimits.factoryOpen && deps.usageLimits.closedReason === 'weekly-limit',
    headroomTokensSavedToday: deps.headroomTokensSavedToday,
  };

  // Build factories.
  const factories: Factory[] = Object.values(deps.factoryStore.factories).map((record) => {
    const tier = deps.factoryTiers[record.id] ?? 'silver';
    const isOpen = record.isOpen;
    const closedReason = record.reason ?? null;
    const nameplate = computeNameplate(isOpen, closedReason);

    // For now, each factory has a main zone with idle agents.
    // A more complete implementation would wire in active agents from the dispatcher.
    const zones: Zone[] = [
      {
        id: 'main',
        agents: [
          {
            id: 'worker-1',
            role: 'worker',
            model: 'muse',
            activity: 'idle',
            currentIssue: null,
            contextFill: 0,
            ...summaryOf(deps, 'worker-1'),
          },
          {
            id: 'reviewer-1',
            role: 'reviewer',
            model: 'sonnet',
            activity: 'idle',
            currentIssue: null,
            contextFill: 0,
            ...summaryOf(deps, 'reviewer-1'),
          },
        ],
      },
    ];

    // Dock queue: PRs waiting for review (placeholder).
    const dockQueue: DockQueueItem[] = [];

    return {
      id: record.id,
      name: record.id.split('/')[1] ?? record.id,
      repo: `https://github.com/${record.id}`,
      tier,
      isOpen,
      nameplate,
      zones,
      dockQueue,
    };
  });

  // Map event log to world events.
  const events: WorldEvent[] = deps.eventLog
    .map((e) => mapEventToWorldEvent(e))
    .filter((e) => e !== null)
    .reverse(); // Newest first.

  return {
    schemaVersion: '1.0',
    generatedAt: nowMs,
    hq: {
      usage,
      proxyHealthy: deps.proxyHealthy,
    },
    factories,
    events,
  };
}
