/**
 * CLI: answer approval requests from agents.
 *
 * `genesis approvals [list] [--all] [--json]` shows pending requests (all with --all).
 * `genesis approvals show <id>` prints one request in full.
 * `genesis approvals approve <id>` / `genesis approvals deny <id> [--reason <text>]` decide it.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { EventLog } from '../events/index.js';
import { ApprovalPolicy } from '../approvals/policy.js';
import { DEFAULT_APPROVALS } from '../approvals/defaults.js';
import { ApprovalStore } from '../approvals/store.js';
import { Approvals } from '../approvals/service.js';
import type { ApprovalRequest } from '../approvals/types.js';

export interface ApprovalsCommandOptions {
  stateDir?: string;
}

function formatRequest(r: ApprovalRequest): string {
  const where = r.issue === undefined ? r.factory : `${r.factory} #${r.issue}`;
  const lines = [
    `${r.id}  [${r.status}]  ${where}  asked by ${r.requestedBy}  ${new Date(r.createdAt).toISOString()}`,
    `  action: ${r.summary}`,
    `  why:    ${r.why}`,
  ];
  if (r.diff) lines.push('  diff:', ...r.diff.split('\n').map((l) => `    ${l}`));
  if (r.decidedAt !== undefined) {
    const note = r.note ? ` (${r.note})` : '';
    lines.push(`  decided: ${r.status} by ${r.decidedBy} via ${r.via} at ${new Date(r.decidedAt).toISOString()}${note}`);
  }
  return lines.join('\n');
}

export class ApprovalsCommand {
  private readonly approvals: Approvals;

  constructor(options: ApprovalsCommandOptions = {}) {
    const stateDir = options.stateDir ?? join(homedir(), '.genesis', 'state');
    this.approvals = new Approvals({
      // Deciding and listing never evaluate rules; the server holds the real policy.
      policy: new ApprovalPolicy(DEFAULT_APPROVALS),
      store: new ApprovalStore({ stateDir }),
      events: new EventLog({ stateDir }),
    });
  }

  async execute(args: string[]): Promise<number> {
    const [subcommand = 'list', ...rest] = args;
    try {
      switch (subcommand) {
        case 'list':
          return this.list(rest);
        case 'show':
          return this.show(rest);
        case 'approve':
          return this.decide('approve', rest);
        case 'deny':
          return this.decide('deny', rest);
        default:
          process.stderr.write('approvals: unknown subcommand\n');
          this.printUsage();
          return 2;
      }
    } catch (error) {
      process.stderr.write(`approvals error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  private list(args: string[]): number {
    const all = args.includes('--all');
    const requests = this.approvals.list(all ? {} : { status: 'pending' });
    if (args.includes('--json')) {
      process.stdout.write(`${JSON.stringify(requests, null, 2)}\n`);
      return 0;
    }
    if (requests.length === 0) {
      process.stdout.write(all ? 'No approval requests\n' : 'Nothing is waiting for you\n');
      return 0;
    }
    process.stdout.write(`${requests.map(formatRequest).join('\n\n')}\n`);
    return 0;
  }

  private show(args: string[]): number {
    const id = args[0];
    if (!id) {
      this.printUsage();
      return 2;
    }
    const request = this.approvals.get(id);
    if (!request) {
      process.stderr.write(`approvals: no request ${id}\n`);
      return 1;
    }
    process.stdout.write(`${formatRequest(request)}\n`);
    return 0;
  }

  private decide(decision: 'approve' | 'deny', args: string[]): number {
    const id = args.find((a) => !a.startsWith('--'));
    if (!id) {
      this.printUsage();
      return 2;
    }
    const reasonAt = args.indexOf('--reason');
    const note = reasonAt >= 0 ? args.slice(reasonAt + 1).join(' ') || undefined : undefined;

    const result = this.approvals.decide(id, decision, 'cli', note);
    if (!result.ok) {
      const why =
        result.reason === 'not_found'
          ? `no request ${id}`
          : `${id} was already ${result.request?.status}`;
      process.stderr.write(`approvals: ${why}\n`);
      return 1;
    }
    process.stdout.write(`${decision === 'approve' ? 'Approved' : 'Denied'} ${id}\n`);
    return 0;
  }

  private printUsage(): void {
    process.stdout.write(`Usage:
  genesis approvals [list] [--all] [--json]
  genesis approvals show <id>
  genesis approvals approve <id>
  genesis approvals deny <id> [--reason <text>]
`);
  }
}
