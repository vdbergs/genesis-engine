#!/usr/bin/env node
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { printChecks, runChecks } from './check/index.js';
import { loadConfig, ConfigError } from './config/load.js';
import { RunLoop, FakeIssueRunner } from './run/loop.js';
import { FakeGitHub } from './github/fake.js';
import { GenesisServer } from './serve/index.js';
import { FactoryStore } from './factory/store.js';
import { EventLog } from './events/index.js';
import { FactoryCommand } from './commands/factory.js';
import { EventsCommand } from './commands/events.js';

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
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      }
    }
    const report = await runChecks(configPath);
    const exitCode = printChecks(report);
    process.exitCode = exitCode;
    return;
  }

  if (args[0] === 'run') {
    let configPath: string | undefined;
    let once = false;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      } else if (args[i] === '--once') {
        once = true;
      }
    }

    try {
      const config = loadConfig(configPath);
      const github = new FakeGitHub();
      const maxConcurrent = config.caps?.max_concurrent_claude_sessions ?? 1;

      if (once) {
        // For --once, we just create a minimal loop and tick once
        const loop = new RunLoop({
          factoryId: 'default',
          github,
          runner: new FakeIssueRunner('success'),
          canStartNewIssue: () => true,
          isClaudePaused: () => false,
          maxConcurrent,
        });
        await loop.tickOnce();
        process.exitCode = 0;
      } else {
        // Full run mode
        const loop = new RunLoop({
          factoryId: 'default',
          github,
          runner: new FakeIssueRunner('success'),
          canStartNewIssue: () => true,
          isClaudePaused: () => false,
          maxConcurrent,
        });

        // Graceful shutdown handlers
        const signals = ['SIGINT', 'SIGTERM'] as const;
        signals.forEach((sig) => {
          process.on(sig, async () => {
            console.log(`\nReceived ${sig}, shutting down...`);
            await loop.stop();
            process.exitCode = 0;
            process.exit(0);
          });
        });

        await loop.start(1000);
      }
    } catch (error) {
      const message =
        error instanceof ConfigError ? error.message : String((error as Error)?.message || error);
      process.stderr.write(`config error: ${message}\n`);
      process.exitCode = 1;
      return;
    }
    return;
  }

  if (args[0] === 'serve') {
    let configPath: string | undefined;
    let port = 8790;
    let staticDir: string | undefined;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      } else if (args[i] === '--port' && i + 1 < args.length) {
        port = parseInt(args[i + 1], 10);
        i += 1;
      } else if (args[i] === '--static' && i + 1 < args.length) {
        staticDir = args[i + 1];
        i += 1;
      }
    }

    try {
      const config = loadConfig(configPath);

      // Initialize state directory
      const stateDir = join(homedir(), '.genesis-engine', 'state');
      mkdirSync(stateDir, { recursive: true });

      const factoryStore = new FactoryStore({ stateDir });
      const eventLog = new EventLog({ stateDir });

      const server = new GenesisServer({ port, staticDir }, {
        config,
        factoryStore,
        eventLog,
        usageState: {
          weeklyLimit: config.usage?.weekly_limit_default ?? 0.5,
          weeklyAlertsSentThisWeek: [],
          pendingAlertBeforeRaisedLimit: false,
          factoryOpen: true,
          closedReason: null,
          lastWeeklyResetsAtMs: Date.now(),
        },
        ladderConfig: {
          escalation: config.escalation ?? [],
          tiers: config.tiers ?? {},
          roles: config.roles ?? {},
          limits: config.limits,
        },
        version: getVersion(),
      });

      await server.start();

      // Graceful shutdown handlers
      const signals = ['SIGINT', 'SIGTERM'] as const;
      signals.forEach((sig) => {
        process.on(sig, async () => {
          console.log(`\nReceived ${sig}, shutting down...`);
          await server.stop();
          process.exitCode = 0;
          process.exit(0);
        });
      });
    } catch (error) {
      const message =
        error instanceof ConfigError ? error.message : String((error as Error)?.message || error);
      process.stderr.write(`config error: ${message}\n`);
      process.exitCode = 1;
      return;
    }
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
