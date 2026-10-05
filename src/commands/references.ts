/**
 * CLI: reference board commands.
 *
 * `genesis ref list` lists the references and their status (new → briefed → applied).
 * `genesis ref add <image> [--note "..."]` adds a reference through a PR: image + brief stub, and a
 *   follow-up issue for the CEO. Needs git and GITHUB_TOKEN.
 * `genesis ref add <image> --local` writes the files into docs/visual/references only (no PR).
 * `genesis ref status <number>` shows one reference.
 */

import { join } from 'node:path';
import type { GitHubClient } from '../github/types.js';
import { OctokitGitHubClient } from '../github/octokit.js';
import { spawnGitRunner, type GitRunner } from '../git/worktrees.js';
import {
  addReference,
  addReferenceWithPR,
  readImageFile,
  ReferenceStore,
  REFERENCES_REPO_PATH,
} from '../references/index.js';

export interface ReferencesCommandOptions {
  /** Repo checkout; defaults to the current directory. */
  repoRoot?: string;
  /** Override the references folder (default `<repoRoot>/docs/visual/references`). */
  referencesDir?: string;
  /** GitHub client for `add`; built from GITHUB_TOKEN/GITHUB_OWNER/GITHUB_REPO when absent. */
  github?: GitHubClient;
  gitRunner?: GitRunner;
  baseBranch?: string;
}

export class ReferencesCommand {
  private readonly repoRoot: string;
  private readonly referencesDir: string;

  constructor(private readonly options: ReferencesCommandOptions = {}) {
    this.repoRoot = options.repoRoot ?? process.cwd();
    this.referencesDir = options.referencesDir ?? join(this.repoRoot, ...REFERENCES_REPO_PATH.split('/'));
  }

  async execute(args: string[]): Promise<number> {
    const [subcommand, ...rest] = args;

    try {
      if (subcommand === 'list') return this.list();
      if (subcommand === 'add') return await this.add(rest);
      if (subcommand === 'status') return this.status(rest);
      if (!subcommand) {
        process.stderr.write('references: no subcommand given\n');
      } else {
        process.stderr.write(`references: unknown subcommand "${subcommand}"\n`);
      }
      this.printUsage();
      return 2;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`references error: ${message}\n`);
      return 1;
    }
  }

  private list(): number {
    const refs = new ReferenceStore({ referencesDir: this.referencesDir }).listReferences();

    if (refs.length === 0) {
      process.stdout.write('No references recorded yet\n');
      return 0;
    }

    process.stdout.write(`Reference Board (${refs.length} total)\n---\n`);
    for (const ref of refs) {
      const icon = ref.status === 'new' ? '○' : ref.status === 'briefed' ? '◐' : '●';
      process.stdout.write(`${icon} ${String(ref.number).padStart(2, '0')}: ${ref.name} [${ref.status}]\n`);
      if (ref.issueNumbers.length > 0) {
        process.stdout.write(`   Issues: ${ref.issueNumbers.map((n) => `#${n}`).join(', ')}\n`);
      }
    }
    return 0;
  }

  private async add(args: string[]): Promise<number> {
    let imagePath: string | undefined;
    let note: string | undefined;
    let local = false;

    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--note') {
        const value = args[i + 1];
        if (value === undefined || value.startsWith('--')) {
          process.stderr.write('references add: --note needs a value\n');
          return 2;
        }
        note = value;
        i += 1;
      } else if (arg === '--local') {
        local = true;
      } else if (arg.startsWith('-')) {
        process.stderr.write(`references add: unknown option "${arg}"\n`);
        return 2;
      } else if (imagePath === undefined) {
        imagePath = arg;
      } else {
        process.stderr.write(`references add: unexpected argument "${arg}"\n`);
        return 2;
      }
    }

    if (!imagePath) {
      process.stderr.write('references add: image path required\n');
      process.stderr.write('Usage: genesis ref add <image> [--note "..."] [--local]\n');
      return 2;
    }

    if (local) {
      const result = await addReference(imagePath, { note, referencesDir: this.referencesDir });
      process.stdout.write(`${result.message}\n`);
      return 0;
    }

    const result = await addReferenceWithPR(readImageFile(imagePath), {
      note,
      repoRoot: this.repoRoot,
      github: this.options.github ?? this.realGitHub(),
      gitRunner: this.options.gitRunner ?? spawnGitRunner,
      baseBranch: this.options.baseBranch,
    });
    process.stdout.write(`${result.message}\n`);
    return 0;
  }

  private realGitHub(): GitHubClient {
    return new OctokitGitHubClient({
      owner: process.env.GITHUB_OWNER || 'vdbergs',
      repo: process.env.GITHUB_REPO || 'genesis-engine',
    });
  }

  private status(args: string[]): number {
    const numberStr = args[0];

    if (!numberStr) {
      process.stderr.write('references status: reference number required\n');
      process.stderr.write('Usage: genesis ref status <number>\n');
      return 2;
    }
    if (!/^\d+$/.test(numberStr)) {
      process.stderr.write(`references status: "${numberStr}" is not a reference number\n`);
      return 2;
    }

    const ref = new ReferenceStore({ referencesDir: this.referencesDir }).getReference(
      Number.parseInt(numberStr, 10),
    );
    if (!ref) {
      process.stderr.write(`Reference ${numberStr} not found\n`);
      return 1;
    }

    process.stdout.write(`Reference ${String(ref.number).padStart(2, '0')}: ${ref.name}\n`);
    process.stdout.write(`Status: ${ref.status}\n`);
    process.stdout.write(`Added: ${ref.addedAt}\n`);
    process.stdout.write(`Image: ${ref.imageFile}\n`);
    process.stdout.write(`Brief: ${ref.briefFile}\n`);
    if (ref.issueNumbers.length > 0) {
      process.stdout.write(`Issues: ${ref.issueNumbers.map((n) => `#${n}`).join(', ')}\n`);
    }
    return 0;
  }

  private printUsage(): void {
    process.stdout.write(`Usage:
  genesis ref list
  genesis ref add <image> [--note "..."] [--local]
  genesis ref status <number>
`);
  }
}
