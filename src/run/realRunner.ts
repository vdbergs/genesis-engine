/**
 * The real issue runner for `genesis run`: {@link runIssue} wired to config.
 *
 * - One provider routes each request to its model key's backend (Claude on the
 *   Agent SDK or API key, OpenCode, Ollama) through {@link createProvider}.
 * - Worker rounds on a Claude model run as an Agent SDK session in the worktree
 *   when `claude_auth` is `subscription` (the default), because that provider is
 *   single-shot with no tools; other models use the tool-loop worker.
 * - Worktrees live under `<repoRoot>/.genesis/worktrees`.
 */

import { foremanConfig } from '../foreman/index.js';
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { GenesisConfig, LayaConfig, RoleName, TierName } from '../config/types.js';
import { resolveConfigPath } from '../config/index.js';
import { buildLayaReport } from '../commands/laya.js';
import { createModelClient } from '../providers/client-factory.js';
import { createCloudChoice } from '../dispatcher/cloud-choice.js';
import { checkLiveGate, DEFAULT_LIVE_MIN_AGREEMENT, DEFAULT_LIVE_MIN_SAMPLES, gateRows } from '../dispatcher/live-gate.js';
import { defaultShadowDbPath, ShadowStore, type ShadowKind, type ShadowRow } from '../dispatcher/shadow.js';
import { createSampledSpotCheck, LiveModeGuard, type LiveDecisions } from '../dispatcher/spot-check.js';
import type { GitHubClient, GitHubIssue } from '../github/types.js';
import type { Notifier } from '../notify/index.js';
import { WorktreeManager, branchChangedFiles } from '../git/worktrees.js';
import { FailureLog, filesIn } from '../foreman/failures.js';
import type { Event } from '../events/types.js';
import type { SavingsRecorder } from '../savings/index.js';
import { createClaudeBackends, createProvider, type ProviderBackends } from '../providers/registry.js';
import { createTriage } from '../dispatcher/triage.js';
import { createLayaFallbackFor } from '../dispatcher/fallback.js';
import { startLayaWarmup, type LayaWarmup } from '../dispatcher/warmup.js';
import { routeIssue } from '../dispatcher/routing.js';
import { checkPassFail } from '../dispatcher/passfail.js';
import type { LayaDecisionLog } from '../dispatcher/laya-log.js';
import { LocalSystemOneProvider } from '../providers/local-systemone.js';
import type { HeadroomGate } from '../providers/headroom-gate.js';
import type { ModelProvider, ModelRequest, ModelResponse } from '../providers/types.js';
import { runAgentPlanReviewer } from '../roles/agentPlanReviewer.js';
import { artistPrompt, artistSystem, runAgentArtist } from '../roles/agentArtist.js';
import { qaPrompt, qaSystem, runAgentQa } from '../roles/agentQa.js';
import { startQaApp } from '../roles/qaApp.js';
import { runAgentPlanner, runAgentWorker } from '../roles/agentWorker.js';
import { plannerMaxTurns } from '../roles/plan.js';
import { runWorker } from '../roles/worker.js';
import { runIssue, STATE_LABELS, type IssueWorkspace, type RunIssueParams, type WorkerFn } from '../runner/issueRunner.js';
import type { StaffStarter } from '../staff/index.js';
import type { ReviewStore } from '../review/index.js';
import type { SplitStore } from '../runner/splits.js';
import type { IssueRunner, Outcome } from './loop.js';

/** Labels that mean Genesis is working an issue; cleared when a run ends without a result. */
const IN_PROGRESS_LABELS = [
  STATE_LABELS.planning,
  STATE_LABELS.planReview,
  STATE_LABELS.working,
  STATE_LABELS.review,
  STATE_LABELS.critic,
  STATE_LABELS.qa,
  STATE_LABELS.approved,
];

/** Routes each request to the provider for its model key, built once per key. */
export class RoutingProvider implements ModelProvider {
  private readonly byKey = new Map<string, ModelProvider>();

  constructor(
    private readonly config: GenesisConfig,
    private readonly backends: ProviderBackends,
    private readonly savings?: SavingsRecorder,
    private readonly gate?: HeadroomGate,
  ) {}

  complete(request: ModelRequest): Promise<ModelResponse> {
    let provider = this.byKey.get(request.model);
    if (provider === undefined) {
      provider = createProvider(request.model, this.config, this.backends, {
        compression: this.config.compression,
        local: this.config.local,
        savings: this.savings,
        gate: this.gate,
      });
      this.byKey.set(request.model, provider);
    }
    return provider.complete(request);
  }
}

