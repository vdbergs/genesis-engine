/**
 * Who holds a ticket's worktree folder. A dev server, vitest or playwright left running by an
 * earlier run of the ticket locks the folder, and the next worktree setup fails with EPERM or
 * EBUSY (2026-10-09: tickets bounced to the backlog until Claude killed the process by hand).
 * The process lister and the killer are injected, so tests use fakes.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export interface ProcessInfo {
  pid: number;
  command: string;
  /** The working folder, when the lister knows it. */
  cwd?: string;
}

export type ProcessLister = () => Promise<ProcessInfo[]>;

/** A command that starts a dev server, a test run or a browser test. */
const HOLDER_COMMAND = /\b(vite|vitest|playwright|next|webpack|esbuild|tsx|node)\b|npm(\.cmd)?\s+(run\s+)?(dev|start|test)/i;

const normal = (text: string): string => text.replace(/\\/g, '/').toLowerCase();

/** True when `text` names the folder of this ticket's worktree (and not issue-47 for issue-4). */
function inWorktree(text: string, issue: number): boolean {
  return new RegExp(`\\.genesis/worktrees/issue-${issue}(?![0-9])`).test(normal(text));
}

/**
 * The processes holding the ticket's worktree: those whose command line or working folder is under
 * `.genesis/worktrees/issue-N` and whose command looks like a dev server, vitest or playwright,
 * plus any holder (pid) recorded by the earlier run that is still alive.
 */
export async function findWorktreeHolders(issue: number, list: ProcessLister, recorded: number[] = []): Promise<ProcessInfo[]> {
  const processes = await list();
  return processes.filter(
    (p) =>
      p.pid !== process.pid &&
      (recorded.includes(p.pid) || (HOLDER_COMMAND.test(p.command) && (inWorktree(p.command, issue) || (p.cwd !== undefined && inWorktree(p.cwd, issue))))),
  );
}

/** Stop each holder; returns the pids that were stopped (a process already gone counts as stopped). */
export function stopHolders(holders: ProcessInfo[], kill: (pid: number) => void = (pid) => process.kill(pid)): number[] {
  const stopped: number[] = [];
  for (const holder of holders) {
    try {
      kill(holder.pid);
      stopped.push(holder.pid);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') stopped.push(holder.pid);
    }
  }
  return stopped;
}

const run = promisify(execFile);

/** The machine's processes with their command lines (PowerShell on Windows, `ps` elsewhere). */
export const listProcesses: ProcessLister = async () => {
  if (process.platform === 'win32') {
    const { stdout } = await run(
      'powershell',
      ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress'],
      { maxBuffer: 32 * 1024 * 1024 },
    );
    const rows = JSON.parse(stdout || '[]') as { ProcessId: number; CommandLine: string | null } | { ProcessId: number; CommandLine: string | null }[];
    return (Array.isArray(rows) ? rows : [rows]).map((row) => ({ pid: row.ProcessId, command: row.CommandLine ?? '' }));
  }
  const { stdout } = await run('ps', ['-eo', 'pid=,args='], { maxBuffer: 32 * 1024 * 1024 });
  return stdout.split('\n').flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(.*)$/);
    return match ? [{ pid: Number(match[1]), command: match[2]! }] : [];
  });
};
