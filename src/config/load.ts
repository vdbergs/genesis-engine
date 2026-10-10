/**
 * Config file loader and validator.
 *
 * Reads `genesis.config.yaml` (see docs/model-routing-plan.md "Config sketch"),
 * validates it with a schema, and returns a typed {@link GenesisConfig}.
 * Every validation error names the bad field and its path.
 *
 * Effort clamp (plan principle 3): any effort above
 * `limits.claude_max_effort` is clamped to the cap with a logged warning,
 * never rejected silently and never passed through. Providers reuse
 * {@link clampEffort} before sending effort to a model.
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { Effort, GenesisConfig } from './types.js';
import { PROPOSAL_CATEGORIES } from '../ceo/categories.js';

/** Env var that overrides the config file path. */
export const CONFIG_ENV_VAR = 'GENESIS_CONFIG';

/** Default config file name at the repo root. */
export const DEFAULT_CONFIG_FILENAME = 'genesis.config.yaml';

/** Effort levels from weakest to strongest reasoning. */
export const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export type RawEffort = (typeof EFFORT_ORDER)[number];

/** One validation problem, tied to a dotted field path (empty for file-level problems). */
export interface ConfigIssue {
  path: string;
  message: string;
}

/** Error thrown when the config file is missing, unparsable, or invalid. */
export class ConfigError extends Error {
  /** Field-level problems, for callers (the manager's console) that show them next to the field. */
  readonly issues: ConfigIssue[];