/** Claude model keys and IDs from config, for the Agent SDK worker. */
function claudeModels(config: GenesisConfig): Record<string, { id: string }> {
  const models: Record<string, { id: string }> = {};
  for (const [key, entry] of Object.entries(config.models)) {
    if (entry.provider === 'claude') models[key] = { id: entry.id };
  }
  return models;
}

/**
 * Which Headroom a ticket's worker sessions use: the token-mode test proxy for tickets in the
 * experiment's arm, otherwise the normal (cache-mode) proxy. Both are Headroom (principle 6).
 */
export function headroomArm(config: GenesisConfig, issueNumber: number): { arm: 'token' | 'cache'; proxyUrl: string } {
  const test = config.experiments?.headroom_token_mode;
  const odd = issueNumber % 2 === 1;
  if (test?.enabled && (test.arm === 'odd') === odd) return { arm: 'token', proxyUrl: test.proxy };
  return { arm: 'cache', proxyUrl: config.compression.proxy };
}

/** True when a Headroom answers its liveness check within 2 s. */
export async function proxyAlive(proxyUrl: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`${proxyUrl.replace(/\/+$/, '')}/livez`, { signal: AbortSignal.timeout(2_000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** One worker session's usage for the Headroom mode test, appended to `<stateDir>/experiments/headroom-mode.jsonl`. */
function logHeadroomModeSession(stateDir: string | undefined, line: Record<string, unknown>): void {
  if (!stateDir) return;
  try {
    const dir = join(stateDir, 'experiments');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'headroom-mode.jsonl'), `${JSON.stringify(line)}\n`);
  } catch {
    // Measuring must never break a run.
  }
}

/** Picks the worker implementation for each round's model. */
export function chooseWorker(config: GenesisConfig, gate?: HeadroomGate, stateDir?: string): WorkerFn {
  const useAgentSdk = config.claude_auth !== 'api_key';
  const models = claudeModels(config);
  return async (params) => {
    const isClaude = config.models[params.roleConfig.model]?.provider === 'claude';
    if (isClaude && useAgentSdk) {
      // The Agent SDK session does not go through RoutingProvider, so it is gated here.
      await gate?.ensureHealthy('worker');
      let { arm, proxyUrl } = headroomArm(config, params.issue.number);
      let fallback = false;
      if (arm === 'token' && !(await proxyAlive(proxyUrl))) {
        // The test Headroom is down: this session uses the normal one rather than failing.
        ({ arm, proxyUrl } = { arm: 'cache', proxyUrl: config.compression.proxy });
        fallback = true;
      }
      const startedAt = Date.now();
      const result = await runAgentWorker({
        ...params,
        roundLimitMinutes: foremanConfig(config).round_limit_minutes,
        swarm: config.roles.swarm?.model,
        config: { models, proxyUrl, auth: 'subscription' },
      });
      if (config.experiments?.headroom_token_mode?.enabled) {
        logHeadroomModeSession(stateDir, {
          timestamp: Date.now(),
          issue: params.issue.number,
          arm,
          ...(fallback && { fallback: true }),
          model: params.roleConfig.model,
          outcome: result.outcome,
          turns: result.turns,
          durationMs: Date.now() - startedAt,
          ...result.usage,
        });
      }
      return result;
    }
    return runWorker(params);
  };
}

/**
 * Claude models on the subscription plan in a read-only Agent SDK session that can open
 * files, so plans name real code; other models plan with a single call (undefined here).
 */
export function choosePlanWriter(config: GenesisConfig):RunIssueParams['planWriter'] {
  if (config.claude_auth === 'api_key') return undefined;
  const models = claudeModels(config);
  return async ({ system, prompt, worktree, writer, staff }) => {
    if (config.models[writer.model]?.provider !== 'claude') {
      throw new Error(`plan writer ${writer.model} is not a Claude model`);
    }
    return runAgentPlanner({
      worktree,
      system,
      prompt,
      roleConfig: writer,
      maxTurns: plannerMaxTurns(config),
      staff,
      config: { models, proxyUrl: config.compression.proxy, auth: 'subscription' },
    });
  };
}

/**
 * The plan reviewer (`roles.plan_reviewer`, else `roles.reviewer`) on a Claude model with the
 * subscription plan reviews in a read-only Agent SDK session in the worktree, so it can check
 * the files a plan names; other setups review with a single call (undefined here).
 */
export function choosePlanReviewer(config: GenesisConfig): RunIssueParams['planReviewer'] {
  const role = config.roles.plan_reviewer ?? config.roles.reviewer;
  if (config.claude_auth === 'api_key' || config.models[role.model]?.provider !== 'claude') return undefined;
  const models = claudeModels(config);
  return ({ system, prompt, worktree, staff }) =>
    runAgentPlanReviewer({
      worktree,
      system,
      prompt,
      roleConfig: role,
      staff,
      config: { models, proxyUrl: config.compression.proxy, auth: 'subscription' },
    });
}

/**
 * QA (`roles.qa`, optional) on a Claude model with the subscription plan checks the approved
 * change in a session in the worktree; screenshots go to `<stateDir>/qa/<ticket>/`. Without the
 * role or on other setups there is no QA step (undefined here).
 */
export function chooseQa(config: GenesisConfig, stateDir: string): RunIssueParams['qa'] {
  const role = config.roles.qa;
  if (!role || config.claude_auth === 'api_key' || config.models[role.model]?.provider !== 'claude') return undefined;
  const models = claudeModels(config);
  return ({ issue, diff, ui, worktree, evidence, staff }) => {
    const screenshotDir = join(stateDir, 'qa', String(issue.number));
    mkdirSync(screenshotDir, { recursive: true });
    return runAgentQa({
      worktree,
      system: qaSystem(),
      prompt: qaPrompt({ title: issue.title, body: issue.body, diff, ui, screenshotDir, evidence }),
      startApp: ui ? () => startQaApp({ worktree, stateDir, ticket: issue.number }) : undefined,
      roleConfig: role,
      screenshotDir,
      staff,
      config: { models, proxyUrl: config.compression.proxy, auth: 'subscription' },
    });
  };
}

/**
 * Artist (`roles.artist`, optional) on a Claude model with the subscription plan designs what a
 * worker asked for in a session whose only writable place is `<stateDir>/design/<ticket>/round-N/`.
 * Without the role or on other setups design requests are ignored (undefined here).
 */
export function chooseArtist(config: GenesisConfig, stateDir: string): RunIssueParams['artist'] {
  const role = config.roles.artist;
  if (!role || config.claude_auth === 'api_key' || config.models[role.model]?.provider !== 'claude') return undefined;
  const models = claudeModels(config);
  return async ({ issue, request, round, worktree, staff }) => {
    const outputDir = join(stateDir, 'design', String(issue.number), `round-${round}`);
    rmSync(outputDir, { recursive: true, force: true });
    mkdirSync(outputDir, { recursive: true });
    const result = await runAgentArtist({
      worktree,
      system: artistSystem(),
      prompt: artistPrompt({ ...request, outputDir }),
      roleConfig: role,
      outputDir,
      staff,
      config: { models, proxyUrl: config.compression.proxy, auth: 'subscription' },
    });
    const files = readdirSync(outputDir)
      .sort()
      .filter((name) => statSync(join(outputDir, name)).isFile())
      .map((name) => ({ name, data: readFileSync(join(outputDir, name)) }));
    return { summary: result.summary, files };
  };
}

export interface RealIssueRunnerOptions {
  /** Where worktree setup failures and failed full checks go, for the Foreman. */
  failures?: FailureLog;
  /** Local-first: worktrees start from local main and never push (see WorktreeManager). */
  localWorktrees?: boolean;
  config: GenesisConfig;
  github: GitHubClient;
  notifier: Notifier;
  factoryId: string;
  /** Main checkout the worktrees branch from. */
  repoRoot: string;
  /** True when the run must stop (usage pause). Checked between rounds. */
  shouldPause: () => boolean;
  tier?: TierName;
  /** Overrides for tests. */
  workspace?: IssueWorkspace;
  provider?: ModelProvider;
  /** Records Headroom savings for each model call, when `provider` is not given. */
  savings?: SavingsRecorder;
  /** Fails model calls closed while Headroom is unhealthy, when `provider` and `worker` are not given. */
  gate?: HeadroomGate;
  worker?: WorkerFn;
  /** Laya warm-up; started here (once, at factory start) unless given. */
  warmup?: LayaWarmup;
  /** Event log that records review and critic verdicts. */
  eventLog?: RunIssueParams['eventLog'];
  /**
   * Last time (epoch ms) each running issue showed progress: a worker message,
   * a step between rounds, or a CI poll. The Chief Engineer reads it to spot
   * stuck agents. Entries are removed when the run ends.
   */
  activity?: Map<number, number>;
  /** The staff board's log (local tracker): a session per agent, for the web view. */
  staff?: StaffStarter;
  /** The review inbox: worker review requests are filed here and the owner's answers read from it. */
  reviews?: ReviewStore;
  /** Saves an approved plan's file list on the ticket (local tracker). */
  savePlannedFiles?: RunIssueParams['savePlannedFiles'];
  checkOverlap?: RunIssueParams['checkOverlap'];
  /** Links split parents to their parts. */
  splits?: SplitStore;
  run?: (params: RunIssueParams) => ReturnType<typeof runIssue>;
  /** Branch checked out in the main checkout; defaults to asking git. */
  mainBranch?: () => Promise<string>;
  /** Config file the run loaded; live Laya triage switches back to shadow there on drift. */
  configPath?: string;
  /** Laya shadow database the run uses. */
  shadowDbPath?: string;
}

/** The main checkout must stay on the default branch: the view and dist are built from it. */
const MAIN_BRANCH = 'main';

function currentBranch(repoRoot: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', ['branch', '--show-current'], { cwd: repoRoot }, (error, stdout) => {
      resolve(error ? '' : stdout.trim());
    });
  });
}

