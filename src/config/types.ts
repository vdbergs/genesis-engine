/**
 * Genesis Engine orchestrator config types.
 *
 * TypeScript types only (no loader): mirrors the "Config sketch" section of
 * docs/model-routing-plan.md. Other Phase 1 issues code against these types.
 *
 * Sections: limits, compression, models, roles, escalation, tiers, usage, context.
 */

/** Claude effort is capped at medium (plan principle 3); low is used where medium is overkill. */
export type Effort = 'low' | 'medium';

/** Model provider union: every model call routes through the Headroom proxy. */
export type ModelProvider = 'claude' | 'opencode' | 'ollama' | 'local-systemone';

/** Named model slots from the config sketch `models:` section. */
export type ModelName = 'opus' | 'sonnet' | 'haiku' | 'muse' | 'gemma' | 'qwen' | 'laya';

/** Role slots from the config sketch `roles:` section. */
export type RoleName =
  | 'visual_app'
  | 'ceo_plan'
  | 'ceo_chat'
  | 'dispatcher'
  | 'manager'
  | 'worker'
  | 'chores'
  | 'small_edits'
  | 'reviewer'
  | 'critic'
  | 'qa_report'
  | 'summariser'
  | 'chief_engineer';

/** Factory tiers from the plan. */
export type TierName = 'bronze' | 'silver' | 'gold';

/** Classifier choice: rules engine or model-backed (future). */
export type ClassifierName = 'rules';

/** Configuration for the rules-based classifier. */
export interface RulesClassifierConfig {
  /** Issue keywords that flag an issue as risky. */
  risk_keywords: string[];
  /** Issue labels that flag an issue as risky. */
  risk_labels: string[];
  /** Issue keywords that mark an issue as small. */
  small_keywords: string[];
}

export interface LimitsConfig {
  /** Hard cap: any role asking for more effort is clamped. */
  claude_max_effort: Effort;
}

export interface CapsConfig {
  /** Daily token budgets per factory for each provider class (e.g., claude, opencode). */
  daily_tokens_per_factory?: Record<string, number>;
  /** Global limit on concurrent Claude sessions running simultaneously. */
  max_concurrent_claude_sessions?: number;
}

export type CompressionRoute = 'all';

export type OnProxyDown = 'restart_then_pause';

export interface CompressionConfig {
  /** Headroom proxy URL, started with the factory. */
  proxy: string;
  /** Every provider in `models:`, cloud and local; no direct calls. */
  route: CompressionRoute;
  /** Turn on after the Phase 0 trial if it passes. */
  output_shaper: boolean;
  /** The same switch under its documented name; the loader sets both. */
  outputShaper?: { enabled: boolean };
  /** Restart once; if still down, pause and alert. */
  on_proxy_down: OnProxyDown;
  /** Retry bounds for a model call while the proxy is unhealthy; defaults apply when absent. */
  health_retry?: HealthRetryConfig;
  /** Restarts the proxy after repeated failed health checks. */
  watchdog?: WatchdogConfig;
}

export interface WatchdogConfig {
  interval_seconds: number;
  failure_threshold: number;
  max_failed_restarts: number;
  backoff_base_ms: number;
  backoff_cap_ms: number;
}

export interface HealthRetryConfig {
  /** Health reads before the call fails with "Headroom unavailable". */
  attempts: number;
  /** Longest single wait between reads, in milliseconds. */
  max_wait_ms: number;
}

export interface ModelDefinition {
  provider: ModelProvider;
  id: string;
  /** Context size for local models (e.g. Ollama `num_ctx`). */
  num_ctx?: number;
}

export type ModelsConfig = Record<ModelName, ModelDefinition>;

export interface RoleAssignment {
  model: ModelName;
  effort?: Effort;
}

export type RolesConfig = Record<RoleName, RoleAssignment> & {
  /** Approves the worker's plan before coding (plan_review); falls back to `reviewer`. */
  plan_reviewer?: RoleAssignment;
  /** The scout swarm the lead engineer runs in parallel (Haiku). */
  swarm?: RoleAssignment;
  /** Checks the change in the running app before it merges (optional: absent, no QA step). */
  qa?: RoleAssignment;
  /** Designs the SVG/HTML mock-ups workers ask for (optional: absent, design requests are ignored). */
  artist?: RoleAssignment;
  /** Gathers the facts of the last period and writes the audit report (optional: absent, no audit). */
  auditor?: RoleAssignment;
  /** Turns the audit report into findings and at most 3 suggestions for the CEO. */
  performance_reviewer?: RoleAssignment;
};