  constructor(message: string, issues: ConfigIssue[] = []) {
    super(message);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

/** Split "roles.worker.model: unknown model ..." style messages into a field issue. */
function fieldError(path: string, message: string): ConfigError {
  return new ConfigError(`${path}: ${message}`, [{ path, message }]);
}

/**
 * Clamp an effort to the cap. Anything above the cap is reduced to the cap
 * with a logged warning; anything at or below passes through untouched.
 *
 * @param effort raw effort from config (may be above the cap)
 * @param cap hard cap from `limits.claude_max_effort`
 * @param path dotted field path used in the warning and in errors
 */
export function clampEffort(
  effort: string | undefined,
  cap: Effort,
  path = 'effort',
): string | undefined {
  if (effort === undefined) return undefined;
  const order: readonly string[] = EFFORT_ORDER;
  const rank = order.indexOf(effort);
  if (rank === -1) {
    throw fieldError(path, `unknown effort "${effort}"`);
  }
  const capRank = order.indexOf(cap);
  if (rank > capRank) {
    console.warn(
      `Clamping ${path} effort "${effort}" to "${cap}" (limits.claude_max_effort=${cap})`,
    );
    return cap;
  }
  return effort;
}

/** Resolve which config file to read: explicit arg, env var, then the default. */
export function resolveConfigPath(explicitPath?: string): string {
  const fromEnv = process.env[CONFIG_ENV_VAR];
  if (explicitPath) return resolve(explicitPath);
  if (fromEnv) return resolve(fromEnv);
  return join(process.cwd(), DEFAULT_CONFIG_FILENAME);
}

const effortInputSchema = z.enum(EFFORT_ORDER, {
  error: 'effort must be one of: minimal, low, medium, high, xhigh, max',
});

const capSchema = z.enum(['low', 'medium'], {
  error: 'limits.claude_max_effort must be "low" or "medium"',
});

const fractionSchema = (field: string) =>
  z
    .number({ error: `${field} must be a number` })
    .min(0, `${field} must be >= 0`)
    .max(1, `${field} must be <= 1`);

const modelDefinitionSchema = z.object({
  provider: z.enum(['claude', 'opencode', 'ollama', 'local-systemone'], {
    error: 'provider must be one of: claude, opencode, ollama, local-systemone',
  }),
  id: z.string({ error: 'id must be a string' }).min(1, 'id must not be empty'),
  num_ctx: z
    .number({ error: 'num_ctx must be a number' })
    .int('num_ctx must be an integer')
    .positive('num_ctx must be > 0')
    .optional(),
});

const modelsSchema = z
  .object({
    opus: modelDefinitionSchema,
    sonnet: modelDefinitionSchema,
    haiku: modelDefinitionSchema,
    muse: modelDefinitionSchema,
    gemma: modelDefinitionSchema,
    qwen: modelDefinitionSchema,
    laya: modelDefinitionSchema,
  })
  .catchall(modelDefinitionSchema);

const roleAssignmentSchema = z.object({
  model: z.string({ error: 'model must be a string' }).min(1, 'model must not be empty'),
  effort: effortInputSchema.optional(),
});

const rolesSchema = z
  .object({
    visual_app: roleAssignmentSchema,
    ceo_plan: roleAssignmentSchema,
    ceo_chat: roleAssignmentSchema,
    dispatcher: roleAssignmentSchema,
    manager: roleAssignmentSchema,
    worker: roleAssignmentSchema,
    chores: roleAssignmentSchema,
    small_edits: roleAssignmentSchema,
    reviewer: roleAssignmentSchema,
    critic: roleAssignmentSchema,
    qa_report: roleAssignmentSchema,
    summariser: roleAssignmentSchema,
    chief_engineer: roleAssignmentSchema,
  })
  .catchall(roleAssignmentSchema);

const escalationRungSchema = z.object({
  model: z.string({ error: 'model must be a string' }).min(1, 'model must not be empty'),
  effort: effortInputSchema.optional(),
  max_rounds: z
    .number({ error: 'max_rounds must be a number' })
    .int('max_rounds must be an integer')
    .positive('max_rounds must be > 0'),
});

const escalationSchema = z.array(z.union([escalationRungSchema, z.literal('needs_you')]), {
  error: 'escalation must be an array',
});

const tierOverrideSchema = z.object({
  critic: roleAssignmentSchema,
  reviewer: roleAssignmentSchema.optional(),
  max_rung: z.string().min(1, 'max_rung must not be empty').optional(),
  start_rung: z.string().min(1, 'start_rung must not be empty').optional(),
});

const rulesClassifierSchema = z.object({
  risk_keywords: z.array(z.string().min(1), { error: 'dispatcher.rules.risk_keywords must be an array of strings' }),
  risk_labels: z.array(z.string().min(1), { error: 'dispatcher.rules.risk_labels must be an array of strings' }),
  small_keywords: z.array(z.string().min(1), { error: 'dispatcher.rules.small_keywords must be an array of strings' }),
});

const approvalRuleSchema = z.object({
  kind: z.string({ error: 'approvals rule kind must be a string' }).min(1, 'approvals rule kind must not be empty'),
  match: z.string({ error: 'approvals rule match must be a string' }).min(1, 'approvals rule match must not be empty'),
});

const positiveInt = (name: string) =>
  z.number({ error: `${name} must be a number` }).int(`${name} must be an integer`).positive(`${name} must be > 0`);

const nonNegativeInt = (name: string) =>
  z.number({ error: `${name} must be a number` }).int(`${name} must be an integer`).nonnegative(`${name} must be >= 0`);

const chiefEngineerSchema = z.object({
  backstop_minutes: positiveInt('chief_engineer.backstop_minutes'),
  silent_agent_minutes: positiveInt('chief_engineer.silent_agent_minutes'),
  no_merge_minutes: positiveInt('chief_engineer.no_merge_minutes'),
  daily_token_cap: positiveInt('chief_engineer.daily_token_cap'),
}).strict();

const lunchSchema = z.object({
  max_wait_minutes: positiveInt('lunch.max_wait_minutes').optional(),
  min_gap_minutes: positiveInt('lunch.min_gap_minutes').optional(),
  max_drain_minutes: positiveInt('lunch.max_drain_minutes').optional(),
  max_running: nonNegativeInt('lunch.max_running').optional(),
  warn_wait_hours: z
    .number({ error: 'lunch.warn_wait_hours must be a number' })
    .positive('lunch.warn_wait_hours must be > 0')
    .optional(),
}).strict();

const layaSchema = z.object({
  url: z
    .string({ error: 'local.laya.url must be a string' })
    .regex(/^https?:\/\/\S+$/i, 'local.laya.url must be an http(s) URL'),
  model: z.string({ error: 'local.laya.model must be a string' }).min(1, 'local.laya.model must be a non-empty string'),
  models: z
    .object({
      triage: z.string({ error: 'local.laya.models.triage must be a string' }).min(1, 'local.laya.models.triage must be a non-empty string').optional(),
      routing: z.string({ error: 'local.laya.models.routing must be a string' }).min(1, 'local.laya.models.routing must be a non-empty string').optional(),
      pass_fail: z.string({ error: 'local.laya.models.pass_fail must be a string' }).min(1, 'local.laya.models.pass_fail must be a non-empty string').optional(),
    })
    .strict()
    .optional(),
  timeout_ms: positiveInt('local.laya.timeout_ms'),
  authoritative: z.boolean({ error: 'local.laya.authoritative must be true or false' }),
  shadow: z.boolean({ error: 'local.laya.shadow must be true or false' }).default(false),
  triage_mode: z.enum(['shadow', 'live'], { error: 'local.laya.triage_mode must be "shadow" or "live"' }).default('shadow'),
  routing_mode: z.enum(['shadow', 'live'], { error: 'local.laya.routing_mode must be "shadow" or "live"' }).default('shadow'),
  passfail_mode: z.enum(['shadow', 'live'], { error: 'local.laya.passfail_mode must be "shadow" or "live"' }).default('shadow'),
  live_min_agreement: fractionSchema('local.laya.live_min_agreement').default(0.9),
  live_min_samples: positiveInt('local.laya.live_min_samples').default(50),
  live_sample_rate: fractionSchema('local.laya.live_sample_rate').default(0.05),
  live_drift_window: positiveInt('local.laya.live_drift_window').default(50),
  live_drift_min_agreement: fractionSchema('local.laya.live_drift_min_agreement').default(0.85),
  fallback: z
    .object({ enabled: z.boolean({ error: 'local.laya.fallback.enabled must be true or false' }) })
    .strict()
    .default({ enabled: true }),
  warmup: z
    .object({ enabled: z.boolean({ error: 'local.laya.warmup.enabled must be true or false' }) })
    .strict()
    .default({ enabled: true }),
  probe_timeout_ms: positiveInt('local.laya.probe_timeout_ms').default(2000),
  decision_timeout_ms: z
    .object({
      triage: positiveInt('local.laya.decision_timeout_ms.triage').optional(),
      routing: positiveInt('local.laya.decision_timeout_ms.routing').optional(),
      pass_fail: positiveInt('local.laya.decision_timeout_ms.pass_fail').optional(),
    })
    .strict()
    .optional(),
  ollama_keep_alive: z
    .union([z.string(), z.number()], { error: 'local.laya.ollama_keep_alive must be a duration like "30m" or a number of seconds' })
    .refine((v) => (typeof v === 'number' ? Number.isFinite(v) : /^-?\d+(\.\d+)?(ms|s|m|h)?$/.test(v)), {
      error: 'local.laya.ollama_keep_alive must be a duration like "30m" or a number of seconds',
    })
    .optional(),
  roles: z
    .object({
      routing: z.boolean({ error: 'local.laya.roles.routing must be true or false' }),
      pass_fail: z.boolean({ error: 'local.laya.roles.pass_fail must be true or false' }),
    })
    .default({ routing: false, pass_fail: false }),
  thresholds: z.object({
    small_below: fractionSchema('local.laya.thresholds.small_below'),
    large_at_or_above: fractionSchema('local.laya.thresholds.large_at_or_above'),
    risk_at_or_above: fractionSchema('local.laya.thresholds.risk_at_or_above'),
  }).refine((t) => t.small_below <= t.large_at_or_above, {
    message: 'local.laya.thresholds.small_below must not exceed large_at_or_above',
  }),
});

const ceoSchema = z.object({
  max_proposals: positiveInt('ceo.max_proposals'),
  min_queue: nonNegativeInt('ceo.min_queue').optional(),
  plan_minutes: positiveInt('ceo.plan_minutes').optional(),
  max_pending: positiveInt('ceo.max_pending').optional(),
  auto_approve: z
    .union([z.literal(false), z.array(z.enum(PROPOSAL_CATEGORIES))], {
      error: `ceo.auto_approve must be false or a list of categories (${PROPOSAL_CATEGORIES.join(', ')})`,
    })
    .optional(),
  auto_approve_max_per_day: positiveInt('ceo.auto_approve_max_per_day').optional(),
}).strict();

const auditSchema = z.object({
  interval_minutes: positiveInt('audit.interval_minutes').optional(),
  token_cap: positiveInt('audit.token_cap').optional(),
}).strict();

const foremanSchema = z.object({
  interval_minutes: positiveInt('foreman.interval_minutes').optional(),
  round_limit_minutes: positiveInt('foreman.round_limit_minutes').optional(),
  slow_minutes: positiveInt('foreman.slow_minutes').optional(),
  stuck_minutes: positiveInt('foreman.stuck_minutes').optional(),
  idle_minutes: positiveInt('foreman.idle_minutes').optional(),
  failed_checks: positiveInt('foreman.failed_checks').optional(),
}).strict();

const approvalsSchema = z.object({
  allow: z.array(approvalRuleSchema, { error: 'approvals.allow must be an array' }),
  ask: z.array(approvalRuleSchema, { error: 'approvals.ask must be an array' }),
  deny: z.array(approvalRuleSchema, { error: 'approvals.deny must be an array' }),
});

const factoriesSchema = z.record(
  z.string().min(1),
  z.object({
    tier: z.enum(['bronze', 'silver', 'gold'], { error: 'tier must be one of: bronze, silver, gold' }),
  }),
);

const configSchema = z.object({
  claude_auth: z
    .enum(['subscription', 'api_key'], { error: 'claude_auth must be "subscription" or "api_key"' })
    .default('subscription'),
  limits: z.object({
    claude_max_effort: capSchema,
  }),
  caps: z
    .object({
      daily_tokens_per_factory: z.record(z.string().min(1), z.number().positive()).optional(),
      max_concurrent_claude_sessions: z
        .number({ error: 'caps.max_concurrent_claude_sessions must be a number' })
        .int('caps.max_concurrent_claude_sessions must be an integer')
        .positive('caps.max_concurrent_claude_sessions must be > 0')
        .optional(),
    })
    .optional(),
  compression: z.object({
    proxy: z
      .string({ error: 'compression.proxy must be a string' })
      .min(1, 'compression.proxy must not be empty'),
    route: z.literal('all', { error: 'compression.route must be "all"' }),
    output_shaper: z.boolean({ error: 'compression.output_shaper must be a boolean' }).optional(),
    outputShaper: z
      .object({
        enabled: z.boolean({ error: 'compression.outputShaper.enabled must be a boolean' }),
      })
      .optional(),
    on_proxy_down: z.literal('restart_then_pause', {
      error: 'compression.on_proxy_down must be "restart_then_pause"',
    }),
    health_retry: z
      .object({
        attempts: z.number().int().positive('compression.health_retry.attempts must be a positive integer'),
        max_wait_ms: z.number().positive('compression.health_retry.max_wait_ms must be positive'),
      })
      .optional(),
    watchdog: z
      .object({
        interval_seconds: z.number().positive('compression.watchdog.interval_seconds must be positive').default(30),
        failure_threshold: z
          .number()
          .int()
          .positive('compression.watchdog.failure_threshold must be a positive integer')
          .default(3),
        max_failed_restarts: z
          .number()
          .int()
          .positive('compression.watchdog.max_failed_restarts must be a positive integer')
          .default(5),
        backoff_base_ms: z.number().positive('compression.watchdog.backoff_base_ms must be positive').default(10_000),
        backoff_cap_ms: z.number().positive('compression.watchdog.backoff_cap_ms must be positive').default(300_000),
      })
      .optional(),
  }),
  local: z.object({
    ollama: z
      .string({ error: 'local.ollama must be a string' })
      .regex(/^https?:\/\/\S+$/i, 'local.ollama must be an http(s) URL'),
    laya: layaSchema.optional(),
  }),
  models: modelsSchema,
  roles: rolesSchema,
  escalation: escalationSchema,
  tiers: z.object({
    bronze: tierOverrideSchema,
    silver: tierOverrideSchema,
    gold: tierOverrideSchema,
  }),
  factories: factoriesSchema.optional(),
  usage: z.object({
    weekly_limit_default: fractionSchema('usage.weekly_limit_default'),
    weekly_alerts: z.array(fractionSchema('usage.weekly_alerts[]'), {
      error: 'usage.weekly_alerts must be an array',
    }),
    raise_options: z.array(fractionSchema('usage.raise_options[]'), {
      error: 'usage.raise_options must be an array',
    }),
    alert_before_limit: fractionSchema('usage.alert_before_limit'),
    on_limit: z.literal('graceful_stop', { error: 'usage.on_limit must be "graceful_stop"' }),
    five_hour_pause: fractionSchema('usage.five_hour_pause'),
    non_claude_workers_on_stop: z.literal('continue', {
      error: 'usage.non_claude_workers_on_stop must be "continue"',
    }),
  }),
  context: z.object({
    compact_at: fractionSchema('context.compact_at'),
    clear_on_issue_done: z.boolean({ error: 'context.clear_on_issue_done must be a boolean' }),
  }),
  tools: z.object({
    command_timeout_ms: z
      .number({ error: 'tools.command_timeout_ms must be a number' })
      .int('tools.command_timeout_ms must be an integer')
      .positive('tools.command_timeout_ms must be > 0'),
    allowed_commands: z.array(
      z.string({ error: 'tools.allowed_commands must be strings' }).min(1, 'allowed_commands must not be empty'),
      { error: 'tools.allowed_commands must be an array' },
    ),
    max_output_bytes: z
      .number({ error: 'tools.max_output_bytes must be a number' })
      .int('tools.max_output_bytes must be an integer')
      .positive('tools.max_output_bytes must be > 0'),
    verify_command: z.string({ error: 'tools.verify_command must be a string' }).min(1).optional(),
    ui_verify_command: z.string({ error: 'tools.ui_verify_command must be a string' }).min(1).optional(),
    ui_paths: z.array(z.string().min(1), { error: 'tools.ui_paths must be an array of strings' }).optional(),
    max_parallel_checks: z
      .number({ error: 'tools.max_parallel_checks must be a number' })
      .int('tools.max_parallel_checks must be an integer')
      .positive('tools.max_parallel_checks must be > 0')
      .optional(),
    verify_timeout_ms: z
      .number({ error: 'tools.verify_timeout_ms must be a number' })
      .int('tools.verify_timeout_ms must be an integer')
      .positive('tools.verify_timeout_ms must be > 0')
      .optional(),
    prior_failure_excerpt_chars: z
      .number({ error: 'tools.prior_failure_excerpt_chars must be a number' })
      .int('tools.prior_failure_excerpt_chars must be an integer')
      .positive('tools.prior_failure_excerpt_chars must be > 0')
      .optional(),
  }),
  dispatcher: z.object({
    classifier: z.literal('rules', { error: 'dispatcher.classifier must be "rules"' }),
    rules: rulesClassifierSchema.optional(),
  }),
  approvals: approvalsSchema.optional(),
  chief_engineer: chiefEngineerSchema.optional(),
  lunch: lunchSchema.optional(),
  ceo: ceoSchema.optional(),
  audit: auditSchema.optional(),
  foreman: foremanSchema.optional(),
  tracker: z.enum(['local', 'github'], { error: 'tracker must be "local" or "github"' }).optional(),
  flight: z
    .object({
      minutes: positiveInt('flight.minutes'),
      remote: z.string({ error: 'flight.remote must be a string' }).min(1),
      branch: z.string({ error: 'flight.branch must be a string' }).min(1),
      verify_command: z.string({ error: 'flight.verify_command must be a string' }).min(1),
      snapshot_keep: positiveInt('flight.snapshot_keep').optional(),
    })
    .optional(),
  review: z
    .object({
      limit_minutes: positiveInt('review.limit_minutes').optional(),
    })
    .optional(),
  plan_review: z
    .object({
      enabled: z.boolean({ error: 'plan_review.enabled must be a boolean' }),
      max_rounds: positiveInt('plan_review.max_rounds'),
    })
    .optional(),
  experiments: z
    .object({
      headroom_token_mode: z
        .object({
          enabled: z.boolean(),
          proxy: z
            .string({ error: 'experiments.headroom_token_mode.proxy must be a string' })
            .regex(/^https?:\/\/\S+$/i, 'experiments.headroom_token_mode.proxy must be an http(s) URL'),
          arm: z.enum(['odd', 'even'], { error: 'experiments.headroom_token_mode.arm must be odd or even' }),
        })
        .optional(),
    })
    .optional(),
  planner: z
    .object({
      max_turns: positiveInt('planner.max_turns').optional(),
    })
    .optional(),
  scheduler: z
    .object({
      trigger: z.enum(['cubefarm', 'internal'], {
        error: "scheduler.trigger must be 'cubefarm' or 'internal'",
      }),
      interval_minutes: positiveInt('scheduler.interval_minutes').optional(),
      serialise_overlaps: z.boolean({ error: 'scheduler.serialise_overlaps must be true or false' }).default(true),
    })
    .optional(),
  board: z
    .object({
      claim_timeout_minutes: positiveInt('board.claim_timeout_minutes').default(15),
      archive_after_minutes: positiveInt('board.archive_after_minutes').default(120),
    })
    .optional(),
});

type RawConfig = z.infer<typeof configSchema>;

function formatZodIssues(path: string, error: z.ZodError): string {
  const parts = error.issues.map((issue) => {
    const at = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `${at}: ${issue.message}`;
  });
  return `Invalid config in ${path}: ${parts.join('; ')}`;
}

/** Hostnames treated as loopback for `compression.proxy`. */
function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  const v4 = host.split('.');
  if (
    v4.length === 4 &&
    v4[0] === '127' &&
    v4.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  ) {
    return true;
  }
  return false;
}

function checkModelRef(value: string, known: Set<string>, path: string): void {
  if (!known.has(value)) {
    const options = [...known].sort().join(', ');
    throw fieldError(path, `unknown model "${value}" (expected one of: ${options})`);
  }
}

function checkAscending(values: number[], path: string): void {
  for (let i = 1; i < values.length; i += 1) {
    if (values[i]! <= values[i - 1]!) {
      throw fieldError(path, `must be in ascending order (got [${values.join(', ')}])`);
    }
  }
}

/**
 * Load and validate the orchestrator config.
 *
 * @param explicitPath optional path; otherwise `GENESIS_CONFIG`, otherwise
 *   `<cwd>/genesis.config.yaml`.
 * @throws ConfigError when the file is missing, is not valid YAML, or fails
 *   validation. Every error names the bad field and its path.
 */
export function loadConfig(explicitPath?: string): GenesisConfig {
  const resolvedPath = resolveConfigPath(explicitPath);

  let raw: string;
  try {
    raw = readFileSync(resolvedPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ConfigError(`Config file not found: ${resolvedPath}`);
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`Invalid YAML in ${resolvedPath}: ${detail}`);
  }

  return validateConfig(parsed, resolvedPath);
}

/**
 * Validate an already-parsed config document and return the typed config.
 * Shared by {@link loadConfig} and the server's config editor, so both apply
 * exactly the same rules. `label` names the source in error messages.
 *
 * @throws ConfigError with field-level `issues` when the document is invalid.
 */
export function validateConfig(parsed: unknown, label: string): GenesisConfig {
  const result = configSchema.safeParse(parsed);
  if (!result.success) {
    throw new ConfigError(
      formatZodIssues(label, result.error),
      result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
  }
  const config: RawConfig = result.data;

  // `compression.outputShaper.enabled` is the setting; `output_shaper` is the older spelling and
  // `outputShaper` wins when both are given. Both end up set, and the shaper is off by default.
  const shaperEnabled = config.compression.outputShaper?.enabled ?? config.compression.output_shaper ?? false;
  config.compression.output_shaper = shaperEnabled;
  config.compression.outputShaper = { enabled: shaperEnabled };

  // compression.proxy must be a loopback URL (the local Headroom proxy).
  let proxyUrl: URL;
  try {
    proxyUrl = new URL(config.compression.proxy);
  } catch {
    throw fieldError('compression.proxy', `not a valid URL ("${config.compression.proxy}")`);
  }
  if (!isLoopbackHostname(proxyUrl.hostname)) {
    throw fieldError(
      'compression.proxy',
      `must be a loopback URL (got host "${proxyUrl.hostname}" in "${config.compression.proxy}")`,
    );
  }

  // Every model reference must point at a key in `models`.
  const knownModels = new Set<string>(Object.keys(config.models));
  for (const [role, assignment] of Object.entries(config.roles)) {
    checkModelRef(assignment.model, knownModels, `roles.${role}.model`);
  }
  config.escalation.forEach((step, index) => {
    if (typeof step !== 'string') {
      checkModelRef(step.model, knownModels, `escalation.${index}.model`);
    }
  });
  for (const [tier, override] of Object.entries(config.tiers)) {
    checkModelRef(override.critic.model, knownModels, `tiers.${tier}.critic.model`);
    if (override.reviewer) {
      checkModelRef(override.reviewer.model, knownModels, `tiers.${tier}.reviewer.model`);
    }
    if (override.max_rung !== undefined) {
      checkModelRef(override.max_rung, knownModels, `tiers.${tier}.max_rung`);
    }
    if (override.start_rung !== undefined) {
      checkModelRef(override.start_rung, knownModels, `tiers.${tier}.start_rung`);
    }
  }

  // Dispatcher config: rules classifier must have rules defined.
  if (config.dispatcher.classifier === 'rules' && !config.dispatcher.rules) {
    throw new ConfigError('dispatcher.classifier=rules requires dispatcher.rules to be defined', [
      { path: 'dispatcher.rules', message: 'required when dispatcher.classifier is "rules"' },
    ]);
  }

  // Usage thresholds are fractions (checked by the schema) in ascending order.
  checkAscending(config.usage.weekly_alerts, 'usage.weekly_alerts');
  checkAscending(config.usage.raise_options, 'usage.raise_options');

  // Effort clamp: nothing above the cap passes through; each clamp warns.
  const cap: Effort = config.limits.claude_max_effort;
  for (const [role, assignment] of Object.entries(config.roles)) {
    assignment.effort = clampEffort(
      assignment.effort,
      cap,
      `roles.${role}.effort`,
    ) as RawConfig['roles'][string]['effort'];
  }
  config.escalation.forEach((step, index) => {
    if (typeof step !== 'string') {
      step.effort = clampEffort(
        step.effort,
        cap,
        `escalation.${index}.effort`,
      ) as string as RawEffort;
    }
  });
  for (const [tier, override] of Object.entries(config.tiers)) {
    override.critic.effort = clampEffort(
      override.critic.effort,
      cap,
      `tiers.${tier}.critic.effort`,
    ) as RawEffort | undefined;
    if (override.reviewer) {
      override.reviewer.effort = clampEffort(
        override.reviewer.effort,
        cap,
        `tiers.${tier}.reviewer.effort`,
      ) as RawEffort | undefined;
    }
  }

  return config as unknown as GenesisConfig;
}
