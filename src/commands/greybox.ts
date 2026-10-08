/**
 * CLI: the owner's greybox sign-off (painterly and final-art work waits for it).
 *
 * `genesis greybox signoff --by <name> [--note <text>]`  record the sign-off
 * `genesis greybox status`                              who signed off and when, or not signed off
 */

import { GreyboxSignoffStore } from '../greybox/index.js';

export interface GreyboxCommandOptions {
  /** The state directory `board.db` lives in; the sign-off goes next to it. */
  stateDir: string;
  now?: () => Date;
  out?: (text: string) => void;
  err?: (text: string) => void;
}

export class GreyboxCommand {
  private readonly store: GreyboxSignoffStore;
  private readonly now: () => Date;
  private readonly out: (text: string) => void;
  private readonly err: (text: string) => void;

  constructor(options: GreyboxCommandOptions) {
    this.store = new GreyboxSignoffStore({ stateDir: options.stateDir });
    this.now = options.now ?? (() => new Date());
    this.out = options.out ?? ((t) => process.stdout.write(t));
    this.err = options.err ?? ((t) => process.stderr.write(t));
  }

  execute(args: string[]): number {
    const [sub = 'status', ...rest] = args;
    switch (sub) {
      case 'signoff':
        return this.signoff(rest);
      case 'status':
        return this.status();
      default:
        this.err(`greybox: unknown subcommand "${sub}"\nusage: genesis greybox signoff --by <name> [--note <text>] | genesis greybox status\n`);
        return 2;
    }
  }

  private signoff(args: string[]): number {
    const flag = (name: string): string | undefined => {
      const at = args.indexOf(name);
      return at >= 0 ? args[at + 1] : undefined;
    };
    const by = flag('--by')?.trim();
    if (!by) {
      this.err('greybox: signoff needs --by <name>\n');
      return 2;
    }
    const signoff = this.store.record(by, flag('--note')?.trim() ?? '', this.now());
    this.out(`Greybox signed off by ${signoff.by} at ${signoff.at}; painterly work may start, one ticket at a time\n`);
    return 0;
  }

  private status(): number {
    const signoff = this.store.get();
    if (!signoff) {
      this.out('Greybox not signed off: painterly and final-art tickets wait\n');
      return 0;
    }
    this.out(`Greybox signed off by ${signoff.by} at ${signoff.at}${signoff.note ? `\n  note: ${signoff.note}` : ''}\n`);
    return 0;
  }
}