/** One rung of the escalation ladder: a model takes over with full rejection notes. */
export interface EscalationRung {
  model: ModelName;
  effort?: Effort;
  max_rounds: number;
}

/** Final ladder step: flag the issue for a human. */
export type EscalationTerminal = 'needs_you';

export type EscalationStep = EscalationRung | EscalationTerminal;

export type EscalationConfig = EscalationStep[];

export interface TierOverride {
  critic: RoleAssignment;
  reviewer?: RoleAssignment;
  /** Highest rung this tier may climb to (e.g. Bronze never uses Opus). */
  max_rung?: ModelName;
  /** Rung this tier starts at (e.g. Gold starts at Opus for risky issues). */
  start_rung?: ModelName;
}

export type TiersConfig = Record<TierName, TierOverride>;

export type OnUsageLimit = 'graceful_stop';

export type NonClaudeOnStop = 'continue';

export interface UsageConfig {
  /** Share of the weekly Claude allowance; restored at every weekly reset. */
  weekly_limit_default: number;
  /** Usage fractions that trigger CEO alerts. */
  weekly_alerts: number[];
  /** Limit values the owner may raise to. */
  raise_options: number[];
  /** One alert this fraction before a raised limit. */
  alert_before_limit: number;
  /** Finish turn, commit, note, stop. */
  on_limit: OnUsageLimit;
  /** Fraction of the 5-hour window at which Claude work pauses. */
  five_hour_pause: number;
  /** Muse Spark and local workers carry on with current issues. */
  non_claude_workers_on_stop: NonClaudeOnStop;
  /** Interval in milliseconds to poll for new usage readings. Defaults to 60s. */
  polling_interval_ms?: number;
}

export interface ContextConfig {
  /** Context fullness fraction at which local models compact via a handoff note. */
  compact_at: number;
  /** A new issue always starts a fresh session. */
  clear_on_issue_done: boolean;
}

export interface ToolsConfig {
  /** Milliseconds before a run_command call times out. */
  command_timeout_ms: number;
  /** Allow-listed commands that run_command can execute (e.g. test, lint, typecheck, build). */
  allowed_commands: string[];
  /** Maximum number of bytes to return from a single tool call result. */
  max_output_bytes: number;
  /**
   * The command a worker must pass before its work counts as done; it should run what CI
   * runs (typecheck, lint, tests, build). Defaults to `test`.
   */
  verify_command?: string;
  /** Timeout for the verify command, which takes minutes, not the 30 s of other commands. */
  verify_timeout_ms?: number;
  /** Full checks (verify, browser tests, flight verify) allowed at once on this PC (default 3). */
  max_parallel_checks?: number;
  /**
   * Browser tests run after the worker's verify when its change touches `ui_paths`;
   * a failure goes back to the worker like any other rejected round.
   */
  ui_verify_command?: string;
  /** Path prefixes that make a change a UI change (e.g. client/). */
  ui_paths?: string[];
  /** Characters of the previous round's failing output shown to the next worker (default 800). */
  prior_failure_excerpt_chars?: number;
}

export interface DispatcherConfig {
  /** Which classifier to use for sizing and risk flagging. */
  classifier: ClassifierName;
  /** Configuration for the rules-based classifier. */
  rules?: RulesClassifierConfig;
}

export interface WatchdogConfig {
  /** Number of turns to keep in the session summary (default: 10). */
  summary_window?: number;
  /** Turns without file changes before flagging stuck (default: 5). */
  no_change_threshold?: number;
  /** Error repeats before flagging stuck (default: 3). */
  error_repeat_threshold?: number;
  /** After which turn to start checking (default: 5, to let agents warm up). */
  check_after_turn?: number;
  /** Check every M turns after check_after_turn (default: 10). */
  check_interval?: number;
}

