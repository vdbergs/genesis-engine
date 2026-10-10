/**
 * World state types: typed snapshot of factories, agents, issues, usage and events.
 *
 * Designed for browser import with `import type`. Contains only types; no Node
 * or runtime imports. Compiles with lib: ["ES2022", "DOM"].
 */

/** Semantic version of the snapshot schema. */
export type SchemaVersion = '1.0';

/** Roles visible in the world. */
export type VisibleRole =
  'worker' | 'reviewer' | 'critic' | 'rescue-senior' | 'rescue-chief' | 'cleaning-crew';

/** Nameplate states shown in the world. */
export type NameplateState = 'normal' | 'paused-awaiting-CEO' | 'needs-you';

/** Agent activity states. */
export type AgentActivity = 'idle' | 'working' | 'reviewing' | 'walking' | 'compacting';

/** Usage alert levels. */
export type AlertLevel = 'green' | 'amber' | 'red';

/** Factory tier. */
export type FactoryTier = 'bronze' | 'silver' | 'gold';

/** Issue state: which model tier is currently handling it, or if it's finished. */
export interface IssueState {
  /** Issue number on GitHub. */
  number: number;
  /** Issue title. */
  title: string;
  /** Current rung index (-1 for local, 0+ for escalation ladder, terminal for needs-you). */
  rungIndex: number;
  /** Rounds (rejections) used at the current rung. */
  roundsUsed: number;
  /** True if flagged as risky by the dispatcher. */
  risky: boolean;
  /** True if flagged as small by the dispatcher. */
  small: boolean;
}

/** Plain-words summary of what an agent is doing, from the terminal summariser. */
export interface AgentSummary {
  text: string;
  /** Epoch ms when the summary was produced. */
  updatedAt: number;
}

/** Agent (zone worker): a role doing work on a single issue or idle. */
export interface Agent {
  /** Unique ID (e.g., "worker-1", "reviewer-main"). */
  id: string;
  /** Display name (e.g., "Line 3" for a worker line); absent when the id is enough. */
  name?: string;
  /** Role this agent plays. */
  role: VisibleRole;
  /** Model name (e.g., "muse", "sonnet", "qwen"). */
  model: string;
  /** Current activity. */
  activity: AgentActivity;
  /** Current issue number, or null if idle. */
  currentIssue: number | null;
  /** Worker round the current issue is on; absent while idle or before the first round is known. */
  round?: number;
  /** Context fill 0-1 (0 = empty, 1 = full). Drives visual clutter for local models. */
  contextFill: number;
  /** What the agent is doing right now, in plain words; absent until first summarised. */
  summary?: AgentSummary;
}

/** Zone: a factory location where agents work (e.g., "main" for main building). */
export interface Zone {
  /** Zone ID (e.g., "main", "backup"). */
  id: string;
  /** Agents working in this zone. */
  agents: Agent[];
}

/** Pull request in the dock queue waiting for review. */
export interface DockQueueItem {
  /** PR number. */
  number: number;
  /** PR title. */
  title: string;
  /** How long it's been waiting (epoch ms). */
  waitingMs: number;
}

/** Factory: one repository. */
export interface Factory {
  /** Repository ID (e.g., "owner/repo"). */
  id: string;
  /** Repository name. */
  name: string;
  /** Repository URL. */
  repo: string;
  /** Factory tier. */
  tier: FactoryTier;
  /** Whether this factory accepts new issues. */
  isOpen: boolean;
  /** Nameplate state shown to users. */
  nameplate: NameplateState;
  /** Work zones (agents and their current tasks). */
  zones: Zone[];
  /** Pull requests waiting for review. */
  dockQueue: DockQueueItem[];
  /** Open issues waiting on the owner (labelled needs-you, not parked). */
  needsYou?: number[];
}

/** Pending CEO proposal summary for display. */
export interface ProposalSummary {
  /** Proposal ID. */
  id: string;
  /** Proposal title. */
  title: string;
  /** Proposal motivation. */
  why: string;
  /** Number of build items. */
  buildCount: number;
  /** Build bullets. */
  build: string[];
  /** Acceptance bullets. */
  acceptance: string[];
  /** The ticket number, for a proposal filed automatically. */
  issue?: number;
}

/** Current usage metrics and alerts. */
export interface Usage {
  /** Weekly usage as fraction 0-1. */
  weeklyFraction: number;
  /** Epoch ms when the weekly window resets. */
  weeklyResetsAtMs: number;
  /** 5-hour usage as fraction 0-1. */
  fiveHourFraction: number;
  /** Epoch ms when the 5-hour window resets. */
  fiveHourResetsAtMs: number;
  /** Current weekly limit as fraction 0-1. */
  currentLimit: number;
  /** Alert level based on usage. */
  alertLevel: AlertLevel;
  /** True if factory is paused awaiting CEO's decision to raise the limit. */
  awaitingCEO: boolean;
  /** Tokens saved today by Headroom compression. */
  headroomTokensSavedToday: number;
  /** Raise options above the current limit. */
  raiseOptions: number[];
}