/**
 * Live routing and pass/fail, for the kinds whose gate still holds. Config can be edited by hand, so the gate is
 * checked here too; a kind that fails it stays in shadow mode. The cloud model is the fallback and the spot-check reference.
 */
function openLiveDecisions(
  config: GenesisConfig,
  settings: LayaConfig,
): { decisions: LiveDecisions; routing: boolean; passFail: boolean } | undefined {
  const dbPath = defaultShadowDbPath();
  let rows: ShadowRow[] = [];
  try {
    const store = new ShadowStore(dbPath);
    try {
      rows = store.rows();
    } finally {
      store.close();
    }
  } catch (error) {
    console.warn(`Laya routing and pass/fail stay in shadow mode: cannot open ${dbPath} (${error instanceof Error ? error.message : String(error)})`);
    return undefined;
  }
  const report = buildLayaReport(gateRows(rows));
  const limits = {
    min_agreement: settings.live_min_agreement ?? DEFAULT_LIVE_MIN_AGREEMENT,
    min_samples: settings.live_min_samples ?? DEFAULT_LIVE_MIN_SAMPLES,
  };
  const allowed = (mode: LayaConfig['routing_mode'], kind: ShadowKind, label: string): boolean => {
    if (mode !== 'live') return false;
    const gate = checkLiveGate(report, limits, kind);
    if (!gate.ok) console.warn(`Laya ${label} stays in shadow mode: ${gate.message}`);
    return gate.ok;
  };
  const routing = allowed(settings.routing_mode, 'routing', 'routing');
  const passFail = allowed(settings.passfail_mode, 'pass_fail', 'pass/fail');
  if (!routing && !passFail) return undefined;
  const client = createModelClient('claude', config.compression);
  return {
    routing,
    passFail,
    decisions: {
      cloud: createCloudChoice(client, config.models.sonnet.id, settings.timeout_ms),
      spotCheck: createSampledSpotCheck(),
      guard: new LiveModeGuard(resolveConfigPath()),
    },
  };
}