export interface ApprovalRuleConfig {
  /** Action kind the rule applies to (e.g. `command`, `file.edit`, `git`, `config`). */
  kind: string;
  /** Glob on the action's subject; see src/approvals/policy.ts. */
  match: string;
}

/** Approval policy: allow runs unprompted, ask pauses the task for the owner, deny never runs. */
export interface ApprovalsConfig {
  allow: ApprovalRuleConfig[];
  ask: ApprovalRuleConfig[];
  deny: ApprovalRuleConfig[];
}

/** CEO planner settings. */
/** Auditor and performance review settings. */
export interface AuditConfig {
  /** Run an audit this many minutes apart (default 120). */
  interval_minutes?: number;
  /** The most tokens (input + output) one audit run may use (default 60000). */
  token_cap?: number;
}

/** The Foreman: checks every ticket in progress, reports, and limits how long a worker round may run. */
export interface ForemanConfig {
  /** Report on every ticket in progress this many minutes apart (default 10). */
  interval_minutes?: number;
  /** A worker round ends after this many minutes of work, not counting test-slot waits (default 60). */
  round_limit_minutes?: number;
  /** A ticket in one step this long is slow (default 45). */
  slow_minutes?: number;
  /** A ticket in one step this long is stuck (default 90). */
  stuck_minutes?: number;
  /** An agent with no activity this long is stuck; a test run or a slot wait gets twice as long (default 15). */
  idle_minutes?: number;
  /** A round whose full check failed this many times is stuck (default 3). */
  failed_checks?: number;
}

export interface CeoConfig {
  /** The most issue proposals one planning pass may keep. */
  max_proposals: number;
  /** Plan when the open, unblocked, non-needs-you queue has fewer than this (default 3). */
  min_queue?: number;
  /** At most once per this many minutes; prevents spam (default 60). */
  plan_minutes?: number;
  /** Pending proposals cap; planning pauses when reached (default 8). */
  max_pending?: number;
  /**
   * False (default): every proposal waits for the owner. A list of categories (tests, docs,
   * greybox, small-fix, other): proposals in one of them that the dispatcher's risk rules
   * do not flag are filed to the backlog at once.
   */
  auto_approve?: false | string[];
  /** The most proposals filed automatically per local day (default 10). */
  auto_approve_max_per_day?: number;
}

/** When the Chief Engineer wakes and how much Claude usage it may spend per day. */
export interface ChiefEngineerConfig {
  /** Wake at least this often even when no event fired. */
  backstop_minutes: number;
  /** An agent silent this long counts as stalled (N). */
  silent_agent_minutes: number;
  /** Nothing merged for this long counts as a stall (M). */
  no_merge_minutes: number;
  /** Daily token budget for the Chief Engineer's own Claude calls. */
  daily_token_cap: number;
}

/** Lunch break: when the CEO restarts Genesis for the changes merged to itself. */
export interface LunchConfig {
  /** A routine pending change waits at most this long (minutes) before a break. */
  max_wait_minutes: number;
  /** No break within this long (minutes) of the last one. */
  min_gap_minutes: number;
  /** Tickets still running this long (minutes) into a drain are stopped, work committed. */
  max_drain_minutes: number;
  /** Quiet means at most this many tickets in planning or in progress (0 allowed). */
  max_running: number;
  /** `genesis check` warns when the oldest change waiting to go live has waited longer than this (hours). */
  warn_wait_hours: number;
}

/**
 * How Claude models authenticate: the owner's Claude Code login on the Max
 * subscription (Agent SDK, no API key) or a pay-per-token ANTHROPIC_API_KEY.
 */
export type ClaudeAuth = 'subscription' | 'api_key';

/** Per-factory settings, keyed by factory id (`owner/repo`). A factory not listed is Silver. */
export interface FactorySettings {
  tier: TierName;
}

/** Local models (Ollama) are called directly; they cost nothing per token, so they skip Headroom. */
export interface LocalConfig {
  /** Ollama address, e.g. `http://127.0.0.1:11434`. */
  ollama: string;
  /** Laya, the local decision model (tools/laya); absent when not set up. */
  laya?: LayaConfig;
}

