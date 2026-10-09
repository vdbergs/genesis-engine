/**
 * Entry for tools/genesis-supervisor.ps1:
 *   node dist/supervisor/cli.js processes [--config file]   prints the process names to run
 *   node dist/supervisor/cli.js clear-lock                  removes a stale run lock
 *   node dist/supervisor/cli.js notice --failure <text>     files the Needs-you notice
 *   node dist/supervisor/cli.js time                        prints the local time stamp
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/load.js';
import { LunchStateStore } from '../lunch/state.js';
import { FileNotifier } from '../notify/file.js';
import type { Notifier } from '../notify/types.js';
import { boardStateDir } from '../run/lock.js';
import { clearStaleLock, formatLocalTime, planProcesses } from './restart.js';

export interface NoticeDeps {
  notifier: Notifier;
  /** Short hash of the commit that failed. */
  commit(): string;
  factory: string;
  /** Marks the saved lunch state as rolled back, so the old build says so when it is back. */
  lunch?: { markRolledBack(failure: string): void };
}

/** Files the Needs-you notice for a failed restart, naming the failed commit. */
export async function fileRestartNotice(failure: string, deps: NoticeDeps): Promise<void> {
  deps.lunch?.markRolledBack(failure);
  await deps.notifier.send({
    type: 'needs_you',
    factory: deps.factory,
    summary: `Restart failed on commit ${deps.commit()}; rolled back to the previous build. ${failure}`,
    reason: 'other',
  });
}

const gitCommit = (): string => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
};

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  switch (command) {
    case 'processes':
      console.log(planProcesses(loadConfig(option(args, '--config'))).join('\n'));
      return 0;
    case 'clear-lock':
      console.log(clearStaleLock(boardStateDir()) ? 'removed stale run lock' : 'no stale run lock');
      return 0;
    case 'notice': {
      const owner = process.env.GITHUB_OWNER;
      const repo = process.env.GITHUB_REPO;
      await fileRestartNotice(option(args, '--failure') ?? 'unknown failure', {
        notifier: new FileNotifier({ stateDir: boardStateDir() }),
        commit: gitCommit,
        factory: owner && repo ? `${owner}/${repo}` : 'local',
        lunch: new LunchStateStore(boardStateDir()),
      });
      return 0;
    }
    case 'time':
      console.log(formatLocalTime(new Date()));
      return 0;
    default:
      console.error('usage: supervisor <processes|clear-lock|notice|time>');
      return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