/** The loop's {@link IssueRunner}, backed by {@link runIssue}. */
/** Passes events on and tells `failures` about each failed full check, with the files the ticket changed. */
function teeEvents(inner: { record(event: Event): void } | undefined, failures: FailureLog, repoRoot: string): { record(event: Event): void } {
  return {
    record(event) {
      inner?.record(event);
      if (event.kind === 'full_check_result' && event.pass) failures.clearCheck(event.issue);
      if (event.kind === 'round_failed' && (event.reason === 'unit_tests' || event.reason === 'full_check') && event.excerpt) {
        failures.recordCheck({ issue: event.issue, check: event.reason, files: filesIn(event.excerpt), changed: branchChangedFiles(repoRoot, event.issue) });
      }
    },
  };
}

export function createRealIssueRunner(options: RealIssueRunnerOptions): IssueRunner {
  const { config, github, notifier, factoryId, repoRoot, shouldPause, tier = 'silver' } = options;
  const workspace =
    options.workspace ??
    new WorktreeManager({ repoRoot, worktreesDir: join(repoRoot, '.genesis', 'worktrees'), local: options.localWorktrees });
  const provider = options.provider ?? new RoutingProvider(config, createClaudeBackends(config), options.savings, options.gate);
  const worker = options.worker ?? chooseWorker(config, options.gate, join(repoRoot, '.state'));
  const run = options.run ?? runIssue;
  const warmup = options.warmup ?? startLayaWarmup(config);
  const fallback = createLayaFallbackFor(config, { eventLog: options.eventLog, factory: factoryId, warmup });
  const triage = createTriage(config, {
    fallback,
    configPath: options.configPath,
    shadowDbPath: options.shadowDbPath,
    eventLog: options.eventLog,
    factory: factoryId,
    notify: (summary) =>
      notifier.send({ type: 'needs_you', factory: factoryId, summary, reason: 'drift' }).catch((error: unknown) => {
        console.warn(`Laya drift: could not send the needs-you event (${error instanceof Error ? error.message : String(error)}): ${summary}`);
      }),
  });
  // Each Laya role is built only when its switch is on (or its kind is live), so with both off Laya is never called.
  const laya = config.local.laya;
  const liveRouting = laya?.routing_mode === 'live';
  const livePassFail = laya?.passfail_mode === 'live';
  const decider =
    laya && (laya.roles?.routing || laya.roles?.pass_fail || liveRouting || livePassFail)
      ? fallback.wrap(new LocalSystemOneProvider({ ...config.local, laya }))
      : undefined;
  const liveDecisions = decider && laya && (liveRouting || livePassFail) ? openLiveDecisions(config, laya) : undefined;
  const routing =
    decider && (laya?.roles?.routing || liveRouting)
      ? (issue: GitHubIssue, startTier: TierName, log: LayaDecisionLog) =>
          routeIssue(issue, {
            decider,
            settings: laya!,
            tier: startTier,
            roles: Object.keys(config.roles) as RoleName[],
            log,
            live: liveDecisions?.routing ? liveDecisions.decisions : undefined,
          })
      : undefined;
  const passFail =
    decider && (laya?.roles?.pass_fail || livePassFail)
      ? (input: { issue: GitHubIssue; diff: string; testOutput: string }, log: LayaDecisionLog) =>
          checkPassFail(input, {
            decider,
            settings: laya!,
            log,
            live: liveDecisions?.passFail ? liveDecisions.decisions : undefined,
          })
      : undefined;

  return {
    async run(issue: GitHubIssue, signal: AbortSignal): Promise<Outcome> {
      const { activity } = options;
      const touch = (): void => {
        activity?.set(issue.number, Date.now());
      };
      touch();
      const result = await run({
        issue,
        config,
        github,
        provider,
        worktreeManager: workspace,
        tier,
        stop: signal,
        // Called between steps and on every CI poll, so it doubles as an activity signal.
        guard: async () => {
          touch();
          return shouldPause();
        },
        notify: (message, reason) => notifier.send({ type: 'needs_you', factory: factoryId, issue: issue.number, summary: message, reason }),
        testCommand: config.tools.verify_command ?? 'test',
        localBase: options.localWorktrees === true,
        planReview: config.plan_review?.enabled ? { maxRounds: config.plan_review.max_rounds } : undefined,
        planWriter: choosePlanWriter(config),
        planReviewer: choosePlanReviewer(config),
        qa: chooseQa(config, join(repoRoot, '.state')),
        artist: chooseArtist(config, join(repoRoot, '.state')),
        worker: activity ? (params) => worker({ ...params, onActivity: touch }) : worker,
        factory: factoryId,
        eventLog: options.failures ? teeEvents(options.eventLog, options.failures, repoRoot) : options.eventLog,
        staff: options.staff,
        reviews: options.reviews,
        savePlannedFiles: options.savePlannedFiles,
        checkOverlap: options.checkOverlap,
        splits: options.splits,
        triage,
        routing,
        passFail,
      }).finally(() => activity?.delete(issue.number));
      console.log(`Issue #${issue.number}: ${result.outcome} (${result.message})`);
      if (options.failures) {
        if (result.outcome === 'error' && /worktree setup failed/.test(result.message)) options.failures.recordSetup(issue.number, result.message);
        else if (result.outcome === 'merged') options.failures.clearCheck(issue.number);
      }
      // Workers run in their own worktree; if the main checkout moved anyway, say so loudly.
      const branch = await (options.mainBranch ?? (() => currentBranch(repoRoot)))();
      if (branch !== '' && branch !== MAIN_BRANCH) {
        const summary = `The main checkout is on "${branch}", not ${MAIN_BRANCH}, after issue #${issue.number}. Switch it back before rebuilding.`;
        console.error(`WARNING: ${summary}`);
        await notifier.send({ type: 'needs_you', factory: factoryId, summary, reason: 'main-checkout-moved' }).catch(() => undefined);
      }
      if (result.outcome === 'error' || result.outcome === 'stopped' || result.outcome === 'held') {
        for (const label of IN_PROGRESS_LABELS) {
          await github.removeLabel(issue.number, label).catch(() => undefined);
        }
      }
      return result.outcome === 'merged' || result.outcome === 'split' ? 'success' : 'failure';
    },
  };
}