/** Laya service settings and how its answers map onto the dispatcher's decision. */
export interface LayaConfig {
  /** Base address of the service, e.g. `http://127.0.0.1:8790`. */
  url: string;
  /** Default Ollama model tag (e.g. `gemma`) for any decision type without its own entry in `models`. */
  model: string;
  /** Ollama model tag per decision type; a missing entry uses `model`. */
  models?: Partial<Record<'triage' | 'routing' | 'pass_fail', string>>;
  /** Longest wait for one answer before Laya counts as unavailable. */
  timeout_ms: number;
  /** When true, Laya decides while it is up. When false, the rules decide and Laya is only logged. */
  authoritative: boolean;
  /** When true, each triage also asks the cloud model via Headroom and saves both answers; informational only. */
  shadow?: boolean;
  /** `shadow` (default): the cloud model's triage counts. `live`: Laya's counts, and the cloud is the fallback. */
  triage_mode?: 'shadow' | 'live';
  /** Same switch for routing; going live needs that kind's agreement gate. Default `shadow`. */
  routing_mode?: 'shadow' | 'live';
  /** Same switch for pass/fail, independent of routing. Default `shadow`. */
  passfail_mode?: 'shadow' | 'live';
  /** Triage agreement (0 to 1) the shadow report must show before `live` is allowed; default 0.9. */
  live_min_agreement?: number;
  /** Triage samples the shadow report must hold before `live` is allowed; default 50. */
  live_min_samples?: number;
  /** Share (0 to 1) of live Laya triage decisions also asked of the cloud model and saved as shadow rows; default 0.05. */
  live_sample_rate?: number;
  /** How many of the latest sampled live decisions the drift watch looks at; default 50. */
  live_drift_window?: number;
  /** Agreement (0 to 1) below which live triage drops back to shadow; default 0.85. */
  live_drift_min_agreement?: number;
  /** Routing and pass/fail decisions, each behind its own switch; both off by default. */
  roles?: { routing: boolean; pass_fail: boolean };
  /** When Ollama is unreachable or a Laya call fails, the cloud model (via Headroom) decides; on by default. */
  fallback?: { enabled: boolean };
  /** At start, one small prompt per Ollama model loads it in the background; fallbacks before it finishes are reported as cold-start. On by default. */
  warmup?: { enabled: boolean };
  /** Longest wait for the Ollama health probe, in ms; default 2000. The result is cached for 30 seconds. */
  probe_timeout_ms?: number;
  /** Longest wait for one decision per type, in ms; a slower Laya call is cancelled and the cloud model decides. Defaults: triage 10000, routing 10000, pass_fail 20000. */
  decision_timeout_ms?: Partial<Record<'triage' | 'routing' | 'pass_fail', number>>;
  /** How long Ollama keeps a model loaded after a call: a duration like "30m" ("-1" is forever) or seconds; default 30m. */
  ollama_keep_alive?: string | number;
  thresholds: LayaThresholds;
}

export const DEFAULT_OLLAMA_KEEP_ALIVE = '30m';

/** The keep_alive value every direct Ollama call from Laya carries. */
export function resolveKeepAlive(laya: LayaConfig | undefined): string | number {
  return laya?.ollama_keep_alive ?? DEFAULT_OLLAMA_KEEP_ALIVE;
}

export interface LayaThresholds {
  /** Difficulty score strictly below this maps to `small`. */
  small_below: number;
  /** Difficulty score at or above this maps to `large`. */
  large_at_or_above: number;
  /** Risk probability at or above this marks the ticket risky. */
  risk_at_or_above: number;
}

