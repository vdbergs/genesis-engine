#!/usr/bin/env node
import { BoardCommand, restoreCommand } from './commands/board.js';
import { GreyboxCommand } from './commands/greybox.js';
import { GreyboxSignoffStore } from './greybox/index.js';
import { SwitchoverCommand } from './commands/switchover.js';
import { LocalBoard, boardDbPath } from './board/index.js';
import { ReviewStore } from './review/index.js';
import { moveTicket } from './board/owner.js';
import { parseSpeed } from './replay/index.js';
import { buildReplayDeps } from './replay/serve.js';
import { describeNextFlight } from './board/flight.js';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { handleSpecAnswer, SpecStore, type SpecDeps } from './ceo/spec.js';
import type { GitHubIssue } from './github/types.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkHealth, headroomLaunchArgs, headroomLaunchEnv, proxyPort, RESTART_TIMEOUT_MS } from './providers/headroom.js';
import { runHeadroomWatchdog, WATCHDOG_DEFAULTS } from './providers/headroom-watchdog.js';
import { HEADROOM_DOWN_TITLE, NEEDS_YOU_LABEL } from './run/loop.js';
import { execFile } from 'node:child_process';
import { printChecks, runChecks } from './check/index.js';
import { renderRegistration } from './tasks/definitions.js';
import { loadConfig, resolveConfigPath, ConfigError } from './config/load.js';
import { createRunSchedule } from './run/scheduler.js';
import { buildRunLoop } from './run/compose.js';
import { clearDrain, DRAIN_RESTART_EXIT_CODE } from './run/drain.js';
import { stopLeftoverQaApps } from './roles/qaApp.js';
import { acquireRunLockOrReport, boardStateDir, installRunLock } from './run/lock.js';
import { GenesisServer, installShutdownHandlers } from './serve/index.js';
import { SavingsRecorder, SavingsStore } from './savings/index.js';
import { LiveSources } from './serve/live.js';
import { StatusLineFileSource } from './usage/readings.js';
import { FactoryStore } from './factory/store.js';
import { EventLog } from './events/index.js';
import { FactoryCommand } from './commands/factory.js';
import { parseLayaReportArgs, runLayaMode, runLayaReport, runLayaStatus } from './commands/laya.js';
import { defaultShadowDbPath } from './dispatcher/shadow.js';
import {
  parseHeadroomRollupArgs,
  parseHeadroomSavingsArgs,
  runHeadroomRollup,
  runHeadroomSavings,
} from './commands/headroom.js';
import { localModelNames } from './savings/rollup.js';
import { defaultLedgerDbPath, openLedger } from './savings/ledger.js';
import { EventsCommand } from './commands/events.js';
import { TownCommand } from './commands/town.js';
import { ApprovalsCommand } from './commands/approvals.js';
import { OctokitGitHubClient } from './github/octokit.js';
import { ReferencesCommand } from './commands/references.js';
import { Approvals, ApprovalPolicy, ApprovalStore, DEFAULT_APPROVALS } from './approvals/index.js';
import { CeoCommand } from './commands/ceo.js';
import { ProposalStore } from './ceo/index.js';
import { ChatStore } from './ceo/chat.js';
import { LunchBreakStore } from './lunch/record.js';
import { cancelLunch, startLunch, type LunchDeps } from './lunch/announce.js';
import { readBuildInfo } from './serve/build-info.js';
import { FileNotifier } from './notify/file.js';
import { chooseArtist, RoutingProvider } from './run/realRunner.js';
import { createClaudeBackends } from './providers/registry.js';
import type { ModelProvider } from './providers/types.js';
import { SplitStore } from './runner/splits.js';

/** A provider built on its first call (a failure to build surfaces on that call, not at startup). */
function lazyProvider(build: () => ModelProvider): ModelProvider {
  let provider: ModelProvider | undefined;
  return {
    complete: (request) => {
      provider ??= build();
      return provider.complete(request);
    },
  };
}

function getVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkgPath = join(here, '..', 'package.json');
  const raw = readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(raw) as { version?: unknown };
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    throw new Error('package.json has no version');
  }
  return pkg.version;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.includes('--version') || args.includes('-V')) {
    process.stdout.write(`${getVersion()}\n`);
    process.exitCode = 0;
    return;
  }

  if (args[0] === 'check') {
    let configPath: string | undefined;
    let savings = false;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      } else if (args[i] === '--savings') {
        savings = true;
      }
    }
    const report = await runChecks(configPath);
    const exitCode = printChecks(report, { savings });
    process.exitCode = exitCode;
    return;
  }

  if (args[0] === 'headroom-args') {
    // One argument per line, for tools/headroom-service.ps1: the port comes from the shared config.
    const at = args.indexOf('--config');
    try {
      const config = loadConfig(at >= 0 ? args[at + 1] : undefined);
      process.stdout.write(`${headroomLaunchArgs(config.compression).join('\n')}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof ConfigError ? error.message : String((error as Error)?.message || error)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === 'task-definitions') {
    // The scheduled tasks as JSON for tools/install-genesis-tasks.ps1; `--repo <root>` makes the paths absolute.
    const at = args.indexOf('--repo');
    const repo = at >= 0 && args[at + 1] ? args[at + 1] : process.cwd();
    process.stdout.write(`${JSON.stringify(renderRegistration(repo))}\n`);
    return;
  }

  if (args[0] === 'headroom-env') {
    // KEY=VALUE lines for tools/headroom-service.ps1 (HEADROOM_OUTPUT_SHAPER=0 or 1).
    const at = args.indexOf('--config');
    try {
      const config = loadConfig(at >= 0 ? args[at + 1] : undefined);
      const lines = Object.entries(headroomLaunchEnv(config.compression)).map(([k, v]) => `${k}=${v}\n`);
      process.stdout.write(lines.join(''));
    } catch (error) {
      process.stderr.write(`${error instanceof ConfigError ? error.message : String((error as Error)?.message || error)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === 'headroom-watchdog') {
    // Started by tools/headroom-service.ps1: restarts the proxy after repeated failed health checks.
    const at = args.indexOf('--config');
    try {
      const config = loadConfig(at >= 0 ? args[at + 1] : undefined);
      const stateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.state');
      const factory = `${process.env.GITHUB_OWNER || 'vdbergs'}/${process.env.GITHUB_REPO || 'genesis-engine'}`;
      const eventLog = new EventLog({ stateDir });
      const tracker =
        config.tracker === 'local'
          ? new LocalBoard({ dbPath: boardDbPath(stateDir), repoRoot: process.cwd() })
          : process.env.GITHUB_TOKEN
            ? new OctokitGitHubClient({
                owner: process.env.GITHUB_OWNER || 'vdbergs',
                repo: process.env.GITHUB_REPO || 'genesis-engine',
              })
            : undefined;
      const port = proxyPort(config.compression);
      let stop = false;
      process.once('SIGINT', () => (stop = true));
      process.once('SIGTERM', () => (stop = true));
      const wd = { ...WATCHDOG_DEFAULTS, ...config.compression.watchdog };
      await runHeadroomWatchdog(
        {
          check: () => checkHealth(config.compression.proxy),
          // Stop only the process listening on the configured port; the service script relaunches it.
          restart: () =>
            new Promise<void>((resolve, reject) => {
              execFile(
                'powershell.exe',
                [
                  '-NoProfile',
                  '-Command',
                  `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`,
                ],
                (error) => (error ? reject(error) : resolve()),
              );
            }),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          now: Date.now,
          recordEvent: (event) => eventLog.record(event),
          raiseNeedsYou: async () => {
            if (!tracker) return;
            const open = await tracker.listOpenIssues([NEEDS_YOU_LABEL]);
            if (open.some((issue) => issue.title === HEADROOM_DOWN_TITLE)) return;
            await tracker.createIssue({
              title: HEADROOM_DOWN_TITLE,
              body: 'The Headroom watchdog restarted the proxy repeatedly and it is still down. Check the Headroom service.\n\nNeeds-you reason: headroom-down',
              labels: [NEEDS_YOU_LABEL],
              incident: true,
            });
          },
          shouldStop: () => stop,
        },
        {
          factory,
          intervalSeconds: wd.interval_seconds ?? WATCHDOG_DEFAULTS.intervalSeconds,
          failureThreshold: wd.failure_threshold ?? WATCHDOG_DEFAULTS.failureThreshold,
          maxFailedRestarts: wd.max_failed_restarts ?? WATCHDOG_DEFAULTS.maxFailedRestarts,
          backoffBaseMs: wd.backoff_base_ms ?? WATCHDOG_DEFAULTS.backoffBaseMs,
          backoffCapMs: wd.backoff_cap_ms ?? WATCHDOG_DEFAULTS.backoffCapMs,
          settleMs: WATCHDOG_DEFAULTS.settleMs,
          restartTimeoutMs: RESTART_TIMEOUT_MS,
        },
      );
    } catch (error) {
      process.stderr.write(`${error instanceof ConfigError ? error.message : String((error as Error)?.message || error)}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === 'run') {
    let configPath: string | undefined;
    let once = false;
    let fakeGitHub = false;
    const onlyIssues = new Set<number>();
    let onlyLabel: string | undefined;
    // Record every event with its time, to replay it later with `genesis serve --replay`.
    let recordTo: string | undefined = process.env.GENESIS_RECORD_FILE || undefined;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      } else if (args[i] === '--once') {
        once = true;
      } else if (args[i] === '--fake-github') {
        fakeGitHub = true;
      } else if (args[i] === '--issue' && i + 1 < args.length) {
        const n = Number(args[i + 1]);
        if (!Number.isInteger(n) || n <= 0) {
          process.stderr.write(`--issue needs an issue number, got "${args[i + 1]}"\n`);
          process.exitCode = 1;
          return;
        }
        onlyIssues.add(n);
        i += 1;
      } else if (args[i] === '--label' && i + 1 < args.length) {
        onlyLabel = args[i + 1];
        i += 1;
      } else if (args[i] === '--record' && i + 1 < args.length) {
        recordTo = args[i + 1];
        i += 1;
      }
    }

    const stateDir = boardStateDir();
    const lock = acquireRunLockOrReport(
      { stateDir },
      { stderr: process.stderr, setExitCode: (code) => (process.exitCode = code) },
    );
    if (!lock) return;
    // Cleanup exists only once the loop is built; a signal before then still releases and exits.
    let cleanupRun: (() => Promise<void>) | undefined;
    installRunLock(lock, { cleanup: () => cleanupRun?.() });

    try {
      // Dev servers an earlier QA run left behind; QA records them under the repo's `.state`.
      for (const dir of new Set([stateDir, join(process.cwd(), '.state')])) await stopLeftoverQaApps(dir);
      const config = loadConfig(configPath);

      const { runLoop, poller, chiefEngineer, ceo, audit, foreman, flights, cleanup } = await buildRunLoop({
        config,
        // The same id `genesis serve` shows, so the view matches the run's events.
        factoryId: `${process.env.GITHUB_OWNER || 'vdbergs'}/${process.env.GITHUB_REPO || 'genesis-engine'}`,
        stateDir,
        useRealGitHub: !fakeGitHub,
        recordTo,
        configPath: resolveConfigPath(configPath),
        shadowDbPath: defaultShadowDbPath(),
        issueFilter: (issue) =>
          (onlyIssues.size === 0 || onlyIssues.has(issue.number)) &&
          (onlyLabel === undefined || issue.labels.includes(onlyLabel)),
      });

      cleanupRun = cleanup;

      if (once) {
        // For --once, pick one issue, let it run to the end, then clean up.
        await runLoop.tickOnce();
        await runLoop.waitForIdle();
        await cleanup();
        lock.release();
        process.exitCode = 0;
      } else {
        // Start poller and loop
        poller.start().catch((error: unknown) => {
          console.error('Poller error:', error);
          process.exitCode = 1;
        });

        chiefEngineer?.start();
        ceo?.start();
        audit?.start();
        foreman?.start();
        flights?.start();
        if (flights) console.log(`Flights: ${describeNextFlight(flights.nextDeparture(), Date.now(), config.flight?.minutes ?? 0)}, the warehouse flies to GitHub`);
        // Check for new work every 10 s: issues take minutes, and each check calls GitHub.
        const end = await runLoop.start(10_000);
        if (end === 'drained') {
          // Nothing is running: let a flight in the air land, stop the helpers, then ask the
          // start script for a restart. exitCode (not process.exit) lets open handles close first.
          clearDrain(stateDir);
          flights?.stop();
          await flights?.landed();
          await cleanup();
          lock.release();
          console.log('Back from lunch: restarting on the new build.');
          process.exitCode = DRAIN_RESTART_EXIT_CODE;
        }
      }
    } catch (error) {
      const message =
        error instanceof ConfigError ? error.message : String((error as Error)?.message || error);
      lock.release();
      process.stderr.write(`config error: ${message}\n`);
      process.exitCode = 1;
      return;
    }
    return;
  }

  if (args[0] === 'lunch' || args[0] === 'drain') {
    // The CEO's lunch break: announce it, finish running tickets, take nothing new, then
    // `genesis run` exits for a restart. `drain` is the old name for the same command.
    const stateDir = boardStateDir();
    mkdirSync(stateDir, { recursive: true });
    const dbPath = boardDbPath(stateDir);
    const board = existsSync(dbPath) ? new LocalBoard({ dbPath, repoRoot: process.cwd() }) : undefined;
    const deps: LunchDeps = {
      stateDir,
      factory: `${process.env.GITHUB_OWNER || 'vdbergs'}/${process.env.GITHUB_REPO || 'genesis-engine'}`,
      chat: new ChatStore({ stateDir }),
      events: new EventLog({ stateDir }),
      notifier: new FileNotifier({ stateDir }),
      reviews: board ? new ReviewStore({ board, dir: join(stateDir, 'reviews') }) : undefined,
      breaks: new LunchBreakStore(dbPath),
    };
    if (args.includes('--cancel')) {
      cancelLunch(deps);
      process.stdout.write('Lunch cancelled: Genesis takes new work again.\n');
    } else if (await startLunch(deps, 'the owner asked for a restart', 'owner')) {
      process.stdout.write('Lunch announced: running tickets finish, nothing new starts, then Genesis restarts.\n');
    } else {
      process.stdout.write('Genesis is already heading to lunch.\n');
    }
    board?.close();
    return;
  }

  if (args[0] === 'schedule') {
    let configPath: string | undefined;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      }
    }
    try {
      const config = loadConfig(configPath);
      const trigger = config.scheduler?.trigger ?? 'cubefarm';
      if (trigger !== 'internal') {
        process.stdout.write('scheduler.trigger is cubefarm; the internal scheduler stays off.\n');
        return;
      }
      const stateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.state');
      const schedule = createRunSchedule({
        factoryId: `${process.env.GITHUB_OWNER || 'vdbergs'}/${process.env.GITHUB_REPO || 'genesis-engine'}`,
        trigger,
        intervalMs: (config.scheduler?.interval_minutes ?? 5) * 60_000,
        stateDir,
        // Run this same CLI through node: no reliance on a `genesis` shim on PATH (a .cmd on Windows).
        command: [process.execPath, fileURLToPath(import.meta.url)],
        eventLog: new EventLog({ stateDir }),
      });
      schedule.start();
      process.once('SIGINT', () => void schedule.stop().then(() => process.exit(130)));
      process.once('SIGTERM', () => void schedule.stop().then(() => process.exit(143)));
    } catch (error) {
      process.stderr.write(`config error: ${(error as Error)?.message || error}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === 'serve') {
    let configPath: string | undefined;
    let port = 8790;
    let staticDir: string | undefined;
    let replayFile: string | undefined;
    let speedArg: string | undefined;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      } else if (args[i] === '--port' && i + 1 < args.length) {
        port = Number.parseInt(args[i + 1], 10);
        i += 1;
      } else if (args[i] === '--static' && i + 1 < args.length) {
        staticDir = args[i + 1];
        i += 1;
      } else if (args[i] === '--replay' && i + 1 < args.length) {
        replayFile = args[i + 1];
        i += 1;
      } else if (args[i] === '--speed' && i + 1 < args.length) {
        speedArg = args[i + 1];
        i += 1;
      }
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      process.stderr.write('serve: --port must be an integer between 1 and 65535\n');
      process.exitCode = 1;
      return;
    }
    let speed: number;
    try {
      speed = parseSpeed(speedArg);
    } catch (error) {
      process.stderr.write(`serve: ${(error as Error).message}\n`);
      process.exitCode = 1;
      return;
    }

    try {
      const config = loadConfig(configPath);
      // Same state directory as `genesis run`, so the world shows what the orchestrator is doing.
      const stateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.state');
      mkdirSync(stateDir, { recursive: true });
      // Replay mode shows a recording instead: no board is opened and no GitHub client is made.
      const replay = replayFile ? buildReplayDeps({ stateDir, file: replayFile, speed }) : undefined;
      const eventLog = new EventLog({ stateDir });
      const owner = process.env.GITHUB_OWNER || 'vdbergs';
      const repo = process.env.GITHUB_REPO || 'genesis-engine';
      const factoryId = `${owner}/${repo}`;
      // The same board `genesis run` works from (local-first), or GitHub.
      const board = !replay && config.tracker === 'local' ? new LocalBoard({ dbPath: boardDbPath(stateDir), repoRoot: process.cwd() }) : undefined;
      const github = replay ? undefined : board ?? (process.env.GITHUB_TOKEN ? new OctokitGitHubClient({ owner, repo }) : undefined);
      let specs: SpecDeps | undefined;
      const reviews = board
        ? new ReviewStore({
            board,
            dir: join(stateDir, 'reviews'),
            // The owner's answer on a spec's plan files the ticket or sends the note back to the artist.
            onSpecAnswered: (request) => {
              if (specs) void handleSpecAnswer(specs, request);
            },
            // A blocking request's ticket waits in Needs you; the answer reopens it.
            onBlockingAnswered: (ticket) => {
              try {
                moveTicket(board, ticket, 'backlog', { signedOff: new GreyboxSignoffStore({ stateDir }).signedOff() });
              } catch (error) {
                console.warn(`Could not return #${ticket} to the backlog: ${error instanceof Error ? error.message : String(error)}`);
              }
            },
          })
        : undefined;
      if (!github && !replay) {
        console.warn(`GITHUB_TOKEN is not set: ${factoryId} shows no in-flight issue or open PRs.`);
      }

      const savings = new SavingsStore({ stateDir });
      const chatStore = replay ? undefined : new ChatStore({ stateDir });
      // Built on the first chat message, so a server without Headroom settings still starts.
      const provider = replay ? undefined : lazyProvider(() => new RoutingProvider(config, createClaudeBackends(config), new SavingsRecorder(savings, openLedger())));
      const artist = chooseArtist(config, stateDir);
      const run = promisify(execFile);
      if (board && reviews && chatStore && artist) {
        specs = {
          store: new SpecStore({ stateDir }),
          github: board,
          reviews,
          drawPlan: async (spec, note) => {
            const result = await artist({
              issue: { number: spec.createdAt } as GitHubIssue,
              request: {
                title: spec.summary,
                need: [
                  `A top-down greybox plan (SVG or HTML) the owner approves before anything is built. The owner's words: ${spec.request}`,
                  `What the owner will see: ${spec.ownerSees}`,
                  'Draw exact positions and sizes, labelled on the picture, and list every position and size in your summary.',
                  `Known values: ${JSON.stringify(spec.values)}`,
                  note ? `The owner asked for these changes to your last plan: ${note}` : '',
                ].filter(Boolean).join('\n'),
                why: 'The owner approves this picture before tickets are filed.',
              },
              round: Date.now(),
              worktree: process.cwd(),
            });
            const file = result.files[0];
            if (!file) throw new Error('The artist drew nothing');
            return { summary: result.summary, file };
          },
          commitPicture: async (path, data) => {
            mkdirSync(dirname(join(process.cwd(), path)), { recursive: true });
            writeFileSync(join(process.cwd(), path), data);
            await run('git', ['add', '--', path]);
            await run('git', ['commit', '-m', `Approved plan ${path}`, '--', path]);
          },
        };
      }
      // The console's drain button starts a lunch break: the same announcement as the CEO's own.
      const lunchDeps: LunchDeps | undefined = chatStore && {
        stateDir,
        factory: factoryId,
        chat: chatStore,
        events: eventLog,
        notifier: new FileNotifier({ stateDir }),
        reviews,
        provider,
        config,
        breaks: new LunchBreakStore(boardDbPath(stateDir)),
      };
      const server = new GenesisServer(
        { port, staticDir },
        {
          config,
          stateDir,
          factoryStore: new FactoryStore({ stateDir }),
          savings,
          headroomFetch: fetch,
          eventLog,
          usageState: {
            weeklyLimit: config.usage?.weekly_limit_default ?? 0.5,
            weeklyAlertsSentThisWeek: [],
            pendingAlertBeforeRaisedLimit: false,
            factoryOpen: true,
            closedReason: null,
            lastWeeklyResetsAtMs: Date.now(),
          },
          // The same usage file `genesis run`'s poller reads (the usage guard keeps it fresh).
          usageReadings: new StatusLineFileSource({
            filePath: process.env.GENESIS_USAGE_FILE || join(stateDir, 'usage.json'),
          }),
          factoryIds: [factoryId],
          live: new LiveSources({
            factoryId,
            github,
            headroomUrl: config.compression?.proxy,
            savingsFile: join(stateDir, 'headroom-savings.json'),
          }),
          ladderConfig: {
            escalation: config.escalation ?? [],
            tiers: config.tiers ?? {},
            roles: config.roles ?? {},
            limits: config.limits,
          },
          version: getVersion(),
          build: readBuildInfo(dirname(fileURLToPath(import.meta.url))),
          approvals: new Approvals({
            policy: new ApprovalPolicy(config.approvals ?? DEFAULT_APPROVALS, config.tools.allowed_commands),
            store: new ApprovalStore({ stateDir }),
            events: replay?.deps.eventLog ?? eventLog,
          }),
          github,
          proposalStore: new ProposalStore({ stateDir, onResolved: (id) => reviews?.archiveProposal(id) }),
          chatStore,
          specs,
          provider,
          lunch: lunchDeps && { start: (reason) => startLunch(lunchDeps, reason, 'owner'), cancel: () => cancelLunch(lunchDeps) },
          configPath: resolveConfigPath(configPath),
          board,
          reviews,
          greybox: new GreyboxSignoffStore({ stateDir }),
          flightMinutes: config.flight?.minutes,
          references: {
            repoRoot: process.cwd(),
            repoUrl: `https://github.com/${process.env.GITHUB_OWNER || 'vdbergs'}/${process.env.GITHUB_REPO || 'genesis-engine'}`,
            // Adding a reference opens a PR, which needs a token; listing works without one.
            github: process.env.GITHUB_TOKEN
              ? new OctokitGitHubClient({
                  owner: process.env.GITHUB_OWNER || 'vdbergs',
                  repo: process.env.GITHUB_REPO || 'genesis-engine',
                })
              : undefined,
          },
          ...replay?.deps,
        },
      );

      await server.start();
      void installShutdownHandlers(async () => {
        replay?.stop();
        await server.stop();
      });
      if (replay) {
        console.log(`Replaying ${replayFile} at ${speed}x; the board is not touched.`);
        void replay.play(server).then(
          () => console.log(`Replay finished: ${replay.departures()} flights departed. The town stays on its final state.`),
          (error: unknown) => console.error('Replay error:', error),
        );
      }
    } catch (error) {
      const message =
        error instanceof ConfigError ? error.message : String((error as Error)?.message || error);
      process.stderr.write(`serve error: ${message}\n`);
      process.exitCode = 1;
    }
    return;
  }

  if (args[0] === 'laya') {
    if (args[1] === 'mode') {
      // `laya mode <shadow|live>` with no kind keeps meaning triage.
      const [kind, mode] = args[2] === 'shadow' || args[2] === 'live' ? ['triage', args[2]] : [args[2], args[3]];
      runLayaMode(kind, mode, resolveConfigPath(undefined), defaultShadowDbPath(), (line) => process.stdout.write(`${line}\n`));
      return;
    }
    if (args[1] === 'status') {
      runLayaStatus(resolveConfigPath(undefined), defaultShadowDbPath(), (line) => process.stdout.write(`${line}\n`));
      return;
    }
    const usage =
      'usage: genesis laya report [--last N] [--since <date>] [--json]\n' +
      '       genesis laya mode [triage|routing|passfail] <shadow|live>\n' +
      '       genesis laya status\n';
    const options = args[1] === 'report' ? parseLayaReportArgs(args.slice(2)) : undefined;
    if (!options) {
      process.stderr.write(usage);
      process.exitCode = 1;
      return;
    }
    runLayaReport(defaultShadowDbPath(), options, (line) => process.stdout.write(`${line}\n`));
    return;
  }

  if (args[0] === 'headroom') {
    const usage = 'usage: genesis headroom savings [--since <date>] [--json]\n       genesis headroom rollup [--hours <n>] [--json]\n';
    if (args[1] === 'rollup') {
      const rollupOptions = parseHeadroomRollupArgs(args.slice(2));
      if (!rollupOptions) {
        process.stderr.write(usage);
        process.exitCode = 1;
        return;
      }
      let localModels = new Set<string>();
      try {
        localModels = localModelNames(loadConfig().models);
      } catch {
        // No readable config: no local models to leave out.
      }
      runHeadroomRollup(defaultLedgerDbPath(), rollupOptions, (line) => process.stdout.write(`${line}\n`), Date.now(), localModels);
      return;
    }
    const options = args[1] === 'savings' ? parseHeadroomSavingsArgs(args.slice(2)) : undefined;
    if (!options) {
      process.stderr.write(usage);
      process.exitCode = 1;
      return;
    }
    runHeadroomSavings(defaultLedgerDbPath(), options, (line) => process.stdout.write(`${line}\n`));
    return;
  }

  if (args[0] === 'factory') {
    const factory = new FactoryCommand();
    const exitCode = await factory.execute(args.slice(1));
    process.exitCode = exitCode;
    return;
  }

  if (args[0] === 'events') {
    const events = new EventsCommand();
    const exitCode = await events.execute(args.slice(1));
    process.exitCode = exitCode;
    return;
  }

  if (args[0] === 'town') {
    const town = new TownCommand({ repoRoot: join(dirname(fileURLToPath(import.meta.url)), '..') });
    process.exitCode = await town.execute(args.slice(1));
    return;
  }

  if (args[0] === 'approvals') {
    const approvals = new ApprovalsCommand();
    process.exitCode = await approvals.execute(args.slice(1));
    return;
  }

  if (args[0] === 'ref' || args[0] === 'refs') {
    const refs = new ReferencesCommand();
    process.exitCode = await refs.execute(args.slice(1));
    return;
  }

  if (args[0] === 'board') {
    const boardConfig = loadConfig(resolveConfigPath(undefined));
    const stateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.state');
    if (args[1] === 'restore') {
      process.exitCode = await restoreCommand({ stateDir, snapshot: args[2] });
      return;
    }
    const board = new LocalBoard({ dbPath: join(stateDir, 'board.db'), repoRoot: process.cwd() });
    const flight = boardConfig.flight;
    const greybox = new GreyboxSignoffStore({ stateDir });
    const command = new BoardCommand({
      board,
      snapshotDir: join(stateDir, 'snapshots'),
      greyboxSignedOff: () => greybox.signedOff(),
      waitingParts: () => new SplitStore(stateDir).waitingParts(),
      flight: flight
        ? {
            repoRoot: process.cwd(),
            remote: flight.remote,
            branch: flight.branch,
            verifyCommand: flight.verify_command,
            verifyTimeoutMs: boardConfig.tools.verify_timeout_ms,
          }
        : undefined,
    });
    process.exitCode = await command.execute(args.slice(1));
    board.close();
    return;
  }

  if (args[0] === 'greybox') {
    const command = new GreyboxCommand({ stateDir: join(dirname(fileURLToPath(import.meta.url)), '..', '.state') });
    process.exitCode = command.execute(args.slice(1));
    return;
  }

  if (args[0] === 'switchover') {
    const stateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.state');
    // The board opens only when a command writes to it, so --dry-run never creates or migrates board.db.
    const opened: LocalBoard[] = [];
    const command = new SwitchoverCommand({
      board: () => {
        const board = new LocalBoard({ dbPath: join(stateDir, 'board.db'), repoRoot: process.cwd() });
        opened.push(board);
        return board;
      },
      configPath: resolveConfigPath(undefined),
      reportPath: join(stateDir, 'parity-report.json'),
      manifestPath: join(stateDir, '..', 'docs', 'parity-manifest.yaml'),
      backupPath: join(stateDir, 'cubefarm-backup.json'),
    });
    process.exitCode = await command.execute(args.slice(1));
    for (const board of opened) board.close();
    return;
  }

  if (args[0] === 'ceo') {
    const ceoConfig = loadConfig(resolveConfigPath(undefined));
    const ceoStateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.state');
    const ceoBoard = ceoConfig.tracker === 'local' ? new LocalBoard({ dbPath: join(ceoStateDir, 'board.db'), repoRoot: process.cwd() }) : undefined;
    const ceoReviews = ceoBoard ? new ReviewStore({ board: ceoBoard, dir: join(ceoStateDir, 'reviews') }) : undefined;
    const ceo = new CeoCommand({
      onResolved: (id) => ceoReviews?.archiveProposal(id),
      github: ceoBoard
        ? ceoBoard
        : process.env.GITHUB_TOKEN
        ? new OctokitGitHubClient({
            owner: process.env.GITHUB_OWNER || 'vdbergs',
            repo: process.env.GITHUB_REPO || 'genesis-engine',
          })
        : undefined,
    });
    process.exitCode = await ceo.execute(args.slice(1));
    return;
  }

  process.stdout.write('genesis-engine: no command given. Try --version or check.\n');
  process.exitCode = 0;
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`error: ${detail}\n`);
  process.exitCode = 1;
});
