/**
 * Composition of the RunLoop and all its dependencies from config and env.
 * Every dependency is injectable for testing with fakes.
 */

import { LocalBoard, boardDbPath } from '../board/index.js';
import { ChatStore } from '../ceo/chat.js';
import { createLunchController, lunchBusy } from './lunch.js';
import { lunchSettings } from '../lunch/index.js';
import { readCommit, readViewCommit } from '../serve/build-info.js';
import { StaffLog } from '../staff/index.js';
import { ReviewStore } from '../review/index.js';
import { ticketLine } from '../board/owner.js';
import { setCheckSlotReporter, setParallelChecks } from '../tools/check-slots.js';
import { createFlightSchedule, snapshotFailedAlert, type FlightSchedule } from '../board/flight.js';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseDependencies } from '../dispatcher/queue.js';
import type { GenesisConfig } from '../config/types.js';
import { OctokitGitHubClient } from '../github/octokit.js';
import { FakeGitHub } from '../github/fake.js';
import type { GitHubClient } from '../github/types.js';
import { FactoryStore } from '../factory/store.js';
import { UsagePoller } from '../usage/poller.js';
import type { UsageLimitsState } from '../usage/limits.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { StatusLineFileSource } from '../usage/readings.js';
import { EventLog } from '../events/index.js';
import { SavingsRecorder, SavingsStore } from '../savings/index.js';
import { openLedger } from '../savings/ledger.js';
import { ConsoleNotifier, type Notifier } from '../notify/index.js';
import { isDraining } from './drain.js';
import { RunLoop, type CanStartNewIssueFn, type IsClaudePausedFn, FakeIssueRunner, type IssueRunner } from './loop.js';
import { SplitStore } from '../runner/splits.js';
import { chooseWorker, createRealIssueRunner, RoutingProvider } from './realRunner.js';
import { Approvals, ApprovalPolicy, ApprovalStore, DEFAULT_APPROVALS } from '../approvals/index.js';
import { TokenLedger } from '../caps/token-ledger.js';
import { WorktreeManager, branchChangedFiles } from '../git/worktrees.js';
import { createClaudeBackends } from '../providers/registry.js';
import { factoryHealthLines } from '../ceo/factory-stats.js';
import { PendingTracker, pendingChangeLines } from '../pending/index.js';
import { ChiefEngineer, chiefEngineerConfig } from '../chief-engineer/index.js';
import { createChiefEngineerActions, knownFixes } from '../chief-engineer/actions.js';
import { createChiefEngineerSchedule, type ChiefEngineerSchedule } from '../chief-engineer/schedule.js';
import { buildSnapshot } from '../chief-engineer/snapshot.js';
import type { GitHubIssue } from '../github/types.js';
import type { PollerEvent } from '../usage/poller.js';
import { ProposalStore } from '../ceo/index.js';
import { createCeoSchedule, type CeoSchedule } from '../ceo/schedule.js';
import { auditConfig, runAudit } from '../audit/index.js';
import { createAuditSchedule, type AuditSchedule } from '../audit/schedule.js';
import { createForeman, foremanConfig, INCIDENT_LABEL } from '../foreman/index.js';
import { FailureLog } from '../foreman/failures.js';
import { findWorktreeHolders, listProcesses, stopHolders } from '../foreman/holders.js';
import { STATE_LABELS } from '../runner/issueRunner.js';
import { GreyboxSignoffStore, greyboxIssueFilter } from '../greybox/index.js';
import { NEEDS_YOU_LABEL } from './loop.js';
import { checkHealth } from '../providers/headroom.js';
import { headroomGateFromConfig } from '../providers/headroom-gate.js';

const execFileAsync = promisify(execFile);