/** World event: discriminated union of factory and orchestrator lifecycle events. */
export type WorldEvent =
  | { kind: 'issue_started'; factory: string; issue: number; timestamp: number }
  | { kind: 'issue_finished'; factory: string; issue: number; timestamp: number }
  | { kind: 'drain_started'; factory: string; tickets?: number; timestamp: number }
  | { kind: 'drain_finished'; factory: string; timestamp: number }
  | { kind: 'drain_stopped'; factory: string; ticket: number; minutes: number; timestamp: number }
  | { kind: 'ticket_held'; factory: string; ticket: number; blocker: number; timestamp: number }
  | { kind: 'ticket_released'; factory: string; ticket: number; timestamp: number }
  | { kind: 'line_stalled'; factory: string; agentId: string; ticket: number; timestamp: number }
  | { kind: 'line_resumed'; factory: string; agentId: string; ticket: number; timestamp: number }
  | { kind: 'headroom_outage_start'; factory: string; timestamp: number }
  | { kind: 'headroom_outage_end'; factory: string; durationMs: number; timestamp: number }
  | {
      kind: 'escalation';
      factory: string;
      issue: number;
      rung: number;
      reason: string;
      timestamp: number;
    }
  | {
      kind: 'verdict';
      factory: string;
      issue: number;
      role: VisibleRole;
      /** 'plan' for a plan review before coding; absent for code reviews. */
      stage?: 'plan';
      pass: boolean;
      timestamp: number;
    }
  | { kind: 'compact'; factory: string; issue: number; reason: string; timestamp: number }
  | { kind: 'clear'; factory: string; issue: number; timestamp: number }
  | { kind: 'usage_alert'; level: AlertLevel; message: string; timestamp: number }
  | { kind: 'limit_reached'; factory: string; timestamp: number }
  | { kind: 'factory_opened'; factory: string; timestamp: number }
  | { kind: 'factory_closed'; factory: string; reason: string; timestamp: number }
  | {
      kind: 'summary';
      factory: string;
      agentId: string;
      issue: number | null;
      text: string;
      /** Worker round number, on a worker round's summary. */
      round?: number;
      /** On the summary of a design request (`requested`) or delivery (`done`); `askOwner`: it went to the owner's review inbox. */
      design?: { phase: 'requested' | 'done'; askOwner?: boolean };
      timestamp: number;
    }
  | { kind: 'needs_you'; factory: string; issue: number; reason?: string; timestamp: number }
  | { kind: 'proxy_down'; message: string; timestamp: number }
  | {
      kind: 'flight';
      factory: string;
      flight: number;
      status: 'shipped' | 'grounded' | 'skipped';
      /** How many tickets were on board. */
      items: number;
      timestamp: number;
    }
  | { kind: 'check_slot'; phase: 'queued' | 'started' | 'ended'; id: number; ticket?: number; timestamp: number }
  | { kind: 'proposal_rejected'; proposalId: string; title: string; timestamp: number }
  | { kind: 'laya_decision'; factory: string; issue: number; role: 'routing' | 'pass_fail' | 'triage'; fallback: boolean; timestamp: number }
  | { kind: 'audit'; factory: string; phase: 'started' | 'report_written' | 'handed_to_ceo'; report?: string; proposals?: number; timestamp: number };

/**
 * Rejections the recycling yard bin holds before the dumpster truck empties it.
 * The truck always empties exactly this many, so after a restart the bin holds
 * `rejected % RECYCLING_BIN_CAPACITY`; a truck still on its way at shutdown counts as done.
 */
export const RECYCLING_BIN_CAPACITY = 5;

/** Snapshot of the factory state at a point in time. */
export interface WorldSnapshot {
  /** Schema version for breaking changes. */
  schemaVersion: SchemaVersion;
  /** Epoch ms when this snapshot was generated. */
  generatedAt: number;
  /** Headquarters state: usage and recent alerts. */
  hq: {
    /** Current usage metrics. */
    usage: Usage;
    /** Whether Headroom proxy is healthy. */
    proxyHealthy: boolean;
    /** Count of tickets waiting in the warehouse for the next flight. */
    warehouse?: number;
    /** Shipped, unflown tickets the next flight will carry. */
    pendingCrates?: number;
    /** Epoch ms of the next scheduled flight, or null if none is scheduled. */
    nextDeparture?: number | null;
    /** Set while Genesis drains for a restart: tickets still finishing, no new work. */
    draining?: { tickets: number } | null;
    /** Changes merged to main since the running build started, waiting to go live. */
    pendingChanges?: { count: number; urgent: number; oldestAt: number; due: boolean; detectedAt: number } | null;
    /** Set when the server is replaying a recording (`genesis serve --replay`) rather than running live. */
    replay?: { speed: number };
    /** Rejected proposals sitting in the recycling yard bin (it is emptied at 5). */
    recyclingBin?: number;
  };
  /** All factories and their current state. */
  factories: Factory[];
  /** Pending proposals waiting for CEO approval. */
  proposals?: ProposalSummary[];
  /** Proposals the CEO filed automatically today (`ceo.auto_approve`); the owner can still reject the ticket. */
  autoFiled?: ProposalSummary[];
  /** Issue titles by issue number, so the view can say what an issue is about. */
  issueTitles?: Record<string, string>;
  /** Recent events (newest first). */
  events: WorldEvent[];
}
