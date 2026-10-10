/**
 * Issue runner: dispatcher, ladder, worker, review, PR and merge end to end.
 *
 * `runIssue(params)` takes one GitHub issue from open to merged PR or
 * "Needs you": the dispatcher sets size/risk, the escalation ladder picks the
 * starting rung, the worker builds in a worktree, the branch is committed and
 * pushed, and the reviewer and critic judge the real branch diff. On rejection
 * their notes go into the next worker round and the ladder counts the round
 * (including the 40-turn trigger). On approval the runner waits for CI checks
 * and merges; failing or never-resolving checks count as a rejected round.
 * Stop requests and usage caps come in through `stop` and `guard`.
 *
 * Notes: each judge (reviewer, critic) has its own open blocking notes, the notes of
 * its last reject; its next verdict replaces them (an approve clears them). A judge
 * sees only its own open notes. Process reasons (turn limit, no changes, browser tests,
 * verify, conflict) go to the worker for the next round only. Followups (non-blocking)
 * go to the worker as optional advice and are posted once on the ticket when it merges.
 *
 * Merge conflicts after both approvals are Genesis's job: it merges the base into the
 * branch itself (regenerating a conflicting docs/legacy-inventory.md), runs the verify
 * and merges without a new review. Only a real code conflict goes back to the worker,
 * in a round that does not count on the ladder (at most {@link MAX_CONFLICT_ROUNDS}).
 *
 * Assumptions (recorded for review):
 * - The worker's test step runs `testCommand` (default: the worker's `test`,
 *   i.e. `npm run test`), which must be in `config.tools.allowed_commands`.
 * - Checks are polled every `checkPollMs` until `checkTimeoutMs`; a timeout
 *   is treated like a failure (never merge unresolved checks).
 * - An empty branch diff is rejected without calling the reviewer.
 */

import type { RoleAssignment } from '../config/types.js';
import { executeToolAsync, npmInvocation, ToolError, verifyToolsConfig } from '../tools/index.js';
import { withCheckSlot } from '../tools/check-slots.js';
import type { ToolsConfig } from '../config/types.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createPlanVerdictRecorder } from '../roles/planVerdictRecorder.js';
import { planBrief, planIssue, plannedFiles, plannedTestCommands, planStepCount, type SplitChild } from '../roles/plan.js';
import { isNoTestFiles, splitSelfCheck } from './selfCheck.js';
import type { GenesisConfig, TierName } from '../config/types.js';
import type { GitHubIssue, GitHubClient, MergeMethod } from '../github/types.js';
import type { ModelProvider } from '../providers/types.js';
import type { BaseMergeResult, BaseRebaseResult, CreatedWorktree } from '../git/worktrees.js';
import { RuleClassifier } from '../dispatcher/classify.js';
import { triageIssue, type TriageFn } from '../dispatcher/triage.js';
import type { RouteResult } from '../dispatcher/routing.js';
import type { PassFailResult } from '../dispatcher/passfail.js';
import { recordLayaDecision, type LayaDecisionLog } from '../dispatcher/laya-log.js';
import { buildPRTitle } from './prTitle.js';
import {
  startRung,
  onRoundResult,
  currentAssignment,
  STUCK_TURN_THRESHOLD,
  type LadderConfig,
  type LadderState,
} from '../escalation/ladder.js';
import { runWorker, type RunWorkerParams, type WorkerResult } from '../roles/worker.js';
import { reviewDiff, critique, getEffectiveRole } from '../roles/review.js';
import { checkQaEvidence, softenQaFail, type QaEvidence, type QaResult } from '../roles/agentQa.js';
import { verdictText, type StaffRecorder, type StaffRole, type StaffStarter } from '../staff/index.js';
import { handleNeedsYou, isBlocked, type EscalationHistory } from '../needs-you/index.js';
import type { NeedsYouReason } from '../needs-you/reasons.js';
import { trimNotes } from '../needs-you/trim.js';
import { DESIGN_OUTPUT_SUBDIR, DESIGN_REQUEST_DIR, collectDesignRequest } from '../design/index.js';
import { REVIEW_MAX_FILE_BYTES, REVIEW_MAX_FILES, collectReviewRequest, reviewFileType, safeReviewFileName, type ReviewStore } from '../review/index.js';
import { closeFinishedParents, type SplitStore } from './splits.js';
import type { NotifyFunction } from '../needs-you/types.js';
import { ROUND_FAILURE_REASONS, type Event, type RoundFailureReason } from '../events/types.js';

/**
 * The worktree operations the runner needs. `WorktreeManager` from
 * `src/git` satisfies it; tests inject an in-memory fake.
 */
export interface IssueWorkspace {
  /** `resume` continues in a worktree an earlier process left for the issue. */
  create(issueNumber: number, options?: { resume?: boolean; startFrom?: string }): Promise<CreatedWorktree>;
  /** Create a branch at the default branch unless it exists (the set branch of a visual split). */
  ensureBranch?(name: string): Promise<unknown>;
  commitAll(issueNumber: number, message: string): Promise<{ committed: boolean; commit: string | null }>;
  push(issueNumber: number): Promise<unknown>;
  diff(issueNumber: number): Promise<string>;
  remove(issueNumber: number, options?: { force?: boolean }): Promise<unknown>;
  /**
   * Merge the base branch into the issue's branch (see WorktreeManager.mergeBase).
   * Absent: a conflicting approved branch goes back to the worker as a counted round.
   */
  mergeBase?(issueNumber: number): Promise<BaseMergeResult>;
  /**
   * Bring the issue's branch up to date with the base before work starts: commit leftovers,
   * then merge the base (see WorktreeManager.updateFromBase). Absent: the branch is used as is.
   */
  updateFromBase?(issueNumber: number): Promise<BaseMergeResult>;
  /**
   * Rebase the branch onto local main right before the full check (see WorktreeManager.rebaseOnBase).
   * Absent: the check runs on the branch as it is.
   */
  rebaseOnBase?(issueNumber: number): Promise<BaseRebaseResult>;
  /**
   * Point the issue's branch at the base again, dropping its work (see WorktreeManager.resetBranchToBase).
   * Absent: a drift revert cannot be requeued on a fresh branch.
   */
  resetBranchToBase?(issueNumber: number): Promise<void>;
}

/**
 * A reviewer or critic verdict. Derived from the review call so it follows the shape
 * src/roles/review.ts returns; `followups` (non-blocking advice) may be absent on older replies.
 */
type Verdict = Awaited<ReturnType<typeof reviewDiff>> & { followups?: string[] };

/**
 * Runs one worker round. Defaults to {@link runWorker} (tool loop through the
 * provider); `genesis run` swaps in the Agent SDK worker for Claude models on
 * the subscription, because that provider is single-shot with no tools.
 */
export type WorkerFn = (params: RunWorkerParams) => Promise<WorkerResult>;

/** Dependencies for the issue runner. */
export interface RunIssueParams {
  /** Links split parents to their parts; a split records them and a merged last part closes the parent. */
  splits?: SplitStore;
  issue: GitHubIssue;
  config: GenesisConfig;
  github: GitHubClient;
  provider: ModelProvider;
  worktreeManager: IssueWorkspace;
  tier?: TierName;
  stop?: AbortSignal;
  /** Returns true when the run must stop (stop request, usage cap). */
  guard?: () => Promise<boolean>;
  notify?: NotifyFunction;
  /** Allow-listed command the worker runs to verify its change. */
  testCommand?: string;
  /** Writes the plan in a read-only session that can open files; see runAgentPlanner. */
  planWriter?: (args: {
    system: string;
    prompt: string;
    worktree: string;
    writer: RoleAssignment;
    /** The planner's staff board session, to record what it reads and says. */
    staff?: StaffRecorder;
  }) => Promise<string>;
  /** Reviews the plan in a read-only session that can open files; see runAgentPlanReviewer. */
  planReviewer?: (args: {
    system: string;
    prompt: string;
    worktree: string;
    /** The plan reviewer's staff board session, to record what it reads and says. */
    staff?: StaffRecorder;
  }) => Promise<string>;
  /**
   * Checks the approved change in the running app before the merge; see runAgentQa. Absent
   * (or no `roles.qa`): no QA step. `ui` says whether the diff touches a UI path.
   */
  qa?: (args: {
    issue: GitHubIssue;
    diff: string;
    ui: boolean;
    worktree: string;
    /** For a change with no web view part: the passing full check and the reviewer and critic verdicts. */
    evidence?: QaEvidence;
    /** QA's staff board session, to record what it does and says. */
    staff?: StaffRecorder;
  }) => Promise<QaResult>;
  /**
   * Designs what a worker asked for in `.genesis-design/request.json`; see runAgentArtist. Absent
   * (or no `roles.artist`): design requests are ignored. Returns the files the artist wrote.
   */
  artist?: (args: {
    issue: GitHubIssue;
    request: { title: string; need: string; why: string };
    round: number;
    worktree: string;
    /** The artist's staff board session, to record what it does and says. */
    staff?: StaffRecorder;
  }) => Promise<{ summary: string; files: { name: string; data: Buffer }[] }>;
  /** Write and review a plan before the first worker round (config `plan_review`). */
  planReview?: { maxRounds: number };
  /** Saves the approved plan's file list on the ticket, so the scheduler can hold overlapping tickets. */
  savePlannedFiles?: (number: number, paths: string[], planSteps: number) => void;
  /**
   * Checked once the plan is approved, before the worker starts: the number of a claimed ticket that shares
   * planned files, after the ticket was put back in the backlog; undefined to go on.
   */
  checkOverlap?: (number: number) => number | undefined;
  baseBranch?: string;
  /**
   * The base branch lives in this checkout (local tracker, docs/local-first-workflow.md):
   * a conflicting branch merges the local base, which is ahead of GitHub between flights.
   */
  localBase?: boolean;
  mergeMethod?: MergeMethod;
  checkPollMs?: number;
  checkTimeoutMs?: number;
  /** Worker round implementation; defaults to {@link runWorker}. */
  worker?: WorkerFn;
  /** Event log for recording verdicts and escalations. */
  eventLog?: { record(event: Event): void };
  /**
   * The staff board (src/staff): a session per planner, plan reviewer, worker round,
   * reviewer and critic call, so the owner can watch each agent work. Absent: not recorded.
   */
  staff?: StaffStarter;
  /**
   * The review inbox: a worker's `.genesis-review/` request is filed here after its round, and the
   * owner's answer goes to the next round. Absent: requests are dropped.
   */
  reviews?: ReviewStore;
  /** Factory ID for event logging. */
  factory?: string;
  /** Sets size and risk for the ticket; defaults to the rules only. */
  triage?: TriageFn;
  /** Laya routing (role and tier); absent when its switch is off. */
  routing?: (issue: GitHubIssue, tier: TierName, log: LayaDecisionLog) => Promise<RouteResult>;
  /** Laya pass/fail check on a round's diff and test output; absent when its switch is off. */
  passFail?: (
    input: { issue: GitHubIssue; diff: string; testOutput: string },
    log: LayaDecisionLog,
  ) => Promise<PassFailResult>;
}

