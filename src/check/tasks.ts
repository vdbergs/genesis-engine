/**
 * The Tasks line for `genesis check`: whether each Genesis scheduled task (src/tasks/definitions.ts)
 * is registered and running, with the fix for one that is not. A warning, never a failure: the
 * supervisor runs `genesis check` at startup, and a missing task must not stop Genesis starting.
 * The scheduler lookup is injected, so tests use fakes.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CheckResult } from './index.js';
import { TASKS } from '../tasks/definitions.js';

export interface TaskState {
  registered: boolean;
  running: boolean;
}

/** Looks up the named tasks in the scheduler. */
export type TaskQuery = (names: string[]) => Promise<Record<string, TaskState>>;

const run = promisify(execFile);

/** The real lookup: `Get-ScheduledTask` through PowerShell (Windows only). */
export const queryScheduledTasks: TaskQuery = async (names) => {
  const result: Record<string, TaskState> = {};
  for (const name of names) result[name] = { registered: false, running: false };
  if (process.platform !== 'win32') return result;
  const list = names.map((name) => `'${name}'`).join(',');
  const { stdout } = await run(
    'powershell',
    ['-NoProfile', '-Command', `@(Get-ScheduledTask -TaskName ${list} -ErrorAction SilentlyContinue | ForEach-Object { @{ name = $_.TaskName; state = [string]$_.State } }) | ConvertTo-Json -Compress`],
    { timeout: 15_000 },
  );
  const parsed = JSON.parse(stdout.trim() || '[]') as { name: string; state: string } | { name: string; state: string }[];
  for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
    result[row.name] = { registered: true, running: row.state === 'Running' };
  }
  return result;
};

/**
 * @param query scheduler lookup (injected for tests)
 * @param names the tasks to report on (default: the Genesis tasks)
 */
export async function checkTasks(
  query: TaskQuery = queryScheduledTasks,
  names: string[] = TASKS.map((task) => task.name),
): Promise<CheckResult> {
  let states: Record<string, TaskState>;
  try {
    states = await query(names);
  } catch (error) {
    return { ok: true, warn: true, message: `could not read the scheduled tasks: ${error instanceof Error ? error.message : String(error)}` };
  }
  const missing = names.filter((name) => !states[name]?.registered);
  const stopped = names.filter((name) => states[name]?.registered && !states[name]?.running);
  if (missing.length === 0 && stopped.length === 0) {
    return { ok: true, message: `${names.join(', ')}: registered and running` };
  }
  const parts: string[] = [];
  if (missing.length > 0) parts.push(`not registered: ${missing.join(', ')} (run tools/install-genesis-tasks.ps1)`);
  if (stopped.length > 0) {
    parts.push(`registered but not running: ${stopped.join(', ')} (${stopped.map((name) => `Start-ScheduledTask -TaskName ${name}`).join('; ')})`);
  }
  return { ok: true, warn: true, message: parts.join('; ') };
}
