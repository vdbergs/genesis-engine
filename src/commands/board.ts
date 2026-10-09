/**
 * CLI: the local board (local-first; docs/local-first-workflow.md).
 *
 * `genesis board list [<column>]`        tickets by column (ideas, backlog, planning, plan-review,
 *                                        in-progress, review, critic-review, qa, needs-you, parked,
 *                                        shipped, warehouse, github-sync); `list archive` shows the
 *                                        archived tickets, newest first
 * `genesis board show <n>`               a ticket with its comments (reviewer and critic notes)
 * `genesis board add <title> [--body <text>] [--idea]`
 * `genesis board move <n> <column>`      ideas | backlog | parked | rejected
 * `genesis board import <issues.json> [--reserve <n>]`
 *                                        import `gh issue list --json number,title,body,labels,state`
 *                                        output, keeping the numbers; --reserve continues numbering after n
 * `genesis board snapshot [--keep <n>]`  write a consistent copy of the board (keeps the newest 48)
 * `genesis board restore <snapshot>`     put a snapshot back; refuses while a factory loop runs
 * `genesis board fly`                   fly the plane now (verify main, push it to GitHub)
 */

import { readFileSync } from 'node:fs';
import { boardColumn, type BoardColumn, type LocalBoard } from '../board/index.js';
import { addOwnerTicket, BOARD_COLUMNS, isMoveTarget, moveTicket } from '../board/owner.js';
import { runFlight, type FlightOptions } from '../board/flight.js';
import { DEFAULT_SNAPSHOT_KEEP, restoreBoard, snapshotBoard } from '../board/snapshot.js';
import { localStamp } from '../notify/formatter.js';

export interface BoardCommandOptions {
  board: LocalBoard;
  /** For `fly`. */
  flight?: Omit<FlightOptions, 'board'>;
  /** For `snapshot` and `fly`: where snapshots are written (`<stateDir>/snapshots`). */
  snapshotDir?: string;
  /** Whether the owner signed off the greybox (painterly tickets stay Parked until then); default no. */
  greyboxSignedOff?: () => boolean;
  /** Merged parts of a visual set that wait for the rest of the set: part number to parent number. */
  waitingParts?: () => Record<number, number>;
  out?: (text: string) => void;
  err?: (text: string) => void;
}

const COLUMNS: BoardColumn[] = BOARD_COLUMNS;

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
          return this.list(rest[0] as BoardColumn | 'archive' | undefined);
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
        case 'snapshot':
          return await this.snapshot(rest);
        default:
          this.err(`board: unknown subcommand "${sub}"\n`);
          return 2;
      }
    } catch (error) {
      this.err(`board error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  private list(only?: BoardColumn | 'archive'): number {
    if (only === 'archive') {
      const archived = this.board.listArchive();
      this.out(`\nARCHIVE (${archived.length})\n`);
      for (const t of archived) this.out(`  #${t.number}  ${t.title}\n`);
      return 0;
    }
    const tickets = this.board.list('issue');
    const waiting = this.options.waitingParts?.() ?? {};
    for (const column of COLUMNS) {
      if (only && column !== only) continue;
      const items = tickets.filter((t) => boardColumn(t) === column);
      if (items.length === 0 && !only) continue;
      this.out(`\n${column.toUpperCase()} (${items.length})\n`);
      for (const t of items) {
        const parent = waiting[t.number];
        this.out(`  #${t.number}  ${t.title}${parent === undefined ? '' : `  (done, waiting for the rest of #${parent})`}\n`);
      }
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
    for (const c of this.board.comments(number)) this.out(`\n--- ${c.author}, ${localStamp(c.createdAt)}\n${c.body}\n`);
    return 0;
  }

  private add(args: string[]): number {
    const flag = (name: string): string | undefined => {
      const at = args.indexOf(name);
      return at >= 0 ? args[at + 1] : undefined;
    };
    const title = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--body').join(' ').trim();
    const t = addOwnerTicket(this.board, { title, body: flag('--body') ?? '', idea: args.includes('--idea') });
    this.out(`Added #${t.number} to ${boardColumn(t)}\n`);
    return 0;
  }

  private async move(number: number, to: string | undefined): Promise<number> {
    if (!this.board.get(number)) {
      this.err(`board: #${number} is not on the board\n`);
      return 1;
    }
    if (!isMoveTarget(to)) {
      this.err('board: move to ideas, backlog, parked or rejected\n');
      return 2;
    }
    this.out(`#${number} is now in ${moveTicket(this.board, number, to, { signedOff: this.options.greyboxSignedOff?.() ?? false })}\n`);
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

  private async snapshot(args: string[]): Promise<number> {
    if (!this.options.snapshotDir) {
      this.err('board: no snapshot folder configured\n');
      return 1;
    }
    const at = args.indexOf('--keep');
    const keep = at >= 0 ? Number(args[at + 1]) : DEFAULT_SNAPSHOT_KEEP;
    if (!Number.isInteger(keep) || keep < 1) {
      this.err('board: --keep needs a whole number of at least 1\n');
      return 2;
    }
    const path = await snapshotBoard(this.board, this.options.snapshotDir, { keep });
    this.out(`Snapshot written: ${path}\n`);
    return 0;
  }

  private async fly(): Promise<number> {
    if (!this.options.flight) {
      this.err('board: flights need the local tracker and flight settings in genesis.config.yaml\n');
      return 1;
    }
    const flight = await runFlight({
      snapshotDir: this.options.snapshotDir,
      ...this.options.flight,
      board: this.board,
    });
    if (!flight) {
      this.out('Nothing to ship: flight skipped.\n');
      return 0;
    }
    this.out(`Flight ${flight.id}: ${flight.status}. ${flight.message}\n`);
    return flight.status === 'grounded' ? 1 : 0;
  }
}

export interface RestoreCommandOptions {
  stateDir: string;
  snapshot?: string;
  isAlive?: (pid: number) => boolean;
  out?: (text: string) => void;
  err?: (text: string) => void;
}

// `genesis board restore <snapshot>`: runs with no board open, so no handle is held on board.db.
export async function restoreCommand(options: RestoreCommandOptions): Promise<number> {
  const out = options.out ?? ((t) => process.stdout.write(t));
  const err = options.err ?? ((t) => process.stderr.write(t));
  if (!options.snapshot) {
    err('board: restore needs a snapshot file\n');
    return 2;
  }
  try {
    const { preRestore } = await restoreBoard({
      stateDir: options.stateDir,
      snapshot: options.snapshot,
      isAlive: options.isAlive,
    });
    out(`Board restored from ${options.snapshot}.\n`);
    if (preRestore) out(`The previous board was saved to ${preRestore}\n`);
    return 0;
  } catch (error) {
    err(`board error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