/** Outcome of running an issue. */
export type IssueRunnerOutcome = 'merged' | 'needs_you' | 'stopped' | 'error' | 'split' | 'held';

/** Result returned by runIssue. */
export interface IssueRunnerResult {
  outcome: IssueRunnerOutcome;
  prNumber?: number;
  message: string;
}

/**
 * Most worker rounds per pick that only fix a merge conflict with the base after both
 * judges approved; they do not count on the ladder. After that a conflict counts again.
 */
export const MAX_CONFLICT_ROUNDS = 3;

/** `genesis:rung-<n>` on an issue: the owner asked to retry it from rung n. */
export const RETRY_RUNG_LABEL_PREFIX = 'genesis:rung-';

/**
 * The stage labels, in the order a ticket meets them; each is a board column
 * (src/board/index.ts boardColumn): Planning, Planning review, In progress, Review,
 * Critic review (critic, then approved while the merge check and merge run), then merged.
 */
export const STATE_LABELS = {
  planning: 'genesis:planning',
  planReview: 'genesis:plan-review',
  working: 'genesis:working',
  review: 'genesis:review',
  critic: 'genesis:critic',
  qa: 'genesis:qa',
  approved: 'genesis:approved',
  merged: 'genesis:merged',
} as const;

const DEFAULT_CHECK_POLL_MS = 15_000;
const DEFAULT_CHECK_TIMEOUT_MS = 20 * 60 * 1000;

/** Safety net against a misconfigured ladder that never terminates. */
const MAX_ROUNDS = 100;

/**
 * The failure reason for the text a round ended with (the reason given to `countRound`). Anything
 * not recognised is 'other', so a failed round is never dropped. `plan_rejected` has no path yet:
 * a rejected plan never ends a round.
 */
export function toRoundFailureReason(text: string): RoundFailureReason {
  if ((ROUND_FAILURE_REASONS as readonly string[]).includes(text)) return text as RoundFailureReason;
  if (/^(reviewer|critic) rejected|^QA failed|^Laya mechanical check failed/.test(text)) return 'review_changes';
  if (/^worker hit \d+ turns/.test(text)) return 'unit_tests';
  if (/^browser tests failed/.test(text)) return 'browser_tests';
  if (/^verify failed after merging|^CI checks |conflicts with /.test(text)) return 'full_check';
  return 'other';
}

function rulesTriage(config: GenesisConfig): TriageFn {
  const classifier = new RuleClassifier(
    config.dispatcher.rules ?? { risk_keywords: [], risk_labels: [], small_keywords: [] },
  );
  return (issue) => triageIssue(issue, { classifier });
}

/**
 * Run an issue from open to merged PR or needs_you.
 *
 * @returns outcome (merged, needs_you, stopped, error) and details
 */
