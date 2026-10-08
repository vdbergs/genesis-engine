/**
 * CLI: the local board (local-first; docs/local-first-workflow.md).
 *
 * `genesis board list [<column>]`        tickets by column (ideas, backlog, in-progress, review,
 *                                        needs-you, parked, warehouse, shipped)
 * `genesis board show <n>`               a ticket with its comments (reviewer and critic notes)
 * `genesis board add <title> [--body <text>] [--idea]`
 * `genesis board move <n> <column>`      ideas | backlog | parked | rejected
 * `genesis board import <issues.json> [--reserve <n>]`
 *                                        import `gh issue list --json number,title,body,labels,state`
 *                                        output, keeping the numbers; --reserve continues numbering after n
 * `genesis board fly`                    fly the plane now (verify main, push it to GitHub)
 */

import { readFileSync } from 'node:fs';
import { boardColumn, IDEA_LABEL, type BoardColumn, type LocalBoard } from '../board/index.js';
import { runFlight, type FlightOptions } from '../board/flight.js';

export interface BoardCommandOptions {
  board: LocalBoard;
  /** For `fly`. */
  flight?: Omit<FlightOptions, 'board'>;
  out?: (text: string) => void;
  err?: (text: string) => void;
}

const COLUMNS: BoardColumn[] = ['ideas', 'backlog', 'in-progress', 'review', 'needs-you', 'parked', 'warehouse', 'shipped'];

interface GhIssue {
  number: number;
  title: string;
  body?: string;
  labels?: Array<{ name: string } | string>;
  state?: string;
}

export class BoardCommand {
  private readonly board: LocalBoard;
  private readonly out: (text: string) => void;
  private readonly err: (text: string) => void;

  constructor(private readonly options: BoardCommandOptions) {
    this.board = options.board;
    this.out = options.out ?? ((t) => process.stdout.write(t));
    this.err = options.err ?? ((t) => process.stderr.write(t));
  }

  async execute(args: string[]): Promise<number> {
    const [sub = 'list', ...rest] = args;
    try {
      switch (sub) {
        case 'list':
          return this.list(rest[0] as BoardColumn | undefined);
        case 'show':
          return this.show(Number(rest[0]));
        case 'add':
          return this.add(rest);
        case 'move':
          return await this.move(Number(rest[0]), rest[1]);
        case 'import':
          return this.importIssues(rest);
        case 'fly':
          return await this.fly();
        default:
          this.err(`board: unknown subcommand "${sub}"\n`);
          return 2;
      }
    } catch (error) {
      this.err(`board error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  private list(only?: BoardColumn): number {
    const tickets = this.board.list('issue');
    for (const column of COLUMNS) {
      if (only && column !== only) continue;
      const items = tickets.filter((t) => boardColumn(t) === column);
      if (items.length === 0 && !only) continue;
      this.out(`\n${column.toUpperCase()} (${items.length})\n`);
      for (const t of items) this.out(`  #${t.number}  ${t.title}\n`);
    }
    return 0;
  }

  private show(number: number): number {
    const t = this.board.get(number);
    if (!t) {
      this.err(`board: #${number} is not on the board\n`);
      return 1;
    }
    this.out(`#${t.number} ${t.title}  [${boardColumn(t)}]  labels: ${t.labels.join(', ') || '-'}\n\n${t.body}\n`);
    for (const c of this.board.comments(number)) this.out(`\n--- ${c.author}, ${new Date(c.createdAt).toISOString()}\n${c.body}\n`);
    return 0;
  }

  private add(args: string[]): number {
    const flag = (name: string): string | undefined => {
      const at = args.indexOf(name);
      return at >= 0 ? args[at + 1] : undefined;
    };
    const title = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--body').join(' ').trim();
    const t = this.board.addTicket({ title, body: flag('--body') ?? '', labels: args.includes('--idea') ? [IDEA_LABEL] : [], source: 'owner' });
    this.out(`Added #${t.number} to ${boardColumn(t)}\n`);
    return 0;
  }

  private async move(number: number, to: string | undefined): Promise<number> {
    const t = this.board.get(number);
    if (!t) {
      this.err(`board: #${number} is not on the board\n`);
      return 1;
    }
    const without = (labels: string[]) => t.labels.filter((l) => !labels.includes(l));
    switch (to) {
      case 'ideas':
        this.board.setLabels(number, [...without(['needs-you', 'genesis:parked']), IDEA_LABEL]);
        break;
      case 'backlog':
        this.board.setLabels(number, without([IDEA_LABEL, 'needs-you', 'genesis:parked']));
        this.board.setState(number, 'open');
        break;
      case 'parked':
        this.board.setLabels(number, [...without([]), 'needs-you', 'genesis:parked']);
        break;
      case 'rejected':
        this.board.setState(number, 'closed');
        this.board.addComment(number, 'owner', 'Rejected.');
        break;
      default:
        this.err('board: move to ideas, backlog, parked or rejected\n');
        return 2;
    }
    this.out(`#${number} is now in ${boardColumn(this.board.get(number)!)}\n`);
    return 0;
  }

  private importIssues(args: string[]): number {
    const file = args[0];
    if (!file) {
      this.err('board: import needs a JSON file from `gh issue list --json number,title,body,labels,state`\n');
      return 2;
    }
    const issues = JSON.parse(readFileSync(file, 'utf8')) as GhIssue[];
    let imported = 0;
    for (const issue of issues) {
      if (this.board.get(issue.number)) continue;
      const labels = (issue.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name));
      this.board.addTicket({
        number: issue.number,
        title: issue.title,
        body: issue.body ?? '',
        labels,
        state: issue.state?.toLowerCase() === 'closed' ? 'closed' : 'open',
        source: `github#${issue.number}`,
      });
      imported += 1;
    }
    const reserveAt = args.indexOf('--reserve');
    if (reserveAt >= 0) this.board.reserveNumbersUpTo(Number(args[reserveAt + 1]));
    this.out(`Imported ${imported} ticket(s)\n`);
    return 0;
  }

  private async fly(): Promise<number> {
    if (!this.options.flight) {
      this.err('board: flights need the local tracker and flight settings in genesis.config.yaml\n');
      return 1;
    }
    const flight = await runFlight({ ...this.options.flight, board: this.board });
    this.out(`Flight ${flight.id}: ${flight.status}. ${flight.message}\n`);
    return flight.status === 'grounded' ? 1 : 0;
  }
}
