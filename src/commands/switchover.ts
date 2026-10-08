/**
 * CLI: the Phase 3 switch-over (docs/roadmap.md).
 *
 * `genesis switchover retire-cubefarm [--dry-run]`  turn cubefarm off; refused unless the parity report
 *                                                   (.state/parity-report.json) is green and under 7 days old
 * `genesis switchover restore [--force]`            put the config back exactly as it was before retiring
 */

import type { LocalBoard } from '../board/index.js';
import { restore, retire, type SwitchoverPaths } from '../switchover/index.js';

export interface SwitchoverCommandOptions extends SwitchoverPaths {
  board: LocalBoard | (() => LocalBoard);
  /** Epoch ms; defaults to the real clock. */
  now?: () => number;
  out?: (text: string) => void;
  err?: (text: string) => void;
}

export class SwitchoverCommand {
  private readonly out: (text: string) => void;
  private readonly err: (text: string) => void;

  constructor(private readonly options: SwitchoverCommandOptions) {
    this.out = options.out ?? ((t) => process.stdout.write(t));
    this.err = options.err ?? ((t) => process.stderr.write(t));
  }

  async execute(args: string[]): Promise<number> {
    const [sub, ...rest] = args;
    const common = { ...this.options, now: (this.options.now ?? Date.now)() };
    try {
      switch (sub) {
        case 'retire-cubefarm':
          return this.report(retire({ ...common, dryRun: rest.includes('--dry-run') }));
        case 'restore':
          return this.report(restore({ ...common, force: rest.includes('--force') }));
        default:
          this.err(`switchover: unknown subcommand "${sub ?? ''}"; use retire-cubefarm or restore\n`);
          return 2;
      }
    } catch (error) {
      this.err(`switchover error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  private report(result: { code: number; message: string }): number {
    (result.code === 0 ? this.out : this.err)(`${result.message}\n`);
    return result.code;
  }
}