/** Root orchestrator config: one file holds every model/role/tier/limit assignment. */
export interface GenesisConfig {
  /** Claude auth mode; the loader fills in `subscription` when omitted. */
  claude_auth?: ClaudeAuth;
  limits: LimitsConfig;
  caps?: CapsConfig;
  compression: CompressionConfig;
  local: LocalConfig;
  models: ModelsConfig;
  roles: RolesConfig;
  escalation: EscalationConfig;
  tiers: TiersConfig;
  /** Tier per factory, set from the manager's console. */
  factories?: Record<string, FactorySettings>;
  usage: UsageConfig;
  context: ContextConfig;
  tools: ToolsConfig;
  dispatcher: DispatcherConfig;
  watchdog?: WatchdogConfig;
  /** Approval rules; the built-in defaults apply when absent. */
  approvals?: ApprovalsConfig;
  /** Chief Engineer wake-up and usage settings; built-in defaults apply when absent. */
  chief_engineer?: ChiefEngineerConfig;
  /** Lunch break timing; built-in defaults apply absent. */
  lunch?: Partial<LunchConfig>;
  /** CEO planner settings; built-in defaults apply when absent. */
  ceo?: CeoConfig;
  /** Auditor and performance review; built-in defaults apply when absent. */
  audit?: AuditConfig;
  /** The Foreman's checks and the worker round time limit; built-in defaults apply when absent. */
  foreman?: ForemanConfig;
  /** Plan review before coding (see src/roles/plan.ts). Off when absent. */
  plan_review?: PlanReviewConfig;
  /** The read-only planner session (see runAgentPlanner); built-in defaults apply when absent. */
  planner?: PlannerConfig;
  /** Owner-approved experiments; absent or disabled means normal behaviour. */
  experiments?: ExperimentsConfig;
  /**
   * Where tickets and pull requests live: `local` (the SQLite board, GitHub only as the
   * flight's backup; docs/local-first-workflow.md) or `github`. Defaults to github.
   */
  tracker?: 'local' | 'github';
  /** Flights: how often the warehouse flies to GitHub (local tracker only). */
  flight?: FlightConfig;
  /** Review request settings; built-in defaults apply when absent. */
  review?: ReviewConfig;
  /** Internal scheduler settings; defaults to cubefarm trigger when absent. */
  scheduler?: SchedulerConfig;
  /** Local board settings; built-in defaults apply when absent. */
  board?: BoardConfig;
}

/** Review request settings. */
export interface ReviewConfig {
  /** Minutes an open review request may wait before `genesis check` warns (default 240). */
  limit_minutes?: number;
}

/** Local board settings. */
export interface BoardConfig {
  /** Minutes without a heartbeat before a claimed ticket is released (default 15). */
  claim_timeout_minutes: number;
  /** Minutes a ticket stays in GitHub sync before it moves to the archive (default 120). */
  archive_after_minutes: number;
}

/** Plan review: the worker's model writes a plan; `roles.plan_reviewer` approves it before coding. */
export interface PlanReviewConfig {
  enabled: boolean;
  /** Plans written and reviewed before the worker goes ahead anyway with the notes. */
  max_rounds: number;
}

/** The read-only planner session that writes the plan. */
export interface PlannerConfig {
  /** Turns the session gets to explore and write the plan (default 30). */
  max_turns?: number;
}

/** Internal scheduler for starting genesis runs on a schedule. */
export interface SchedulerConfig {
  /** Which service triggers runs: 'cubefarm' (external) or 'internal' (this scheduler). */
  trigger: 'cubefarm' | 'internal';
  /** Interval in minutes to start a new run (only used when trigger is 'internal'). */
  interval_minutes?: number;
  /** Hold back a ticket whose planned files overlap a claimed ticket. Default true. */
  serialise_overlaps?: boolean;
}

/** The plane: every `minutes`, verify local main and push it to `remote`/`branch`. */
export interface FlightConfig {
  minutes: number;
  remote: string;
  branch: string;
  /** npm script run on the flight's commit before it is pushed. */
  verify_command: string;
  /** Board snapshots kept (one is taken before every flight); default 48. */
  snapshot_keep?: number;
}

/**
 * Headroom mode test (owner, 2026-10-08): worker sessions of tickets in `arm` (odd or even
 * ticket numbers) go through a second Headroom in token mode at `proxy`; the rest stay on
 * `compression.proxy` (cache mode). Every session's usage is logged to compare the two.
 */
export interface HeadroomModeExperiment {
  enabled: boolean;
  /** The token-mode Headroom, e.g. http://127.0.0.1:8789. */
  proxy: string;
  arm: 'odd' | 'even';
}

export interface ExperimentsConfig {
  headroom_token_mode?: HeadroomModeExperiment;
}
