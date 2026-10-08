/**
 * CLI: the greybox tour.
 *
 * `genesis town tour` starts the client and prints the `?fixture=tour` address to watch it at.
 * `genesis town tour --headless` plays the same scripted steps on a fake clock and exits non-zero
 * unless every mechanic happened. The tour lives in the client, so the headless run is a child
 * process (vite-node, for the client's aliases) rather than an import across the src/client line.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export interface TownCommandOptions {
  /** The repository root (where `client/` lives). */
  repoRoot: string;
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Runs a command and resolves with its exit code; replaced in tests. */
  run?: (command: string, args: string[], cwd: string) => Promise<number>;
}

/** The vite-node script, found through node so it works the same on every platform (no .cmd shim). */
export function viteNodeScript(): string {
  const pkg = createRequire(import.meta.url).resolve('vite-node/package.json');
  return join(dirname(pkg), 'vite-node.mjs');
}

function runInherited(command: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolve) => {
    // npm is a .cmd shim on Windows; the node binary and the script path need no shell.
    const child = spawn(command, args, { cwd, stdio: 'inherit', shell: command === 'npm' && process.platform === 'win32' });
    child.on('error', () => resolve(1));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

export class TownCommand {
  private readonly out: (text: string) => void;
  private readonly err: (text: string) => void;
  private readonly run: (command: string, args: string[], cwd: string) => Promise<number>;

  constructor(private readonly options: TownCommandOptions) {
    this.out = options.out ?? ((t) => process.stdout.write(t));
    this.err = options.err ?? ((t) => process.stderr.write(t));
    this.run = options.run ?? runInherited;
  }

  async execute(args: string[]): Promise<number> {
    const [subcommand, ...rest] = args;
    if (subcommand === 'watch') return this.watch(rest);
    if (subcommand !== 'tour') {
      this.err('Usage: genesis town tour [--headless] | genesis town watch [--source live|replay]\n');
      return 1;
    }
    const unknown = rest.filter((a) => a !== '--headless');
    if (unknown.length > 0) {
      this.err(`Unknown option: ${unknown[0]}\nUsage: genesis town tour [--headless]\n`);
      return 1;
    }
    const { repoRoot } = this.options;
    if (rest.includes('--headless')) {
      return this.run(process.execPath, [viteNodeScript(), '--config', 'client/vite.config.ts', 'client/src/tour/headless.ts'], repoRoot);
    }
    this.out('Starting the client; open http://127.0.0.1:5173/?fixture=tour to watch the tour (it repeats).\n');
    return this.run('npm', ['run', 'dev', '-w', 'client'], repoRoot);
  }

  /** Starts the client and prints the address that shows the town driven by the chosen source. */
  private async watch(rest: string[]): Promise<number> {
    const flag = rest.findIndex((a) => a === '--source' || a.startsWith('--source='));
    let source = 'live';
    let extra = rest;
    if (flag >= 0) {
      const inline = rest[flag].startsWith('--source=');
      source = inline ? rest[flag].slice('--source='.length) : (rest[flag + 1] ?? '');
      extra = rest.filter((_, i) => i !== flag && (inline || i !== flag + 1));
    }
    if (source !== 'live' && source !== 'replay') {
      this.err(`Unknown source: ${source || '(missing)'}\nUsage: genesis town watch [--source live|replay]\n`);
      return 1;
    }
    if (extra.length > 0) {
      this.err(`Unknown option: ${extra[0]}\nUsage: genesis town watch [--source live|replay]\n`);
      return 1;
    }
    this.out(`Starting the client; open http://127.0.0.1:5173/?source=${source} to watch the town.\n`);
    return this.run('npm', ['run', 'dev', '-w', 'client'], this.options.repoRoot);
  }
}