/** Subjects of the last merged commits on the current branch (the PR titles, for squash merges). */
async function recentMergedTitles(repoRoot: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('git', ['log', '-n', '20', '--format=%s'], { cwd: repoRoot });
    return stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export interface BuildRunLoopOptions {
  config: GenesisConfig;
  factoryId: string;
  stateDir: string;
  useRealGitHub: boolean;
  /** GitHub owner for the repo. Only used if useRealGitHub is true. */
  githubOwner?: string;
  /** GitHub repo name. Only used if useRealGitHub is true. */
  githubRepo?: string;
  /** Optional notifier implementation (defaults to ConsoleNotifier). */
  notifier?: Notifier;
  /** Optional logger for factory store. */
  logger?: { warn: (message: string) => void };
  /** Main repo checkout worktrees branch from (real runs). Defaults to the current directory. */
  repoRoot?: string;
  /** Only issues passing this filter are picked. */
  issueFilter?: (issue: GitHubIssue) => boolean;
  /** Issue runner override (tests). Real GitHub runs use the real runner; fake GitHub uses a fake. */
  runner?: IssueRunner;
  /** Headroom health probe override (tests). Real GitHub runs probe compression.proxy; fake runs skip it. */
  healthCheck?: () => Promise<boolean>;
  /** Also record every event, with its time, to this JSONL file for `genesis serve --replay`. */
  recordTo?: string;
  /** Config file the run loaded; live Laya triage switches back to shadow there on drift. */
  configPath?: string;
  /** Laya shadow database the run uses. */
  shadowDbPath?: string;
}

export interface BuildRunLoopResult {
  runLoop: RunLoop;
  poller: UsagePoller;
  eventLog: EventLog;
  notifier: Notifier;
  factoryStore: FactoryStore;
  /** The Chief Engineer's schedule; start it with the loop. Absent on fake GitHub. */
  chiefEngineer?: ChiefEngineerSchedule;
  /** The CEO's schedule; start it with the loop. Absent on fake GitHub. */
  ceo?: CeoSchedule;
  /** The auditor and performance review schedule; start it with the loop. Absent on fake GitHub. */
  audit?: AuditSchedule;
  /** The Foreman's checks on every ticket in progress; start it with the loop. Absent without a staff board. */
  foreman?: AuditSchedule;
  /** The local board, when `tracker: local`. */
  board?: LocalBoard;
  /** The plane's schedule; start it with the loop (local tracker only). */
  flights?: FlightSchedule;
  cleanup: () => Promise<void>;
}

/** How long a claimed ticket may go without a heartbeat before it is released (ms). */
export function claimTimeoutMs(config: GenesisConfig): number {
  return (config.board?.claim_timeout_minutes ?? 15) * 60_000;
}

/** How long a ticket stays in GitHub sync before it is archived (ms). */
export function archiveAfterMs(config: GenesisConfig): number {
  return (config.board?.archive_after_minutes ?? 120) * 60_000;
}

/**
 * Build and wire the RunLoop with all real components: GitHub, FactoryStore,
 * UsagePoller, EventLog, and Notifier. All dependencies are injectable for
 * testing with fakes.
 */
export async function buildRunLoop(options: BuildRunLoopOptions): Promise<BuildRunLoopResult> {
  const {
    config,
    factoryId,
    stateDir,
    useRealGitHub,
    githubOwner = process.env.GITHUB_OWNER || 'vdbergs',
    githubRepo = process.env.GITHUB_REPO || 'genesis-engine',
    notifier: injectedNotifier,
    logger,
    repoRoot = process.cwd(),
    issueFilter,
    healthCheck: injectedHealthCheck,
    runner: injectedRunner,
    recordTo,
  } = options;

  // Tickets and pull requests: the local board (local-first; GitHub is the flight's backup)
  // or GitHub itself.
  const local = useRealGitHub && config.tracker === 'local';
  // Full checks share this PC: at most tools.max_parallel_checks run at once (default 3).
  setParallelChecks(config.tools.max_parallel_checks);
  const board = local ? new LocalBoard({ dbPath: boardDbPath(stateDir), repoRoot }) : undefined;
  if (board) board.branchFiles = (number) => branchChangedFiles(repoRoot, number);
  const pending = board
    ? new PendingTracker({ repoRoot, labelsOf: (ticket) => board.get(ticket)?.labels ?? [], minIntervalMs: 5000 })
    : undefined;
  void pending?.start();
  const github: GitHubClient = board
    ? board
    : useRealGitHub
      ? new OctokitGitHubClient({
          owner: githubOwner,
          repo: githubRepo,
        })
      : new FakeGitHub();
  // The staff board's log, beside the tickets. This process holds the run lock, so any
  // session still 'working' was left by a Genesis that died: mark it stopped.
  const staff = board ? new StaffLog({ db: board.database }) : undefined;
  staff?.markAbandoned();

  // Factory store for canStartNewIssue checks
  const factoryStore = new FactoryStore({
    stateDir,
    logger,
  });

  // Wrap factory store methods to log open/close events
  const originalOpen = factoryStore.open.bind(factoryStore);
  const originalClose = factoryStore.close.bind(factoryStore);
  const originalOpenAll = factoryStore.openAll.bind(factoryStore);
  const originalCloseAll = factoryStore.closeAll.bind(factoryStore);

  factoryStore.open = async (id: string) => {
    const wasOpen = factoryStore.isOpen(id);
    await originalOpen(id);
    if (!wasOpen) {
      eventLog.record({
        kind: 'factory_open_close',
        factory: factoryId,
        event: 'open',
        timestamp: Date.now(),
      });
    }
  };

  factoryStore.close = async (id: string, reason: string, closedBy?: string) => {
    const wasOpen = factoryStore.isOpen(id);
    await originalClose(id, reason, closedBy);
    if (wasOpen) {
      eventLog.record({
        kind: 'factory_open_close',
        factory: factoryId,
        event: 'close',
        timestamp: Date.now(),
      });
    }
  };

  factoryStore.openAll = async () => {
    await originalOpenAll();
    eventLog.record({
      kind: 'factory_open_close',
      factory: factoryId,
      event: 'open',
      timestamp: Date.now(),
    });
  };

  factoryStore.closeAll = async (reason: string, closedBy?: string) => {
    await originalCloseAll(reason, closedBy);
    eventLog.record({
      kind: 'factory_open_close',
      factory: factoryId,
      event: 'close',
      timestamp: Date.now(),
    });
  };

  // Event log
  const eventLog = new EventLog({
    stateDir,
    recordTo,
  });

  // Notifier
  const notifier = injectedNotifier ?? new ConsoleNotifier();

  // The town draws the check slots: bays taken and tickets queued for one.
  setCheckSlotReporter((r) => eventLog.record({ kind: 'check_slot', ...r, timestamp: Date.now() }));

  // Usage poller with StatusLineFileSource
  const statusLineFile = process.env.GENESIS_USAGE_FILE || join(stateDir, 'usage.json');
  const usageReadingsSource = new StatusLineFileSource({
    filePath: statusLineFile,
  });

  // The limits state is kept in .state so a raised limit survives a restart within the same week.
  const usageStateFile = join(stateDir, 'usage-limits.json');
  let initialUsageState: UsageLimitsState | undefined;
  try {
    const parsed = JSON.parse(readFileSync(usageStateFile, 'utf8')) as UsageLimitsState | null;
    const usable =
      parsed !== null &&
      typeof parsed === 'object' &&
      typeof parsed.weeklyLimit === 'number' &&
      Array.isArray(parsed.weeklyAlertsSentThisWeek);
    initialUsageState = usable ? parsed : undefined;
  } catch {
    initialUsageState = undefined;
  }
  const poller = new UsagePoller({
    source: usageReadingsSource,
    config: config.usage,
    initialState: initialUsageState,
    onState: (state) => {
      try {
        mkdirSync(stateDir, { recursive: true });
        writeFileSync(usageStateFile, JSON.stringify(state));
      } catch {
        // Persisting is best effort; the poller keeps working from memory.
      }
    },
  });

  // Track the latest pause state: updated by poller events
  const claudePauseState = {
    pausedByFiveHour: false,
    pausedByWeekly: false,
  };

  // Subscribe to poller events: emit to notifier, log to event log, and track pause state
  poller.listen((event: PollerEvent) => {
    handlePollerEvent(event, eventLog, notifier, factoryId, claudePauseState);
  });

  // Every model call is recorded here; `genesis serve` reads the same file for /api/headroom/savings.
  // Cloud calls with Headroom counts also get a ledger row, for `genesis headroom savings`.
  const savings = new SavingsRecorder(new SavingsStore({ stateDir }), openLedger());
  const gate = headroomGateFromConfig(config.compression, eventLog);

  // Predicates for the RunLoop
  const canStartNewIssue: CanStartNewIssueFn = (id: string) => factoryStore.canStartNewIssue(id);
  const isClaudePaused: IsClaudePausedFn = () =>
    claudePauseState.pausedByFiveHour || claudePauseState.pausedByWeekly;

  // A drain request in the state dir stops all new work; read fresh on every call.
  const draining = () => isDraining(stateDir);

  // Issues the Chief Engineer is fixing in a worktree; the loop leaves them alone meanwhile.
  const fixing = new Set<number>();
  // Last progress per running issue, written by the runner and read by the Chief Engineer.
  const activity = new Map<number, number>();
  // Setup and check failures the runner reports and the Foreman acts on.
  const failures = new FailureLog();
  const workingStages = new Set<string>(Object.values(STATE_LABELS).filter((label) => label !== STATE_LABELS.merged));
  // Put a ticket back on the line: its stage labels are cleared and a failure cooldown ends.
  const requeueTicket = async (issue: number): Promise<void> => {
    if (runLoop.inFlight().some((run) => run.issue === issue)) throw new Error(`issue #${issue} is being worked by the run loop; not requeueing it`);
    for (const label of workingStages) await github.removeLabel(issue, label);
    board?.clearCooldown(issue);
  };
  // Painterly and final-art work waits for the greybox sign-off, then runs one at a time.
  const greybox = new GreyboxSignoffStore({ stateDir });
  const splits = new SplitStore(stateDir);
  const greyboxGate: ((issue: GitHubIssue) => boolean) | undefined = board
    ? greyboxIssueFilter(board, (): Array<{ issue: number }> => runLoop.inFlight(), greybox)
    : undefined;

  // Build the RunLoop
  const runLoop = new RunLoop({
    factoryId,
    github,
    runner:
      injectedRunner ??
      (useRealGitHub
        ? createRealIssueRunner({
            failures,
            config,
            github,
            notifier,
            factoryId,
            repoRoot,
            shouldPause: isClaudePaused,
            eventLog,
            activity,
            splits,
            savePlannedFiles: board
              ? (number, paths, planSteps) => {
                  board.setPlannedFiles(number, paths);
                  board.setTicketMeta(number, { planSteps });
                }
              : undefined,
            checkOverlap:
              board && (config.scheduler?.serialise_overlaps ?? true)
                ? (number) => {
                    try {
                      const blocker = board.overlappingClaim(number);
                      if (!blocker) return undefined;
                      board.holdTicket(number, blocker.number);
                      board.releaseClaimRow(number);
                      eventLog.record({ kind: 'ticket_held', factory: factoryId, ticket: number, blocker: blocker.number, timestamp: Date.now() });
                      return blocker.number;
                    } catch (error) {
                      console.error(`Could not check issue #${number} for overlapping claims:`, error);
                      return undefined;
                    }
                  }
                : undefined,
            staff,
            reviews: board ? new ReviewStore({ board, dir: join(stateDir, 'reviews') }) : undefined,
            savings,
            gate,
            localWorktrees: local,
            configPath: options.configPath,
            shadowDbPath: options.shadowDbPath,
          })
        : new FakeIssueRunner('success')),
    splits,
    canStartNewIssue,
    isClaudePaused,
    isDraining: draining,
    maxDrainMs: lunchSettings(config).max_drain_minutes * 60_000,
    maxConcurrent: config.caps?.max_concurrent_claude_sessions ?? 1,
    issueFilter: (issue) =>
      !fixing.has(issue.number) && (issueFilter?.(issue) ?? true) && (greyboxGate?.(issue) ?? true),
    eventLog,
    claims: board,
    serialiseOverlaps: config.scheduler?.serialise_overlaps ?? true,
    claimTimeoutMs: claimTimeoutMs(config),
    archiveAfterMs: archiveAfterMs(config),
    lastActivity: (number) => activity.get(number),
    healthCheck: injectedHealthCheck ?? (useRealGitHub ? () => checkHealth(config.compression.proxy) : undefined),
  });

  // Chief Engineer: unblocks PRs, QA, CI and agents alongside the loop (real runs only)
  let chiefEngineer: ChiefEngineerSchedule | undefined;
  let ceo: CeoSchedule | undefined;
  let audit: AuditSchedule | undefined;
  if (useRealGitHub) {
    const provider = new RoutingProvider(config, createClaudeBackends(config), savings, gate);
    const role = config.roles.chief_engineer;
    const engineer = new ChiefEngineer({
      factory: factoryId,
      repoRoot,
      gate: new Approvals({
        policy: new ApprovalPolicy(config.approvals ?? DEFAULT_APPROVALS, config.tools.allowed_commands),
        store: new ApprovalStore({ stateDir }),
        events: eventLog,
        onRequested: (request) =>
          notifier.send({
            type: 'approval_needed',
            factory: factoryId,
            requestId: request.id,
            requestedBy: request.requestedBy,
            summary: request.summary,
            why: request.why,
          }),
      }),
      actions: createChiefEngineerActions({
        github,
        notifier,
        factoryId,
        local,
        workspace: new WorktreeManager({ repoRoot, worktreesDir: join(repoRoot, '.genesis', 'worktrees'), local }),
        worker: chooseWorker(config, gate, stateDir),
        provider,
        role,
        testCommand: config.tools.verify_command ?? 'test',
        isActive: (issue) => runLoop.inFlight().some((run) => run.issue === issue),
        reserved: fixing,
        driftRequeues: board,
      }),
      provider,
      role,
      knownFixes: (issue) =>
        knownFixes(issue, {
          // A ticket the run loop has in flight may have a live worker: its processes are not leftovers.
          stopHolders: async (number) => {
            if (runLoop.inFlight().some((run) => run.issue === number)) throw new Error(`issue #${number} is being worked by the run loop; not stopping its processes`);
            return stopHolders(await findWorktreeHolders(number, listProcesses)).length;
          },
          requeue: requeueTicket,
        }),
      ledger: new TokenLedger(),
      config: chiefEngineerConfig(config),
      onDriftRequeue: (pr) =>
        eventLog.record({ kind: 'drift_requeue', factory: factoryId, pr: pr.number, issue: pr.issue, timestamp: Date.now() }),
      onDecision: (record) => {
        if (record.item.kind !== 'ci_red' || record.outcome === 'skipped') return;
        eventLog.record({
          kind: 'ci_red',
          factory: factoryId,
          pr: record.item.pr.number,
          issue: record.item.pr.issue,
          cause: record.item.pr.ciCause ?? 'other',
          timestamp: record.at,
        });
      },
    });
    chiefEngineer = createChiefEngineerSchedule({
      engineer,
      snapshot: () => buildSnapshot({ github, inFlight: () => runLoop.inFlight(), activity, local, driftRequeues: board }),
      isDraining: draining,
    });

    // CEO: plans automatically when the queue runs low (real runs only)
    const ceoReviews = board ? new ReviewStore({ board, dir: join(stateDir, 'reviews') }) : undefined;
    const proposalStore = new ProposalStore({ stateDir, onResolved: (id) => ceoReviews?.archiveProposal(id) });
    // Lunch breaks: the CEO restarts Genesis on its own when decideLunch says so (local board only).
    const lunch =
      board && pending
        ? createLunchController({
            deps: {
              stateDir,
              factory: factoryId,
              chat: new ChatStore({ stateDir }),
              events: eventLog,
              notifier,
              reviews: ceoReviews,
              provider,
              config,
              titleOf: (ticket) => board.get(ticket)?.title,
              commit: () => readCommit(),
              viewCommit: () => readViewCommit(),
            },
            config,
            pending,
            busy: () => lunchBusy(board.list('issue'), board.flights(5)),
          })
        : undefined;
    // Reuse the provider instance created for the Chief Engineer
    ceo = createCeoSchedule({
      lunch,
      getState: async () => {
        const allIssues = await github.listOpenIssues();
        const needsYouIssues = allIssues.filter((issue) =>
          issue.labels.includes(NEEDS_YOU_LABEL),
        );
        const openNumbers = new Set(allIssues.map((issue) => issue.number));
        // Same rule as the dispatcher: an issue waits while a "Depends on #N" issue is open.
        const availableIssues = allIssues.filter(
          (issue) =>
            !issue.labels.includes(NEEDS_YOU_LABEL) &&
            !parseDependencies(issue.body).some((dep) => openNumbers.has(dep)),
        );
        const pendingProposals = proposalStore.list().filter((p) => p.status === 'proposed');
        return {
          queue: {
            availableCount: availableIssues.length,
            pendingProposalCount: pendingProposals.length,
          },
          context: {
            roadmap: await readFile(join(repoRoot, 'docs', 'roadmap.md'), 'utf8').catch(() => ''),
            openIssueTitles: allIssues.map((issue) => issue.title),
            openTickets: allIssues.map((issue) => ticketLine(issue)),
            mergedPrTitles: await recentMergedTitles(repoRoot),
            needsYou: needsYouIssues.map((issue) => `#${issue.number}: ${issue.title}`),
            doneTitles: board?.doneTitles() ?? [],
            factoryHealth: factoryHealthLines(eventLog, Date.now()),
            pendingChanges: pending ? pendingChangeLines(await pending.refresh()) : [],
          },
        };
      },
      provider,
      config,
      github,
      store: proposalStore,
      reviews: ceoReviews,
      greybox,
      notifier,
      factoryId,
      isPaused: isClaudePaused,
      log: console.log,
      isDraining: draining,
      events: eventLog,
    });

    // Auditor and performance review: every audit.interval_minutes, findings become CEO proposals
    audit = createAuditSchedule({
      runAudit: (since) =>
        runAudit({
          config,
          provider,
          store: proposalStore,
          stateDir,
          factoryId,
          eventLog,
          staff,
          openIssueTitles: async () => (await github.listOpenIssues()).map((issue) => issue.title),
          doneTitles: () => board?.doneTitles() ?? [],
          greybox,
          since,
        }),
      intervalMs: auditConfig(config).interval_minutes * 60_000,
      isPaused: isClaudePaused,
      isDraining: draining,
    });
  }

  // The Foreman: every foreman.interval_minutes, what each ticket in progress is doing and whether it is stuck.
  const foremanSettings = foremanConfig(config);
  const foreman = staff
    ? (() => {
        const checker = createForeman({
          staff,
          activeTickets: async () =>
            (await github.listOpenIssues())
              .filter((issue) => issue.labels.some((label) => workingStages.has(label)))
              .map((issue) => ({ number: issue.number, title: issue.title })),
          coolingTickets: async () => {
            if (!board) return [];
            const open = new Map((await github.listOpenIssues()).map((issue) => [issue.number, issue.title]));
            return board.cooldowns().flatMap((c) => (open.has(c.number) ? [{ number: c.number, title: open.get(c.number)!, until: c.until }] : []));
          },
          // Stage labels are what puts a ticket on the line, so clearing them requeues it.
          clearStageLabels: async (issue) => {
            for (const label of workingStages) await github.removeLabel(issue, label);
          },
          setupFailures: async () => failures.takeSetups(),
          checkFailures: async () => failures.checkFailures(),
          requeue: requeueTicket,
          openIncident: async (title, body) => {
            await github.createIssue({ title, body, labels: [INCIDENT_LABEL], incident: true });
          },
          holders: { list: listProcesses },
          events: eventLog,
          factory: factoryId,
          notifier,
          config: foremanSettings,
        });
        return createAuditSchedule({
          runAudit: async () => {
            await checker.check();
          },
          intervalMs: foremanSettings.interval_minutes * 60_000,
          // No isDraining: a lunch break is when a quiet board most needs explaining.
          log: (line) => console.log(line.replace(/^Audit/, 'Foreman')),
        });
      })()
    : undefined;

  // The plane: every flight.minutes the warehouse (merged locally) flies to GitHub.
  const flights =
    board && config.flight
      ? createFlightSchedule({
          board,
          repoRoot,
          minutes: config.flight.minutes,
          remote: config.flight.remote,
          branch: config.flight.branch,
          verifyCommand: config.flight.verify_command,
          verifyTimeoutMs: config.tools.verify_timeout_ms,
          staff,
          onSkip: () => {
            eventLog.record({ kind: 'flight', factory: factoryId, flight: 0, status: 'skipped', items: [], message: 'Nothing to ship', timestamp: Date.now() });
          },
          snapshotDir: join(stateDir, 'snapshots'),
          snapshotKeep: config.flight.snapshot_keep,
          onSnapshotFailed: snapshotFailedAlert(notifier, factoryId),
          onFlight: (flight) => {
            eventLog.record({
              kind: 'flight',
              factory: factoryId,
              flight: flight.id,
              status: flight.status === 'boarding' ? 'grounded' : flight.status,
              items: flight.items,
              ...(flight.commit ? { commit: flight.commit } : {}),
              message: flight.message,
              timestamp: Date.now(),
            });
            if (flight.status === 'grounded') {
              void notifier
                .send({ type: 'needs_you', factory: factoryId, summary: `Flight ${flight.id} grounded. ${flight.message.split('\n')[0]}`, reason: 'flight-grounded' })
                .catch(() => undefined);
            }
          },
        })
      : undefined;

  // Cleanup: stop poller, flush event log
  const cleanup = async () => {
    flights?.stop();
    poller.stop();
    await chiefEngineer?.stop();
    await ceo?.stop();
    await audit?.stop();
    await foreman?.stop();
    await runLoop.stop();
    // Event log writes synchronously, so no explicit flush needed
  };

  return {
    runLoop,
    poller,
    eventLog,
    notifier,
    factoryStore,
    chiefEngineer,
    ceo,
    audit,
    foreman,
    board,
    flights,
    cleanup,
  };
}

/**
 * Handle poller events: emit notifications, log events, and track pause state.
 * Pause state is tracked separately from factory open/closed state.
 */
function handlePollerEvent(
  event: PollerEvent,
  eventLog: EventLog,
  notifier: Notifier,
  factoryId: string,
  pauseState: { pausedByFiveHour: boolean; pausedByWeekly: boolean },
): void {
  // Emit notifications and update pause state
  switch (event.type) {
    case 'alert':
      // Usage alert (at 30%, 40%, 45%)
      eventLog.record({
        kind: 'poller_alert',
        factory: factoryId,
        eventType: 'alert',
        fraction: event.fraction,
        message: event.message,
        timestamp: Date.now(),
      });
      notifier.send({
        type: 'usage_alert',
        day: new Date().toLocaleDateString('en-US', { weekday: 'long' }),
        percent: Math.round(event.fraction * 100),
      });
      break;

    case 'weekly_limit_reached':
      // Weekly limit reached: ask to raise or stay paused
      pauseState.pausedByWeekly = true;
      eventLog.record({
        kind: 'poller_alert',
        factory: factoryId,
        eventType: 'weekly_limit',
        fraction: 1.0,
        message: 'Weekly limit reached',
        timestamp: Date.now(),
      });
      notifier.send({
        type: 'limit_reached',
        percent: 100,
        options: [60, 70, 80, 90, 99],
      });
      break;

    case 'five_hour_pause':
      // 5-hour window limit reached: pause Claude work for the rest of the 5-hour window
      pauseState.pausedByFiveHour = true;
      eventLog.record({
        kind: 'poller_alert',
        factory: factoryId,
        eventType: 'five_hour_pause',
        fraction: 0.8,
        message: '5-hour pause triggered',
        timestamp: Date.now(),
      });
      notifier.send({
        type: 'five_hour_pause',
        resetsAt: Date.now() + 5 * 60 * 60 * 1000, // Approximate reset time
      });
      break;

    case 'five_hour_resume':
      // 5-hour window reset: resume Claude work
      pauseState.pausedByFiveHour = false;
      eventLog.record({
        kind: 'poller_alert',
        factory: factoryId,
        eventType: 'five_hour_resume',
        message: '5-hour window reset, resuming',
        timestamp: Date.now(),
      });
      break;

    case 'weekly_reset':
      // Weekly window reset: clear weekly pause state
      pauseState.pausedByWeekly = false;
      eventLog.record({
        kind: 'poller_alert',
        factory: factoryId,
        eventType: 'weekly_reset',
        message: 'Weekly limit reset',
        timestamp: Date.now(),
      });
      break;

    case 'readings_unavailable':
      // Usage readings unavailable (file missing, stale, etc.)
      eventLog.record({
        kind: 'poller_alert',
        factory: factoryId,
        eventType: 'readings_unavailable',
        message: `Usage readings unavailable: ${event.reason}`,
        timestamp: Date.now(),
      });
      break;
  }
}
