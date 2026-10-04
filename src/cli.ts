#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { printChecks, runChecks } from './check/index.js';
import { loadConfig, ConfigError } from './config/load.js';
import { buildRunLoop } from './run/compose.js';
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
    let fakeGitHub = false;
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        configPath = args[i + 1];
        i += 1;
      } else if (args[i] === '--once') {
        once = true;
      } else if (args[i] === '--fake-github') {
        fakeGitHub = true;
      }
    }

    try {
      const config = loadConfig(configPath);
      const stateDir = join(dirname(fileURLToPath(import.meta.url)), '..', '.state');

      const { runLoop, poller, cleanup } = await buildRunLoop({
        config,
        factoryId: 'default',
        stateDir,
        useRealGitHub: !fakeGitHub,
      });

      if (once) {
        // For --once, tick once then clean up
        await runLoop.tickOnce();
        await cleanup();
        process.exitCode = 0;
      } else {
        // Full run mode with graceful shutdown
        const signals = ['SIGINT', 'SIGTERM'] as const;
        signals.forEach((sig) => {
          process.on(sig, async () => {
            console.log(`\nReceived ${sig}, shutting down...`);
            await cleanup();
            process.exitCode = 0;
            process.exit(0);
          });
        });

        // Start poller and loop
        poller.start().catch((error: unknown) => {
          console.error('Poller error:', error);
          process.exitCode = 1;
        });

        await runLoop.start(1000);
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

  process.stdout.write('genesis-engine: no command given. Try --version or check.\n');
  process.exitCode = 0;
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`error: ${detail}\n`);
  process.exitCode = 1;
});
