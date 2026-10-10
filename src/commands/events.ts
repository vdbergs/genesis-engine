/**
 * CLI: events summary command.
 *
 * `genesis events summary [--since <ISO date>] [--json]` prints the EventLog summary
 * as readable text by default or as JSON.
 *
 * `genesis events audit-facts [--since <ISO date>]` prints the facts the auditor counts for
 * that period (sessions, plan verdicts and rejects by reason, needs-you, CI), with no model call.
 */

import { EventLog } from '../events/index.js';
import { formatAuditFacts, gatherAuditFacts } from '../audit/facts.js';
import { boardDbPath } from '../board/index.js';
import { StaffLog } from '../staff/index.js';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SummaryResult } from '../events/index.js';

export interface EventsCommandOptions {
  stateDir?: string;
}

export class EventsCommand {
  private stateDir: string;

  constructor(options: EventsCommandOptions = {}) {
    this.stateDir =
      options.stateDir ?? join(homedir(), '.genesis', 'state');
  }

  async execute(args: string[]): Promise<number> {
    const [subcommand, ...rest] = args;

    try {
      if (subcommand === 'summary') {
        return await this.summary(rest);
      } else if (subcommand === 'audit-facts') {
        return this.auditFacts(rest);
      } else {
        process.stderr.write('events: unknown subcommand\n');
        this.printUsage();
        return 2;
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      process.stderr.write(`events error: ${message}\n`);
      return 1;
    }
  }

  private async summary(args: string[]): Promise<number> {
    let sinceDate: string | undefined;
    let asJson = false;

    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--since' && i + 1 < args.length) {
        sinceDate = args[i + 1];
        i += 1;
      } else if (args[i] === '--json') {
        asJson = true;
      }
    }

    // Determine date range: from --since (or last 14 days) to today
    const today = new Date().toISOString().split('T')[0];
    const from =
      sinceDate ??
      new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
        .toISOString()
        .split('T')[0];

    // Validate date format (YYYY-MM-DD)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) {
      process.stderr.write(
        'invalid date format for --since: must be YYYY-MM-DD\n',
      );
      return 2;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
      process.stderr.write('internal error: invalid today date\n');
      return 1;
    }

    const eventLog = new EventLog({ stateDir: this.stateDir });
    const summary = eventLog.summarize(from, today);

    if (asJson) {
      return this.printJson(summary);
    } else {
      return this.printText(summary);
    }
  }

  private auditFacts(args: string[]): number {
    const at = args.indexOf('--since');
    const from = at >= 0 ? args[at + 1] : undefined;
    if (from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
      process.stderr.write('invalid date format for --since: must be YYYY-MM-DD\n');
      return 2;
    }
    const until = Date.now();
    const since = from ? Date.parse(`${from}T00:00:00Z`) : until - 14 * 24 * 60 * 60 * 1000;

    const eventLog = new EventLog({ stateDir: this.stateDir });
    const dbPath = boardDbPath(this.stateDir);
    const db = existsSync(dbPath) ? new DatabaseSync(dbPath) : undefined;
    try {
      const staff = db ? new StaffLog({ db }) : undefined;
      process.stdout.write(`${formatAuditFacts(gatherAuditFacts({ eventLog, staff, since, until }))}\n`);
    } finally {
      db?.close();
    }
    return 0;
  }

  private printJson(summary: SummaryResult): number {
    const output = {
      callsPerRoleModel: summary.callsPerRoleModel,
      tokensPerModel: summary.tokensPerModel,
      issuesPerRung: Object.entries(summary.issuesPerRung).reduce(
        (acc, [rung, set]) => {
          acc[rung] = Array.from(set);
          return acc;
        },
        {} as Record<string, number[]>,
      ),
      passRatePerRung: summary.passRatePerRung,
    };

    process.stdout.write(JSON.stringify(output, null, 2));
    process.stdout.write('\n');
    return 0;
  }

  private printText(summary: SummaryResult): number {
    const lines: string[] = [];

    lines.push('=== Model Calls by Role and Model ===');
    if (Object.keys(summary.callsPerRoleModel).length === 0) {
      lines.push('(no calls)');
    } else {
      for (const [role, models] of Object.entries(
        summary.callsPerRoleModel,
      )) {
        for (const [model, count] of Object.entries(models)) {
          lines.push(`  ${role} / ${model}: ${count}`);
        }
      }
    }

    lines.push('');
    lines.push('=== Tokens per Model ===');
    if (Object.keys(summary.tokensPerModel).length === 0) {
      lines.push('(no tokens)');
    } else {
      for (const [model, tokens] of Object.entries(
        summary.tokensPerModel,
      )) {
        lines.push(`  ${model}: ${tokens}`);
      }
    }

    lines.push('');
    lines.push('=== Escalations by Rung ===');
    if (Object.keys(summary.issuesPerRung).length === 0) {
      lines.push('(no escalations)');
    } else {
      for (const rung of Object.keys(summary.issuesPerRung)
        .map(Number)
        .sort((a, b) => a - b)) {
        const issues = summary.issuesPerRung[rung];
        if (issues) {
          const count = issues.size;
          lines.push(`  rung ${rung}: ${count} issue${count === 1 ? '' : 's'}`);
        }
      }
    }

    lines.push('');
    lines.push('=== Pass Rates by Rung ===');
    if (Object.keys(summary.passRatePerRung).length === 0) {
      lines.push('(no verdicts)');
    } else {
      for (const rung of Object.keys(summary.passRatePerRung)
        .map(Number)
        .sort((a, b) => a - b)) {
        const rate = summary.passRatePerRung[rung];
        if (rate !== undefined) {
          const percent = Math.round(rate * 100);
          lines.push(`  rung ${rung}: ${percent}%`);
        }
      }
    }

    process.stdout.write(lines.join('\n'));
    process.stdout.write('\n');
    return 0;
  }

  private printUsage(): void {
    process.stdout.write(`Usage:
  genesis events summary [--since <YYYY-MM-DD>] [--json]
  genesis events audit-facts [--since <YYYY-MM-DD>]
`);
  }
}
