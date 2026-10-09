/**
 * CLI: manage CEO proposals.
 *
 * `genesis ceo list` shows pending proposals.
 * `genesis ceo approve <id>` approves a proposal and files it as an issue.
 * `genesis ceo reject <id> [--reason <text>]` rejects a proposal.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approveProposal, rejectProposal, ProposalStateError, ProposalStore, type StoredProposal } from '../ceo/index.js';
import type { GitHubClient } from '../github/types.js';

export interface CeoCommandOptions {
  /** Defaults to the `.state` directory `genesis serve` and `genesis run` use. */
  stateDir?: string;
  /** Files the issue on approve; without it approve explains it needs GitHub access. */
  github?: GitHubClient;
  /** Called when a proposal is filed or rejected, e.g. to archive its review request. */
  onResolved?: (id: string) => void;
}

function formatProposal(p: StoredProposal): string {
  const status = p.status === 'filed' ? `filed as #${p.issue}` : p.status;
  return [
    `${p.id}  [${status}]  ${p.proposal.title}`,
    `  why: ${p.proposal.why}`,
    `  build: ${p.proposal.build.length} item(s)`,
  ].join('\n');
}

export class CeoCommand {
  private readonly store: ProposalStore;
  private readonly github?: GitHubClient;

  constructor(options: CeoCommandOptions = {}) {
    const stateDir = options.stateDir ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.state');
    this.store = new ProposalStore({ stateDir, onResolved: options.onResolved });
    this.github = options.github;
  }

  async execute(args: string[]): Promise<number> {
    const [subcommand = 'list', ...rest] = args;
    try {
      switch (subcommand) {
        case 'list':
          return this.list();
        case 'approve':
          return await this.approve(rest);
        case 'reject':
          return this.reject(rest);
        default:
          process.stderr.write('ceo: unknown subcommand\n');
          this.printUsage();
          return 2;
      }
    } catch (error) {
      if (error instanceof ProposalStateError) {
        process.stderr.write(`ceo: ${error.message}\n`);
        return 1;
      }
      process.stderr.write(`ceo error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  private list(): number {
    const pending = this.store.list().filter((p) => p.status === 'proposed');
    if (pending.length === 0) {
      process.stdout.write('No pending proposals\n');
      return 0;
    }
    process.stdout.write(`${pending.map(formatProposal).join('\n\n')}\n`);
    return 0;
  }

  private async approve(args: string[]): Promise<number> {
    const id = args[0];
    if (!id) {
      this.printUsage();
      return 2;
    }
    if (!this.store.get(id)) {
      process.stderr.write(`ceo: no proposal ${id}\n`);
      return 1;
    }
    if (!this.github) {
      process.stderr.write('ceo: GITHUB_TOKEN is not set, cannot file the issue\n');
      return 1;
    }
    const filed = await approveProposal(this.store, this.github, id);
    process.stdout.write(`Filed ${id} as issue #${filed?.issue}\n`);
    return 0;
  }

  private reject(args: string[]): number {
    const id = args[0] && !args[0].startsWith('--') ? args[0] : undefined;
    const reasonAt = args.indexOf('--reason');
    const reason = reasonAt >= 0 ? args.slice(reasonAt + 1).join(' ') || undefined : undefined;
    if (!id) {
      this.printUsage();
      return 2;
    }
    if (!rejectProposal(this.store, id, reason)) {
      process.stderr.write(`ceo: no proposal ${id}\n`);
      return 1;
    }
    process.stdout.write(`Rejected ${id}\n`);
    return 0;
  }

  private printUsage(): void {
    process.stdout.write(`Usage:
  genesis ceo [list]
  genesis ceo approve <id>
  genesis ceo reject <id> [--reason <text>]
`);
  }
}
