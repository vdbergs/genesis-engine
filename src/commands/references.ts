/**
 * CLI: reference board commands.
 *
 * `genesis ref list [--config p]` lists all references and their status.
 * `genesis ref add <image> --note "..."` adds a new reference locally.
 * `genesis ref add <image> --note "..." --pr` creates a reference and opens a PR (requires git and GitHub access).
 * `genesis ref status <number>` shows details of a reference.
 */

import { join } from 'node:path';
import { homedir } from 'node:os';
import { ReferenceStore, addReference } from '../references/index.js';

export interface ReferencesCommandOptions {
  stateDir?: string;
  referencesDir?: string;
}

export class ReferencesCommand {
  private stateDir: string;
  private referencesDir: string;

  constructor(options: ReferencesCommandOptions = {}) {
    this.stateDir = options.stateDir ?? join(homedir(), '.genesis', 'state');
    this.referencesDir = options.referencesDir ?? join(process.cwd(), 'docs', 'visual', 'references');
  }

  async execute(args: string[]): Promise<number> {
    const [subcommand, ...rest] = args;

    try {
      if (subcommand === 'list') {
        return await this.list();
      } else if (subcommand === 'add') {
        return await this.add(rest);
      } else if (subcommand === 'status') {
        return await this.status(rest);
      } else if (!subcommand) {
        process.stderr.write('references: no subcommand given\n');
        this.printUsage();
        return 2;
      } else {
        process.stderr.write(`references: unknown subcommand "${subcommand}"\n`);
        this.printUsage();
        return 2;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`references error: ${message}\n`);
      return 1;
    }
  }

  private async list(): Promise<number> {
    const store = new ReferenceStore({
      referencesDir: this.referencesDir,
      stateDir: this.stateDir,
    });

    const refs = store.listReferences();

    if (refs.length === 0) {
      process.stdout.write('No references recorded yet\n');
      return 0;
    }

    process.stdout.write(`Reference Board (${refs.length} total)\n`);
    process.stdout.write('---\n');

    for (const ref of refs) {
      const numStr = String(ref.number).padStart(2, '0');
      const statusIcon = ref.status === 'new' ? '○' : ref.status === 'briefed' ? '◐' : '●';
      process.stdout.write(`${statusIcon} ${numStr}: ${ref.name} [${ref.status}]\n`);

      if (ref.issueNumbers.length > 0) {
        process.stdout.write(`   Issues: ${ref.issueNumbers.join(', ')}\n`);
      }
    }

    return 0;
  }

  private async add(args: string[]): Promise<number> {
    let imagePath: string | undefined;
    let note: string | undefined;

    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--note' && i + 1 < args.length) {
        note = args[i + 1];
        i += 1;
      } else if (!args[i].startsWith('-')) {
        imagePath = args[i];
      }
    }

    if (!imagePath) {
      process.stderr.write('references add: image path required\n');
      process.stderr.write('Usage: genesis ref add <image> [--note "..."]\n');
      return 2;
    }

    const result = await addReference(imagePath, {
      note,
      referencesDir: this.referencesDir,
      stateDir: this.stateDir,
    });

    process.stdout.write(`${result.message}\n`);
    process.stdout.write(`Image: ${result.imagePath}\n`);
    process.stdout.write(`Brief: ${result.briefPath}\n`);

    return 0;
  }

  private async status(args: string[]): Promise<number> {
    const numberStr = args[0];

    if (!numberStr) {
      process.stderr.write('references status: reference number required\n');
      process.stderr.write('Usage: genesis ref status <number>\n');
      return 2;
    }

    const store = new ReferenceStore({
      referencesDir: this.referencesDir,
      stateDir: this.stateDir,
    });

    const number = parseInt(numberStr, 10);
    const ref = store.getReference(number);

    if (!ref) {
      process.stderr.write(`Reference ${numberStr} not found\n`);
      return 1;
    }

    const numStr = String(ref.number).padStart(2, '0');
    process.stdout.write(`Reference ${numStr}: ${ref.name}\n`);
    process.stdout.write(`Status: ${ref.status}\n`);
    process.stdout.write(`Added: ${ref.addedAt}\n`);
    process.stdout.write(`Brief complete: ${ref.briefComplete ? 'Yes' : 'No'}\n`);
    process.stdout.write(`Styles updated: ${ref.stylesUpdated ? 'Yes' : 'No'}\n`);

    if (ref.issueNumbers.length > 0) {
      process.stdout.write(`Issues: ${ref.issueNumbers.join(', ')}\n`);
    }

    return 0;
  }

  private printUsage(): void {
    process.stdout.write(`Usage:
  genesis ref list
  genesis ref add <image> [--note "..."]
  genesis ref status <number>
`);
  }
}