export async function runIssue(params: RunIssueParams): Promise<IssueRunnerResult> {
  const {
    issue,
    config,
    github,
    provider,
    worktreeManager,
    tier = 'silver',
    stop,
    guard,
    notify = async () => {},
    testCommand,
    baseBranch = 'main',
    mergeMethod = 'squash',
    checkPollMs = DEFAULT_CHECK_POLL_MS,
    checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
    planReview,
    planWriter,
    savePlannedFiles,
    checkOverlap,
    planReviewer,
    worker = runWorker,
    eventLog,
    factory = 'unknown',
  } = params;

  const shouldStop = async (): Promise<boolean> => (stop?.aborted ?? false) || ((await guard?.()) ?? false);

  if (isBlocked(issue)) {
    return { outcome: 'needs_you', message: `Issue #${issue.number} already has needs-you label` };
  }

  if (await shouldStop()) {
    return { outcome: 'stopped', message: `Issue #${issue.number} stopped before starting` };
  }

  const triage = await (params.triage ?? rulesTriage(config))(issue);
  eventLog?.record({
    kind: 'dispatch_decision',
    factory,
    issue: issue.number,
    size: triage.size,
    risky: triage.risky,
    decidedBy: triage.decidedBy,
    rules: triage.rules,
    laya: triage.laya,
    timestamp: Date.now(),
  });

  const layaLog: LayaDecisionLog = (record) => recordLayaDecision(record, { github, issue: issue.number, factory, eventLog });
  let startTier = tier;
  if (params.routing) {
    const route = await params.routing(issue, tier, layaLog);
    startTier = route.tier;
    if (route.role) {
      // Swap out labels from an earlier run; the label writes are best effort like the log.
      const labels = [`genesis:role-${route.role}`, `genesis:tier-${route.tier}`];
      for (const old of issue.labels.filter((l) => /^genesis:(role|tier)-/.test(l) && !labels.includes(l))) {
        await github.removeLabel(issue.number, old).catch(() => undefined);
      }
      await github.addLabels(issue.number, labels).catch((error: unknown) => {
        console.warn(`Issue #${issue.number}: could not label the Laya routing: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }

  const ladderConfig: LadderConfig = {
    escalation: config.escalation,
    tiers: config.tiers,
    roles: config.roles,
    limits: config.limits,
  };
  let ladderState: LadderState = startRung(
    startTier,
    { small: triage.size === 'small', risky: triage.risky },
    ladderConfig,
  );
  // The owner chose a rung for a retry (needs-you prompt): start there, once.
  const chosen = issue.labels
    .map((label) => (label.startsWith(RETRY_RUNG_LABEL_PREFIX) ? Number(label.slice(RETRY_RUNG_LABEL_PREFIX.length)) : NaN))
    .find((n) => Number.isInteger(n) && n >= 0 && n < config.escalation.length && config.escalation[n] !== 'needs_you');
  if (chosen !== undefined) {
    ladderState = { ...ladderState, rungIndex: chosen, roundsUsed: 0 };
    await github.removeLabel(issue.number, `${RETRY_RUNG_LABEL_PREFIX}${chosen}`).catch(() => undefined);
  }
  const escalationHistory: EscalationHistory = { attempts: [] };

  const setParent = params.splits?.parentOf(issue.number);
  const setBranch = params.splits && setParent !== undefined && params.splits.isSet(setParent) ? params.splits.setBranch(setParent) : undefined;
  const targetBase = setBranch ?? baseBranch;

  let worktree: CreatedWorktree;
  try {
    // The run loop runs an issue once at a time, so a worktree that already exists
    // was left by an earlier Genesis process: continue in it.
    // A part of a visual set builds on the set branch, which holds the parts merged before it.
    if (setBranch) await worktreeManager.ensureBranch?.(setBranch);
    worktree = await worktreeManager.create(issue.number, { resume: true, ...(setBranch ? { startFrom: setBranch } : {}) });
  } catch (error) {
    return { outcome: 'error', message: `Issue #${issue.number} worktree setup failed: ${errorText(error)}` };
  }

  // A ticket picked again continues on its old branch, which can be days behind main (#206 was
  // 103 commits behind on 2026-10-08): its worker then coded and tested an outdated copy. Bring
  // the branch up to date before any planning; a real conflict becomes the worker's first job.
  let startNote: string | undefined;
  if (worktreeManager.updateFromBase) {
    try {
      const refresh = await worktreeManager.updateFromBase(issue.number);
      if (refresh.status === 'conflict') startNote = refresh.detail;
    } catch (error) {
      startNote = `updating the branch from main failed: ${errorText(error)}`;
    }
  }

  let prNumber: number | undefined;
  // Open blocking notes per judge: the notes of its last reject (an approve clears them).
  // Each judge sees only its own; the worker sees both.
  let reviewerOpen: string[] = [];
  let criticOpen: string[] = [];
  // Non-blocking followups from each judge's latest verdict: optional advice to the worker.
  let reviewerFollowups: string[] = [];
  let criticFollowups: string[] = [];
  // Followups from approving verdicts, posted once on the ticket when it merges.
  const approvedFollowups: string[] = [];
  // Why the last round failed for a process reason (turn limit, no changes, browser tests,
  // verify, conflict): for the next worker round only, never for the judges.
  let processNotes: string[] = [];
  // The owner's answer to a review request an earlier round filed: the next round's must-fix notes.
  const answered = params.reviews?.takeAnswered(issue.number);
  if (answered) {
    processNotes.push(
      answered.status === 'approved'
        ? `Owner review of '${answered.title}': approved`
        : `Owner review of '${answered.title}': changes requested: ${answered.answer ?? ''}`,
    );
  }
  // The ticket is back with the worker: it no longer waits for the owner's sign-off.
  if (issue.labels.includes(SIGNOFF_WAIT_LABEL)) {
    await github.removeLabel(issue.number, SIGNOFF_WAIT_LABEL).catch(() => undefined);
  }
  let pendingStartNote = startNote;
  // Worker rounds this pick that only fixed a conflict with the base (not on the ladder).
  let conflictRounds = 0;
  // The approved plan (or the draft and the reviewer's notes) goes to every worker round.
  let planNote: string | undefined;
  /** The test commands of the approved plan, run before review (none without an approved plan). */
  let selfCheckCommands: string[] = [];
  /** Where the artist's design is, told to the worker in every later round. */
  let designNote: string | undefined;

  // The main tip a drift was last reported for: a retried check does not report it twice.
  let driftReportedFor: string | undefined;
  // The round being run, and whether its check saw drift (a failure then counts as drift).
  let currentRound = 0;
  let driftThisRound = false;
  // Whether the current round's worker started a full check (a turn_limit may come before any).
  let fullCheckRan = false;
  // Why the last round failed, for the next round's worker brief.
  let lastFailure: { reason: string; excerpt: string } | undefined;
  /** Rebase onto local main as the full check starts; a failure never blocks the check. */
  const beforeCheck = async (): Promise<void> => {
    fullCheckRan = true;
    if (!worktreeManager.rebaseOnBase) return;
    try {
      const rebase = await worktreeManager.rebaseOnBase(issue.number);
      if (rebase.status === 'rebased') {
        eventLog?.record({
          kind: 'rebased_before_check',
          factory,
          issue: issue.number,
          mainBefore: rebase.baseBefore,
          mainAfter: rebase.mainCommit,
          timestamp: Date.now(),
        });
      } else if (rebase.status === 'drift') {
        driftThisRound = true;
      }
      if (rebase.status === 'drift' && driftReportedFor !== rebase.mainCommit) {
        driftReportedFor = rebase.mainCommit;
        const files = rebase.conflicted.length > 0 ? rebase.conflicted.join(', ') : 'unknown files';
        await github.comment(issue.number, `Drift: ${baseBranch} conflicts in ${files}; checking the branch as it was.`).catch(() => undefined);
      }
    } catch {
      // The check runs on the branch as it is.
    }
  };

  /** Save why the current round ended without a merge; an unknown reason is saved as 'other'. */
  const recordRoundFailed = (reason: string, step: string, excerpt = step): void => {
    const recorded = driftThisRound ? 'drift' : toRoundFailureReason(reason);
    lastFailure = { reason: recorded, excerpt };
    eventLog?.record({
      kind: 'round_failed',
      factory,
      issue: issue.number,
      round: currentRound,
      reason: recorded,
      step,
      excerpt,
      timestamp: Date.now(),
    });
  };

  /** Count a failed round on the ladder (the escalation summary keeps its notes). */
  const countRound = (model: string, reason: string, notes: string[], turns: number): void => {
    recordRoundFailed(reason, reason, notes.length > 0 ? notes.join('\n') : reason);
    ladderState = onRoundResult(ladderState, { rejected: true, turnsWithoutPass: turns }, ladderConfig);
    recordAttempt(escalationHistory, model, reason, notes);
  };

  /** A round failed for a process reason: count it, and tell only the next worker round why. */
  const rejectRound = (model: string, reason: string, notes: string[], turns: number): void => {
    countRound(model, reason, notes, turns);
    processNotes = notes.length > 0 ? notes : [reason];
  };

  /** Followups on a verdict (absent on replies that predate them). */
  const followupsOf = (verdict: Verdict): string[] => (Array.isArray(verdict.followups) ? verdict.followups : []);

  /** Remember an approving verdict's followups for the ticket comment, once each. */
  const keepFollowups = (verdict: Verdict): void => {
    for (const f of followupsOf(verdict)) if (!approvedFollowups.includes(f)) approvedFollowups.push(f);
  };

  /** Run the verify (the worker's test command) in the worktree, e.g. after merging the base. */
  const runVerify = async (): Promise<{ ok: boolean; output: string }> => {
    const command = testCommand ?? 'test';
    // Genesis's own run after merging main: a 'checks' card on the staff board.
    const checks = startStaff('checks', 'tests');
    checks?.line('status', 'Merged main into the branch; checking the result');
    try {
      const output = await withCheckSlot(
        () => executeToolAsync({ name: 'run_command', input: { command } }, worktree.path, verifyToolsConfig(config.tools, command)),
        ({ running }) => checks?.line('status', `Waiting for a test slot (${running} checks running)`),
        () => checks?.line('status', `Running the full tests (${command}) after merging main`),
        issue.number,
      );
      checks?.line('test', 'Tests passed');
      checks?.end('done', 'tests passed');
      return { ok: true, output };
    } catch (error) {
      const output = error instanceof ToolError ? error.message : String(error);
      checks?.line('test', `Tests failed: ${firstFailure(output)}
${tail(output, 1500)}`);
      checks?.end('failed', 'tests failed');
      return { ok: false, output };
    }
  };

  /** Run the plan's test commands in the worktree; the failure text of the first that fails. */
  // Planner-written commands: only node and npm/npx programs (or ones the config allows) are run, no shell.
  const isRunnableSelfCheck = (line: string): boolean => {
    const program = line.split(/\s+/)[0] ?? '';
    return ['node', 'npm', 'npx'].includes(program) || config.tools.allowed_commands.includes(program);
  };

  // A failure string, 'plan_problem' (the plan named a test that does not exist; not a code failure), or undefined when it passed.
  const runSelfCheck = async (commands: string[]): Promise<string | { kind: 'plan_problem' } | undefined> => {
    const checks = startStaff('checks', 'self-check');
    for (const line of commands) {
      const [program = '', ...planned] = line.split(/\s+/);
      for (const run of splitSelfCheck(planned)) {
        const npm = program === 'npx' ? npmInvocation() : undefined;
        const command = npm ? npm.command : program;
        const args = npm ? [...npm.prefix, 'exec', '--', ...run.args] : run.args;
        try {
          await withCheckSlot(
            () => executeToolAsync({ name: 'run_command', input: { command, args } }, join(worktree.path, run.cwd), verifyToolsConfig(config.tools, command)),
            ({ running }) => checks?.line('status', `Waiting for a test slot (${running} checks running)`),
            () => checks?.line('status', `Self-check: ${line}`),
            issue.number,
          );
        } catch (error) {
          const output = error instanceof ToolError ? error.message : String(error);
          if (isNoTestFiles(output)) {
            checks?.line('test', `Self-check plan problem: no test files found for \`${line}\``);
            checks?.end('failed', 'self-check plan problem');
            return { kind: 'plan_problem' };
          }
          checks?.line('test', `Self-check failed: ${firstFailure(output)}\n${tail(output, 1500)}`);
          checks?.end('failed', 'self-check failed');
          return `\`${line}\` failed:\n${tail(output, 1500)}`;
        }
      }
    }
    checks?.end('done', 'self-check passed');
    return undefined;
  };

  /** Record a verdict event to the event log. */
  const recordVerdict = (
    role: 'reviewer' | 'critic' | 'plan_reviewer' | 'qa',
    model: string,
    verdict: 'approve' | 'reject' | 'split', // QA's pass is recorded as approve, its fail as reject
    notes: string[],
    rung: number,
    followups: string[] = [],
  ): void => {
    if (!eventLog) return;
    eventLog.record({
      kind: 'review_verdict',
      factory,
      issue: issue.number,
      role,
      rung,
      model,
      pass: verdict === 'approve',
      verdict,
      notes: notes.length > 0 ? notes : undefined,
      followups: followups.length > 0 ? followups : undefined,
      timestamp: Date.now(),
    });
  };

  /** Record a progress step (worker round, PR opened, merged, needs-you) to the event log. */
  const recordProgress = (
    stage: 'worker_round' | 'pr_opened' | 'main_merged' | 'browser_tests' | 'review_filed' | 'design_requested' | 'design_done' | 'merged',
    extra: { round?: number; model?: string; pr?: number; detail?: string; askOwner?: boolean } = {},
  ): void => {
    eventLog?.record({ kind: 'run_progress', factory, issue: issue.number, stage, ...extra, timestamp: Date.now() });
  };

  /** Record that the issue needs the owner, and why. */
  const recordNeedsYou = (reason: NeedsYouReason): void => {
    eventLog?.record({ kind: 'run_progress', factory, issue: issue.number, stage: 'needs_you', reason, timestamp: Date.now() });
  };

  /** Start a staff board session for this issue; undefined without a staff log. */
  const startStaff = (role: StaffRole, model: string, round = 1): StaffRecorder | undefined =>
    params.staff?.start({ issue: issue.number, title: issue.title, role, model, round });

  /** Close a staff session on a thrown error (the error itself is handled by the caller). */
  const failStaff = (session: StaffRecorder | undefined, error: unknown): void => {
    session?.line('status', `Error: ${errorText(error)}`);
    session?.end('failed', 'error');
  };

  /** Run one review call (reviewer or critic) in its own staff session, ending with the verdict. */
  const judged = async (role: StaffRole, model: string, status: string, call: () => Promise<Verdict>): Promise<Verdict> => {
    const session = startStaff(role, model);
    session?.line('status', status);
    try {
      const verdict = await call();
      session?.line('verdict', verdictText(verdict.verdict, verdict.notes));
      session?.end('done', verdict.verdict);
      return verdict;
    } catch (error) {
      failStaff(session, error);
      throw error;
    }
  };

  /** Comment on the ticket (best effort): what Genesis did that the owner should see. */
  const comment = async (body: string): Promise<void> => {
    console.log(`Issue #${issue.number}: ${body.split('\n')[0]}`);
    await github.comment(issue.number, body).catch((error: unknown) => {
      console.warn(`Issue #${issue.number}: could not comment on the ticket: ${errorText(error)}`);
    });
  };

  /**
   * The last part of a visual set merged: the whole set goes to main in one PR. A failure
   * leaves the set branch and the parent open and tells the owner (needs-you on the parent).
   */
  const shipSet = async (parent: number, branch: string): Promise<boolean> => {
    try {
      const open = (await github.listOpenPullRequests()).find((pr) => pr.head === branch);
      const pr =
        open ??
        (await github.openPullRequest({
          title: `Set of #${parent}: all parts together`,
          body: `The parts of #${parent} together.\n\nAutomated by Genesis Engine`,
          head: branch,
          base: baseBranch,
        }));
      const setChecks = await waitForChecks(github, pr.number, { pollMs: checkPollMs, timeoutMs: checkTimeoutMs, shouldStop });
      if (setChecks !== 'success') throw new Error(`the set PR #${pr.number} checks ended as ${setChecks}`);
      await github.mergePullRequest(pr.number, { mergeMethod });
      params.splits?.removeSet(parent);
      await github.comment(parent, `All parts of the set are merged into ${baseBranch} together (PR #${pr.number}).`).catch(() => undefined);
      return true;
    } catch (error) {
      console.warn(`Issue #${issue.number}: could not merge the set ${branch} into ${baseBranch}: ${errorText(error)}`);
      await github.addLabels(parent, ['needs-you']).catch(() => undefined);
      await github
        .comment(parent, `Every part is merged into ${branch}, but the set could not be merged into ${baseBranch}: ${errorText(error)}. Merge ${branch} into ${baseBranch} by hand.`)
        .catch(() => undefined);
      return false;
    }
  };

  /** Post a rejection comment on the PR if it exists. */
  const postRejectionComment = async (reason: string, notes: string[]): Promise<void> => {
    if (!prNumber) return;

    const lines = [`**Round Rejected:** ${reason}`];
    if (notes.length > 0) {
      lines.push('');
      for (const note of trimNotes(notes)) {
        lines.push(`- ${note}`);
      }
    }
    await github.comment(prNumber, lines.join('\n')).catch((error: unknown) => {
      // Best effort: a failed comment must not fail the run, but say so.
      console.warn(`Issue #${issue.number}: could not comment on PR #${prNumber}: ${errorText(error)}`);
    });
  };

  try {
    rounds: for (let round = 1; round <= MAX_ROUNDS; round++) {
      currentRound = round;
      driftThisRound = false;
      if (await shouldStop()) {
        return { outcome: 'stopped', prNumber, message: `Issue #${issue.number} stopped before round ${round}` };
      }

      const assignment = currentAssignment(ladderState, ladderConfig);
      if (assignment.kind === 'needs_you') {
        await clearStateLabels(github, issue.number);
        const reason = ladderExhaustedReason(escalationHistory);
        await handleNeedsYou(issue, escalationHistory, github, notify, reason, 'runIssue: ladder exhausted');
        recordNeedsYou(reason);
        return { outcome: 'needs_you', prNumber, message: `Issue #${issue.number} escalated to needs_you` };
      }

      if (planReview && planNote === undefined) {
        // A failed plan step (model error) must not fail the issue: go ahead without a plan.
        planNote = '';
        // One planner session per plan written, one plan reviewer session per verdict.
        let writerSession: StaffRecorder | undefined;
        let checkerSession: StaffRecorder | undefined;
        let checkerSessionId = '';
        let checkerSessions = 0;
        const planVerdicts = eventLog && createPlanVerdictRecorder(eventLog, factory);
        const planReviewerModel = (config.roles.plan_reviewer ?? config.roles.reviewer).model;
        const planned = await planIssue({
          issue,
          provider,
          config,
          writer: { model: assignment.model, effort: assignment.effort },
          files: listFiles(worktree.path),
          maxRounds: planReview.maxRounds,
          ...(planWriter && {
            write: (system: string, prompt: string) =>
              planWriter({
                system,
                prompt,
                worktree: worktree.path,
                writer: { model: assignment.model, effort: assignment.effort },
                staff: writerSession,
              }),
          }),
          ...(planReviewer && {
            review: (system: string, prompt: string) =>
              planReviewer({ system, prompt, worktree: worktree.path, staff: checkerSession }),
          }),
          onStage: (stage) => {
            if (stage === 'writing') {
              writerSession = startStaff('planner', assignment.model);
              writerSession?.line('status', `Writing the plan for #${issue.number}`);
            } else {
              // The plan is written (ending again is a no-op when the planner session ended it).
              writerSession?.end('done', 'plan written');
              writerSession = undefined;
              checkerSession = startStaff('plan_reviewer', planReviewerModel);
              checkerSessionId = `plan_reviewer:${issue.number}:${Date.now()}:${++checkerSessions}`;
              checkerSession?.line('status', 'Checking the plan');
            }
            return setStateLabel(github, issue.number, stage === 'writing' ? STATE_LABELS.planning : STATE_LABELS.planReview);
          },
          onShapeRejected: (errors) => {
            // No plan_reviewer session starts; a retry starts a new planner session via onStage('writing').
            writerSession?.line('verdict', `plan_shape_rejected: ${errors.join('; ')}`);
            writerSession?.end('done', 'plan_shape_rejected');
            writerSession = undefined;
          },
          onVerdict: ({ verdict }, revision) => {
            checkerSession?.line('verdict', verdictText(verdict.verdict, verdict.notes));
            checkerSession?.end('done', verdict.verdict);
            checkerSession = undefined;
            recordVerdict('plan_reviewer', planReviewerModel, verdict.verdict, verdict.notes, ladderState.rungIndex);
            try {
              planVerdicts?.record({ issue: issue.number, revision, session: checkerSessionId, verdict: verdict.verdict, reason: verdict.reason });
            } catch (error) {
              console.warn(`Issue #${issue.number}: plan verdict not recorded: ${errorText(error)}`);
            }
          },
        }).catch((error: unknown) => {
          failStaff(writerSession, error);
          failStaff(checkerSession, error);
          console.warn(`Issue #${issue.number}: plan step failed, going ahead without a plan: ${errorText(error)}`);
          return null;
        });
        if (planned?.split) {
          const filed = await splitTicket(github, issue, planned.split, params.splits);
          return { outcome: 'split', prNumber, message: `Issue #${issue.number} split into ${filed.map((n) => `#${n}`).join(', ')}` };
        }
        if (planned) planNote = planBrief(planned);
        selfCheckCommands = planned?.approved ? plannedTestCommands(planned.plan).filter(isRunnableSelfCheck) : [];
        if (planned?.approved && savePlannedFiles) {
          try {
            savePlannedFiles(issue.number, plannedFiles(planned.plan), planStepCount(planned.plan));
          } catch (error) {
            console.warn(`Issue #${issue.number}: could not save the planned files: ${errorText(error)}`);
          }
        }
        const blocker = planned?.approved ? checkOverlap?.(issue.number) : undefined;
        if (blocker !== undefined) {
          await clearStateLabels(github, issue.number);
          return { outcome: 'held', prNumber, message: `Issue #${issue.number} held: overlaps #${blocker}` };
        }
      }
      await setStateLabel(github, issue.number, STATE_LABELS.working);
      recordProgress('worker_round', { round, model: assignment.model });

      const workerSession = startStaff('worker', assignment.model, round);
      workerSession?.line('status', `Started round ${round} on ${assignment.model}`);
      // Must fix: this round's process reason and both judges' open notes. Followups are optional.
      if (pendingStartNote) {
        // The branch could not take main cleanly when the ticket was picked: merge it first.
        processNotes = [conflictNote(prNumber, baseBranch, params.localBase === true), ...processNotes];
        pendingStartNote = undefined;
      }
      const rejectionNotes = [...processNotes, ...prefixNotes('Reviewer', reviewerOpen), ...prefixNotes('Critic', criticOpen)];
      const followups = [...new Set([...reviewerFollowups, ...criticFollowups])];
      processNotes = [];
      const priorFailure =
        round >= 2 && lastFailure
          ? { ...lastFailure, cap: config.tools.prior_failure_excerpt_chars ?? 800 }
          : undefined;
      eventLog?.record({
        kind: 'round_started',
        factory,
        issue: issue.number,
        round,
        prior_reason_included: Boolean(priorFailure),
        timestamp: Date.now(),
      });
      fullCheckRan = false;
      // The worker's own end waits until a review request it left is filed, so that line lands in its session.
      let workerEnd: Parameters<StaffRecorder['end']> | undefined;
      const workerStaff: StaffRecorder | undefined = workerSession && {
        line: (kind, text) => workerSession.line(kind, text),
        progress: (update) => workerSession.progress(update),
        end: (...args) => void (workerEnd ??= args),
      };
      const workerArgs = {
        staff: workerStaff,
        issue,
        worktree: worktree.path,
        provider,
        roleConfig: { model: assignment.model, effort: assignment.effort },
        rejectionNotes,
        ...(followups.length > 0 && { followups }),
        ...(priorFailure && { priorFailure }),
        handoffNote: planNote || undefined,
        ...(designNote && { designNote }),
        stop,
        toolsConfig: config.tools,
        turnLimit: STUCK_TURN_THRESHOLD,
        testCommand,
        beforeCheck,
      };
      let workerResult = await worker(workerArgs).catch((error: unknown) => {
        failStaff(workerSession, error);
        throw error;
      });
      // A review request the worker left for the owner: filed now, so the folder never reaches the diff.
      const reviewRequest = collectReviewRequest(worktree.path);
      let blockingReview = false;
      if (reviewRequest && params.reviews) {
        try {
          params.reviews.create({
            ticket: issue.number,
            fromRole: 'worker',
            fromModel: assignment.model,
            title: reviewRequest.title,
            question: reviewRequest.question,
            files: reviewRequest.files,
            blocking: reviewRequest.blocking,
          });
          recordProgress('review_filed', { round, model: assignment.model, detail: reviewRequest.title });
          workerSession?.line('status', `sent a visual for review: ${reviewRequest.title}`);
          blockingReview = reviewRequest.blocking;
        } catch (error) {
          console.warn(`Issue #${issue.number}: could not file the review request: ${errorText(error)}`);
        }
      }
      // A design the worker asked for: the artist makes it and the files go to the worktree's design folder.
      const designRequest = collectDesignRequest(worktree.path);
      const artistRole = config.roles.artist;
      if (designRequest && params.artist && artistRole) {
        recordProgress('design_requested', { round, model: artistRole.model, detail: designRequest.title });
        const artistSession = startStaff('artist', artistRole.model, round);
        try {
          const design = await params.artist({ issue, request: designRequest, round, worktree: worktree.path, staff: artistSession });
          const kept: { name: string; data: Buffer }[] = [];
          for (const file of design.files) {
            const name = safeReviewFileName(file.name);
            if (!name || kept.length >= REVIEW_MAX_FILES || file.data.length > REVIEW_MAX_FILE_BYTES) continue;
            if (!reviewFileType(name) && !name.toLowerCase().endsWith('.md')) continue;
            kept.push({ name, data: file.data });
          }
          const outDir = join(worktree.path, DESIGN_REQUEST_DIR, DESIGN_OUTPUT_SUBDIR);
          rmSync(outDir, { recursive: true, force: true });
          mkdirSync(outDir, { recursive: true });
          for (const file of kept) writeFileSync(join(outDir, file.name), file.data);
          designNote = [
            `Design "${designRequest.title}" is in \`${DESIGN_REQUEST_DIR}/${DESIGN_OUTPUT_SUBDIR}/\`: ${kept.map((file) => file.name).join(', ') || 'no files'}.`,
            design.summary,
          ].join('\n');
          recordProgress('design_done', { round, model: artistRole.model, detail: designRequest.title, ...(designRequest.askOwner ? { askOwner: true } : {}) });
          artistSession?.end('done', 'design delivered');
          if (designRequest.askOwner && params.reviews) {
            try {
              params.reviews.create({
                ticket: issue.number,
                fromRole: 'artist',
                fromModel: artistRole.model,
                title: designRequest.title,
                question: designRequest.why || designRequest.need,
                files: kept.filter((file) => reviewFileType(file.name)),
                blocking: false,
              });
              recordProgress('review_filed', { round, model: artistRole.model, detail: designRequest.title });
            } catch (error) {
              console.warn(`Issue #${issue.number}: could not file the design for review: ${errorText(error)}`);
            }
          }
        } catch (error) {
          failStaff(artistSession, error);
          console.warn(`Issue #${issue.number}: the artist failed: ${errorText(error)}`);
        }
      }
      // The Agent SDK worker ends its session itself (deferred above); this covers the tool-loop worker.
      workerSession?.end(...(workerEnd ?? workerStaffEnd(workerResult)));

      if (workerResult.outcome === 'stopped') {
        await worktreeManager.commitAll(issue.number, `Genesis: work on #${issue.number} (stopped in round ${round})`).catch(() => undefined);
        return { outcome: 'stopped', prNumber, message: `Issue #${issue.number} worker stopped` };
      }
      if (workerResult.outcome === 'error') {
        recordRoundFailed('other', `worker error: ${workerResult.errorCode ?? 'unknown'}`);
        return {
          outcome: 'error',
          prNumber,
          message: `Issue #${issue.number} worker error: ${workerResult.errorCode ?? 'unknown'}${workerResult.errorDetail ? ` (${workerResult.errorDetail})` : ''}`,
        };
      }
      if (blockingReview) {
        await clearStateLabels(github, issue.number);
        await handleNeedsYou(issue, escalationHistory, github, notify, 'owner-review', 'runIssue: owner review');
        recordNeedsYou('owner-review');
        return { outcome: 'needs_you', prNumber, message: `Issue #${issue.number} is waiting for the owner's review` };
      }
      // `done` means the full check passed; `turn_limit` after a check ran means it never passed.
      if ((workerResult.outcome === 'done' || workerResult.outcome === 'turn_limit') && (workerResult.outcome === 'done' || fullCheckRan)) {
        eventLog?.record({ kind: 'full_check_result', factory, issue: issue.number, pass: workerResult.outcome === 'done', timestamp: Date.now() });
      }
      if (workerResult.outcome === 'turn_limit' && workerResult.timeLimited) {
        rejectRound(
          assignment.model,
          'worker hit the round time limit without passing tests',
          ['The previous attempt ran out of time without passing the tests. Take a more direct approach, and stop once the change is done.'],
          workerResult.turns,
        );
        continue;
      }
      if (workerResult.outcome === 'turn_limit') {
        eventLog?.record({ kind: 'turn_limit', factory, issue: issue.number, role: 'worker', turns: workerResult.turns, lastStep: workerResult.lastStep ?? 'none', timestamp: Date.now() });
        rejectRound(
          assignment.model,
          `worker hit ${workerResult.turns} turns without passing tests`,
          [`The previous attempt used ${workerResult.turns} turns without passing tests. Take a more direct approach.`],
          workerResult.turns,
        );
        continue;
      }

      // Self-check: the plan's test commands run before review; a failure gets one self-fix in this round.
      // A turn-limit round was rejected above and runs none. The self-fix's review and design requests are not collected.
      if (selfCheckCommands.length > 0) {
        let failure = await runSelfCheck(selfCheckCommands);
        let selfCheck: 'first_time' | 'after_fix' | 'failed' | 'plan_problem' = 'first_time';
        if (typeof failure === 'object') {
          selfCheck = 'plan_problem';
        } else if (failure !== undefined) {
          const fixed = await worker({
            ...workerArgs,
            staff: undefined,
            rejectionNotes: [`Your own acceptance check failed before review; fix it: ${failure}`, ...rejectionNotes],
          });
          workerResult = fixed;
          if (fixed.outcome === 'stopped') {
            await worktreeManager.commitAll(issue.number, `Genesis: work on #${issue.number} (stopped in round ${round})`).catch(() => undefined);
            return { outcome: 'stopped', prNumber, message: `Issue #${issue.number} worker stopped` };
          }
          if (fixed.outcome === 'error') {
            recordRoundFailed('other', `worker error: ${fixed.errorCode ?? 'unknown'}`);
            return { outcome: 'error', prNumber, message: `Issue #${issue.number} worker error: ${fixed.errorCode ?? 'unknown'}` };
          }
          if (fixed.outcome === 'turn_limit') {
            if (!fixed.timeLimited) {
              eventLog?.record({ kind: 'turn_limit', factory, issue: issue.number, role: 'worker', turns: fixed.turns, lastStep: fixed.lastStep ?? 'none', timestamp: Date.now() });
            }
            rejectRound(
              assignment.model,
              `worker hit ${fixed.turns} turns in the self-fix without passing tests`,
              [`The self-fix used ${fixed.turns} turns without passing tests. Take a more direct approach.`],
              fixed.turns,
            );
            continue;
          }
          failure = await runSelfCheck(selfCheckCommands);
          selfCheck = failure === undefined ? 'after_fix' : typeof failure === 'object' ? 'plan_problem' : 'failed';
        }
        eventLog?.record({ kind: 'self_check_result', factory, issue: issue.number, round, outcome: selfCheck, timestamp: Date.now() });
      }

      if (await shouldStop()) {
        await worktreeManager.commitAll(issue.number, `Genesis: work on #${issue.number} (stopped in round ${round})`).catch(() => undefined);
        return { outcome: 'stopped', prNumber, message: `Issue #${issue.number} stopped after worker round ${round}` };
      }

      await worktreeManager.commitAll(issue.number, `Genesis: work on #${issue.number} (round ${round})`);
      const diff = await worktreeManager.diff(issue.number);
      if (diff.trim() === '') {
        rejectRound(
          assignment.model,
          'no changes',
          ['The previous attempt produced no changes. Make the code changes the issue asks for.'],
          workerResult.turns,
        );
        continue;
      }

      if (params.passFail) {
        const check = await params.passFail({ issue, diff, testOutput: workerResult.testOutput ?? '' }, layaLog);
        await github.removeLabel(issue.number, `genesis:laya-${check.verdict === 'pass' ? 'fail' : 'pass'}`).catch(() => undefined);
        await github.addLabels(issue.number, [`genesis:laya-${check.verdict}`]).catch(() => undefined);
        if (check.verdict === 'fail') {
          rejectRound(assignment.model, 'Laya mechanical check failed', [check.reason], workerResult.turns);
          continue;
        }
      }

      await worktreeManager.push(issue.number);
      if (prNumber === undefined) {
        // A retried issue (after a restart, needs-you or a requeue) keeps its open PR.
        const existing = (await github.listOpenPullRequests()).find((pr) => pr.head === worktree.branch);
        prNumber = existing?.number;
      }
      if (prNumber === undefined) {
        const pr = await github.openPullRequest({
          title: buildPRTitle(issue.title, issue.number, round),
          body: `Fixes #${issue.number}\n\nAutomated by Genesis Engine`,
          head: worktree.branch,
          base: targetBase,
        });
        prNumber = pr.number;
        recordProgress('pr_opened', { pr: prNumber });
      }

      await setStateLabel(github, issue.number, STATE_LABELS.review);

      const reviewVerdict = await judged(
        'reviewer',
        getEffectiveRole(config, 'reviewer', tier).model,
        `Reviewing the diff for #${issue.number} (round ${round})`,
        () => reviewDiff(issue, diff, provider, config, tier, reviewerOpen, workerResult.testOutput ?? ''),
      );
      recordVerdict('reviewer', config.roles.reviewer.model, reviewVerdict.verdict, reviewVerdict.notes, ladderState.rungIndex, followupsOf(reviewVerdict));
      // The latest verdict replaces this judge's open notes and followups.
      reviewerFollowups = followupsOf(reviewVerdict);
      if (reviewVerdict.verdict === 'reject') {
        reviewerOpen = reviewVerdict.notes.length > 0 ? [...reviewVerdict.notes] : ['rejected without a reason'];
        countRound(assignment.model, 'reviewer rejected', prefixNotes('Reviewer', reviewerOpen), workerResult.turns);
        await postRejectionComment('Reviewer rejected the changes', reviewVerdict.notes);
        continue;
      }
      reviewerOpen = [];
      keepFollowups(reviewVerdict);

      // The browser tests take minutes, so they run once the reviewer approves, before the critic.
      // They are Genesis's own step: a 'checks' card on the staff board shows them.
      let uiSession: StaffRecorder | undefined;
      const uiCheck = await runUiCheck(config.tools, diff, worktree.path, {
        onWait: ({ running }) => {
          uiSession ??= startStaff('checks', 'tests', round);
          uiSession?.line('status', `Waiting for a test slot (${running} checks running)`);
        },
        onStart: () => {
          uiSession ??= startStaff('checks', 'tests', round);
          uiSession?.line('status', `Running the browser tests (${config.tools.ui_verify_command}) for round ${round}`);
        },
        onRetry: () => uiSession?.line('status', 'Browser tests failed, retrying once'),
        ticket: issue.number,
      });
      const retriedNote = uiCheck?.retried ? ' (retried)' : '';
      if (uiSession && uiCheck) {
        uiSession.line('test', uiCheck.ok ? `Browser tests passed${retriedNote}` : `Browser tests failed${retriedNote}: ${firstFailure(uiCheck.output)}\n${tail(uiCheck.output, 1500)}`);
        uiSession.end(uiCheck.ok ? 'done' : 'failed', uiCheck.ok ? 'tests passed' : 'tests failed');
      }
      if (uiCheck) {
        // A visible step: the browser tests take minutes and a failure sends the ticket back,
        // which looked like nothing happening (2026-10-08).
        recordProgress('browser_tests', { detail: uiCheck.ok ? `passed${retriedNote}` : `failed${retriedNote}: ${firstFailure(uiCheck.output)}` });
        if (!uiCheck.ok) {
          await github.comment(issue.number, `Browser tests failed (round ${round}), so the change goes back to the worker before the critic:\n${tail(uiCheck.output, 1500)}`).catch(() => undefined);
        }
      }
      if (uiCheck && !uiCheck.ok) {
        rejectRound(
          assignment.model,
          'browser tests failed',
          [`The browser tests (npm run ${config.tools.ui_verify_command}) failed. Fix what fails:\n${tail(uiCheck.output)}`],
          workerResult.turns,
        );
        continue;
      }
      if (uiCheck) workerResult.testOutput = `${workerResult.testOutput ?? ''}\n\nBrowser tests:\n${tail(uiCheck.output)}`;

      await setStateLabel(github, issue.number, STATE_LABELS.critic);
      const criticVerdict = await judged(
        'critic',
        getEffectiveRole(config, 'critic', tier).model,
        `Checking the diff and test results for #${issue.number} (round ${round})`,
        () => critique(issue, diff, workerResult.testOutput ?? '', provider, config, tier, criticOpen),
      );
      recordVerdict('critic', config.tiers[tier]?.critic?.model ?? config.roles.critic.model, criticVerdict.verdict, criticVerdict.notes, ladderState.rungIndex, followupsOf(criticVerdict));
      criticFollowups = followupsOf(criticVerdict);
      if (criticVerdict.verdict === 'reject') {
        criticOpen = criticVerdict.notes.length > 0 ? [...criticVerdict.notes] : ['rejected without a reason'];
        countRound(assignment.model, 'critic rejected', prefixNotes('Critic', criticOpen), workerResult.turns);
        await postRejectionComment('Critic rejected the changes', criticVerdict.notes);
        continue;
      }
      criticOpen = [];
      keepFollowups(criticVerdict);

      // QA checks the approved change in the running app; a fail is a counted round, nothing merges.
      const qaRole = config.roles.qa;
      if (params.qa && qaRole) {
        const qaSession = startStaff('qa', qaRole.model, round);
        qaSession?.line('status', `Checking #${issue.number} in the running app (round ${round})`);
        let qaResult: QaResult | undefined;
        try {
          const ui = isUiChange(diff, config.tools);
          const qaEvidence = ui ? undefined : { verify: workerResult.testOutput ?? '', reviewer: reviewVerdict.notes, critic: criticVerdict.notes };
          qaResult = softenQaFail(await params.qa({ issue, diff, ui, worktree: worktree.path, evidence: qaEvidence, staff: qaSession }), { ui });
          // A UI change with no screenshots, or a mismatch against the reference table, is a fail.
          const evidence = checkQaEvidence(qaResult, { ui });
          if (evidence.length > 0) qaResult = { ...qaResult, verdict: 'fail', notes: [...evidence, ...qaResult.notes.filter((n) => !/^\s*mismatch:/i.test(n))] };
          qaSession?.line('verdict', verdictText(qaResult.verdict === 'pass' ? 'approve' : 'reject', qaResult.notes));
          qaSession?.end(qaResult.verdict === 'pass' ? 'done' : 'failed', qaResult.verdict);
        } catch (error) {
          // QA could not run: go ahead without it, like a plan step that fails.
          failStaff(qaSession, error);
          console.warn(`Issue #${issue.number}: QA failed to run, merging without it: ${errorText(error)}`);
        }
        if (qaResult) {
          recordVerdict('qa', qaRole.model, qaResult.verdict === 'pass' ? 'approve' : 'reject', qaResult.notes, ladderState.rungIndex);
          await comment(
            [
              `QA ${qaResult.verdict === 'pass' ? 'passed' : 'failed'} (round ${round})`,
              ...qaResult.notes.map((n) => `- ${n}`),
              ...(qaResult.files.length > 0 ? ['', 'Files:', ...qaResult.files.map((f) => `- ${f}`)] : []),
            ].join('\n'),
          );
          if (qaResult.verdict === 'fail') {
            const qaNotes = [...qaResult.notes, ...qaResult.files.map((f) => `Screenshot or report: ${f}`)];
            rejectRound(assignment.model, 'QA failed', prefixNotes('QA', qaNotes.length > 0 ? qaNotes : ['failed without a reason']), workerResult.turns);
            continue;
          }
          // An owner-signoff ticket does not merge until the owner approves what QA saw.
          if (issue.labels.includes(OWNER_SIGNOFF_LABEL) && params.reviews) {
            const signoff = params.reviews.signoffState(issue.number);
            if (signoff !== 'approved') {
              if (signoff !== 'waiting') {
                try {
                  const attached = signoffFiles(worktree.path, issue.body ?? '', qaResult.files);
                  if (attached.shots === 0) throw new Error('QA saved no screenshots to attach');
                  params.reviews.create({
                    ticket: issue.number,
                    fromRole: 'qa',
                    fromModel: qaRole.model,
                    title: `Sign-off: #${issue.number} ${issue.title}`,
                    question: `QA passed #${issue.number}. Approve to merge it, or request changes to send it back to the worker.`,
                    files: attached.files,
                    blocking: true,
                  });
                } catch (error) {
                  console.warn(`Issue #${issue.number}: could not file the sign-off request: ${errorText(error)}`);
                  return { outcome: 'error', prNumber, message: `Issue #${issue.number} could not file the sign-off request` };
                }
                recordProgress('review_filed', { round, model: qaRole.model, detail: 'owner sign-off' });
              }
              await clearStateLabels(github, issue.number);
              await setStateLabel(github, issue.number, STATE_LABELS.qa);
              await github.addLabels(issue.number, [SIGNOFF_WAIT_LABEL]);
              await handleNeedsYou(issue, escalationHistory, github, notify, 'owner-signoff', 'runIssue: owner sign-off');
              recordNeedsYou('owner-signoff');
              return { outcome: 'needs_you', prNumber, message: `Issue #${issue.number} waiting for owner sign-off` };
            }
          }
        }
      }

      await setStateLabel(github, issue.number, STATE_LABELS.approved);

      // Both judges approved: from here a conflict with the base is Genesis's to merge,
      // once per approval (a clean merge that still reports a conflict falls through).
      let mergedBase = false;
      let checks: ChecksResult;
      for (;;) {
        checks = await waitForChecks(github, prNumber, {
          pollMs: checkPollMs,
          timeoutMs: checkTimeoutMs,
          shouldStop,
        });
        if (checks !== 'conflict' || mergedBase || !worktreeManager.mergeBase) break;
        mergedBase = true;
        await worktreeManager.commitAll(issue.number, `Genesis: work on #${issue.number} (kept before merging main)`).catch(() => undefined);
        const merge = await worktreeManager.mergeBase(issue.number).catch(
          (error: unknown): BaseMergeResult => ({ status: 'conflict', conflicted: [], regenerated: [], detail: `merge failed: ${errorText(error)}` }),
        );
        if (merge.status === 'conflict') {
          if (conflictRounds >= MAX_CONFLICT_ROUNDS) break; // out of conflict rounds: it counts like before
          // A real conflict: the worker merges, without counting the round on the ladder;
          // the judges then review that round as usual.
          conflictRounds++;
          processNotes = [conflictNote(prNumber, baseBranch, params.localBase === true)];
          await comment(
            `Merging ${baseBranch} into the branch needs the worker (${merge.detail}); conflict round ${conflictRounds} of ${MAX_CONFLICT_ROUNDS}, not counted on the ladder.`,
          );
          continue rounds;
        }
        // Merged cleanly: verify the combined result, then re-check and merge without a new review.
        const verify = await runVerify();
        if (!verify.ok) {
          await comment(`Merged ${baseBranch} into the branch automatically (${merge.detail}), but the verify failed; back to the worker.`);
          rejectRound(
            assignment.model,
            `verify failed after merging ${baseBranch}`,
            [`Genesis merged ${baseBranch} into this branch and the verify (${testCommand ?? 'test'}) now fails. Fix what fails:\n${tail(verify.output)}`],
            workerResult.turns,
          );
          continue rounds;
        }
        await worktreeManager.push(issue.number);
        recordProgress('main_merged', { pr: prNumber, detail: merge.detail });
        await comment(`Merged ${baseBranch} into the branch automatically (${merge.detail}); the verify passed, merging without a new review.`);
      }
      if (checks === 'stopped') {
        return { outcome: 'stopped', prNumber, message: `Issue #${issue.number} stopped while waiting for checks` };
      }
      if (checks !== 'success') {
        if (checks === 'conflict') {
          rejectRound(
            assignment.model,
            `PR #${prNumber} conflicts with ${baseBranch}`,
            [
              conflictNote(prNumber, baseBranch, params.localBase === true),
            ],
            workerResult.turns,
          );
          continue;
        }
        const reason = checks === 'failure' ? 'CI checks failed' : 'CI checks did not finish in time';
        rejectRound(
          assignment.model,
          reason,
          [`${reason} on PR #${prNumber}. Run the test, lint, typecheck and build commands and fix what fails.`],
          workerResult.turns,
        );
        continue;
      }

      await github.mergePullRequest(prNumber, { mergeMethod });
      // The PR says "Fixes #n", so GitHub usually closes the issue on merge;
      // closing it again can fail (422). The merge is what counts.
      await github.closeIssue(issue.number).catch(() => undefined);
      await setStateLabel(github, issue.number, STATE_LABELS.merged);
      recordProgress('merged', { pr: prNumber });
      const splitParent = params.splits?.parentOf(issue.number);
      if (params.splits && splitParent !== undefined) {
        // A visual set closes its parent only once the whole set is in main.
        let closeParent = !setBranch;
        if (setBranch) {
          params.splits.markMerged(splitParent, issue.number);
          if (params.splits.isLastPart(splitParent, issue.number)) {
            closeParent = await shipSet(splitParent, setBranch);
          }
        }
        if (closeParent) await closeFinishedParents(github, params.splits, [splitParent]).catch(() => undefined);
      }
      if (approvedFollowups.length > 0) {
        await comment(['Follow-ups from review', '', ...approvedFollowups.map((f) => `- ${f}`)].join('\n'));
      }

      return { outcome: 'merged', prNumber, message: `Issue #${issue.number} merged as PR #${prNumber}` };
    }

    recordRoundFailed('other', `exceeded ${MAX_ROUNDS} rounds`);
    return { outcome: 'error', prNumber, message: `Issue #${issue.number} exceeded ${MAX_ROUNDS} rounds` };
  } finally {
    try {
      await worktreeManager.remove(issue.number, { force: true });
    } catch {
      // Cleanup is best effort; the branch survives in the main repo either way.
    }
  }
}

/** Final state of a checks wait. `timeout` never counts as a pass. */
export type ChecksResult = 'success' | 'failure' | 'conflict' | 'timeout' | 'stopped';

/**
 * Poll a PR's combined checks until they succeed, fail, time out, or a stop
 * is requested. Pending keeps polling every `pollMs`.
 */
export async function waitForChecks(
  github: GitHubClient,
  prNumber: number,
  options: { pollMs: number; timeoutMs: number; shouldStop?: () => Promise<boolean> },
): Promise<ChecksResult> {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    const checks = await github.getPullRequestChecks(prNumber);
    if (checks.state === 'success') {
      return 'success';
    }
    if (checks.state === 'failure') {
      return 'failure';
    }
    if (checks.conflicted) {
      return 'conflict';
    }
    if (Date.now() >= deadline) {
      return 'timeout';
    }
    if (await options.shouldStop?.()) {
      return 'stopped';
    }
    await new Promise((resolve) => setTimeout(resolve, options.pollMs));
  }
}

/** What a worker is told when its branch conflicts with the base. */
export function conflictNote(prNumber: number | undefined, baseBranch: string, local: boolean): string {
  const merge = local
    ? `Run \`git merge ${baseBranch}\` (the local ${baseBranch} branch, which is ahead of GitHub; do not fetch or merge origin/${baseBranch})`
    : `Run \`git fetch origin ${baseBranch} && git merge origin/${baseBranch}\``;
  return (
    `PR #${prNumber} has merge conflicts with ${baseBranch}, so it cannot be merged. ${merge}, resolve the conflicts keeping both sides' intent, then run the tests. ` +
    'docs/legacy-inventory.md is generated: take either side, then rebuild it with `npm run inventory:legacy`; do not merge it by hand.'
  );
}

async function setStateLabel(github: GitHubClient, issueNumber: number, label: string): Promise<void> {
  for (const other of Object.values(STATE_LABELS)) {
    if (other !== label) {
      await github.removeLabel(issueNumber, other);
    }
  }
  await github.addLabels(issueNumber, [label]);
}

/** Parent labels that matter for the process and so carry to every split part. */
const PROCESS_LABELS = ['owner-signoff', 'greybox', 'visual-client'];

/** The parent body's sections, split on `## ` headings; text before the first heading has an empty heading. */
function bodySections(body: string): { heading: string; text: string }[] {
  const sections: { heading: string; text: string }[] = [];
  for (const chunk of body.split(/^(?=## )/m)) {
    const heading = chunk.match(/^## ([^\n]*)/)?.[1].trim() ?? '';
    sections.push({ heading, text: chunk.trim() });
  }
  return sections.filter((s) => s.text);
}

/** The parent's sections except Build and Acceptance criteria, verbatim, with `## ` demoted to `### `. */
function parentSections(body: string): string {
  return bodySections(body)
    .filter((s) => !/^(build|acceptance criteria)\b/i.test(s.heading))
    .map((s) => (s.heading ? `#${s.text}` : s.text))
    .join('\n\n');
}

/** Path-like tokens (backticked or bare, with a slash or a file extension) in the parent's Build section. */
function namedPaths(body: string): string[] {
  const build = bodySections(body).find((s) => /^build\b/i.test(s.heading))?.text ?? '';
  const found = build.match(/[\w.*-]+(?:\/[\w.*-]+)+|[\w-]+\.(?:png|svg|ts|tsx|js|json|md|html|css)\b/g) ?? [];
  return [...new Set(found)];
}

/**
 * File the plan reviewer's child tickets (each after the first depends on the one before),
 * then park the parent with a comment linking them. Returns the child numbers.
 */
async function splitTicket(github: GitHubClient, issue: GitHubIssue, children: SplitChild[], splits?: SplitStore): Promise<number[]> {
  const inherited = parentSections(issue.body);
  const missingPaths = namedPaths(issue.body).filter((p) => !inherited.includes(p));
  const labels = ['ceo:proposed', ...issue.labels.filter((l) => PROCESS_LABELS.includes(l))];
  const filed: number[] = [];
  for (const [index, child] of children.entries()) {
    const lines = [
      '## Why',
      `Part ${index + 1} of ${children.length} of #${issue.number} "${issue.title}", split because it is too big for one worker round.`,
      '',
      `## From the parent ticket #${issue.number}`,
      inherited,
      '',
    ];
    if (missingPaths.length > 0) lines.push('### Files the parent names', ...missingPaths.map((p) => `- \`${p}\``), '');
    lines.push(
      '## Build',
      `- ${child.title}`,
      '',
      '## Acceptance criteria',
      ...child.acceptance.map((a) => `- ${a}`),
    );
    if (index > 0) lines.push('', `Depends on #${filed[index - 1]}`);
    const created = await github.createIssue({ title: child.title, body: lines.join('\n'), labels });
    filed.push(created.number);
  }
  splits?.record(issue.number, filed);
  // Parts of owner-visible work go live together, never one by one.
  if (labels.some((l) => l === 'owner-signoff' || l === 'visual-client')) splits?.markSet(issue.number);
  await clearStateLabels(github, issue.number);
  await github.addLabels(issue.number, ['genesis:parked', 'needs-you']);
  await github.comment(
    issue.number,
    `The plan reviewer found this ticket too big for one worker round, so it is split and parked:\n${children.map((c, i) => `- #${filed[i]} ${c.title}`).join('\n')}`,
  );
  return filed;
}

const OWNER_SIGNOFF_LABEL = 'owner-signoff';
const SIGNOFF_WAIT_LABEL = 'genesis:signoff-wait';

/** The QA screenshots and the reference picture the ticket names (docs/...png), as review request files. */
function signoffFiles(worktreePath: string, body: string, shots: string[]): { files: { name: string; data: Buffer }[]; shots: number } {
  const read = (path: string, name: string): { name: string; data: Buffer } | undefined => {
    const safe = safeReviewFileName(name);
    if (!safe || !reviewFileType(safe)) return undefined;
    try {
      const full = resolve(worktreePath, path);
      if (!existsSync(full)) return undefined;
      const data = readFileSync(full);
      return data.length > REVIEW_MAX_FILE_BYTES ? undefined : { name: safe, data };
    } catch {
      return undefined;
    }
  };
  const referencePath = /docs\/[\w./-]+\.png/.exec(body)?.[0];
  const reference = referencePath ? read(referencePath, `reference-${referencePath.split('/').pop()}`) : undefined;
  const seen = new Set<string>(reference ? [reference.name] : []);
  const files: { name: string; data: Buffer }[] = [];
  for (const shot of shots) {
    const file = read(shot, shot.replace(/\\/g, '/').split('/').pop() ?? '');
    if (file && !seen.has(file.name)) {
      seen.add(file.name);
      files.push(file);
    }
  }
  // Screenshots are trimmed first so the reference picture always fits.
  const kept = files.slice(0, REVIEW_MAX_FILES - (reference ? 1 : 0));
  return { files: reference ? [...kept, reference] : kept, shots: kept.length };
}

async function clearStateLabels(github: GitHubClient, issueNumber: number): Promise<void> {
  for (const label of Object.values(STATE_LABELS)) {
    await github.removeLabel(issueNumber, label);
  }
}

/** How a worker round's staff session ends, by the round's outcome. */
function workerStaffEnd(result: WorkerResult): Parameters<StaffRecorder['end']> {
  switch (result.outcome) {
    case 'done':
      return ['done', 'tests passed'];
    case 'turn_limit':
      return ['failed', 'turn limit'];
    case 'stopped':
      return ['stopped', 'stopped'];
    default:
      return ['failed', 'error'];
  }
}

function prefixNotes(who: string, notes: string[]): string[] {
  return notes.map((note) => `${who}: ${note}`);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Why the ladder ran out, read from how the last rung's last round failed. */
function ladderExhaustedReason(history: EscalationHistory): NeedsYouReason {
  const last = history.attempts[history.attempts.length - 1]?.reason ?? '';
  if (/turns without passing/.test(last)) return 'limit-hit';
  if (/^CI checks|verify failed/.test(last)) return 'check-failed-3x';
  if (/rejected/.test(last)) return 'plan-rejected';
  return 'ladder-exhausted';
}

/** Record one failed round, merging consecutive rounds on the same model. */
function recordAttempt(history: EscalationHistory, model: string, reason: string, notes?: string[]): void {
  const lastAttempt = history.attempts[history.attempts.length - 1];
  if (lastAttempt && lastAttempt.model === model) {
    lastAttempt.rounds += 1;
    lastAttempt.reason = reason;
    if (notes) {
      lastAttempt.notes = [...(lastAttempt.notes ?? []), ...notes];
    }
  } else {
    history.attempts.push({ model, rounds: 1, reason, ...(notes ? { notes } : {}) });
  }
}

/** Tracked files in the worktree, for the planner; empty when git is unavailable (tests). */
function listFiles(cwd: string): string[] {
  try {
    return execFileSync('git', ['ls-files'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)
      .filter((f) => f !== '');
  } catch {
    return [];
  }
}

/** Files a unified diff touches (the b/ side of each `diff --git` header). */
export function changedFiles(diff: string): string[] {
  return [...diff.matchAll(/^diff --git a\/\S+ b\/(\S+)/gm)].map((m) => m[1]!);
}

/** Whether the diff touches a UI path (`tools.ui_paths`): QA then checks it in the browser. */
export function isUiChange(diff: string, tools: ToolsConfig): boolean {
  const paths = tools.ui_paths ?? [];
  return changedFiles(diff).some((f) => paths.some((p) => f.startsWith(p)));
}

/** Run the browser tests when the change touches a UI path; null when they do not apply. */
export async function runUiCheck(
  tools: ToolsConfig,
  diff: string,
  worktree: string,
  hooks: { onWait?: (state: { running: number }) => void; onStart?: () => void; onRetry?: () => void; ticket?: number } = {},
): Promise<{ ok: boolean; output: string; retried?: true } | null> {
  const command = tools.ui_verify_command;
  const paths = tools.ui_paths ?? [];
  if (!command || !changedFiles(diff).some((f) => paths.some((p) => f.startsWith(p)))) return null;
  const attempt = async (): Promise<{ ok: boolean; output: string }> => {
    try {
      return {
        ok: true,
        // Each attempt takes its own check slot.
        output: await withCheckSlot(
          () => executeToolAsync({ name: 'run_command', input: { command } }, worktree, verifyToolsConfig(tools, command)),
          hooks.onWait,
          hooks.onStart,
          hooks.ticket,
        ),
      };
    } catch (error) {
      return { ok: false, output: error instanceof ToolError ? error.message : String(error) };
    }
  };
  const first = await attempt();
  if (first.ok) return first;
  // Under load a slow test can fail for code the worker never touched: run it once more.
  hooks.onRetry?.();
  return { ...(await attempt()), retried: true };
}

/** The last part of long command output, where test failures are reported. */
function tail(text: string, max = 6000): string {
  return text.length > max ? `...${text.slice(-max)}` : text;
}

/** The first failing test named in a test run's output, for a one-line note (or a short tail). */
export function firstFailure(output: string): string {
  // eslint-disable-next-line no-control-regex -- strips terminal colour codes
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '');
  const line = plain.split('\n').find((l) => /(^|\s)(✘|×|FAIL|\d+\) \[)/.test(l) && l.trim().length > 4);
  return (line ?? plain.trim().split('\n').slice(-1)[0] ?? 'no output').trim().slice(0, 200);
}
