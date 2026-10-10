/**
 * The scheduled tasks that keep Genesis running on this PC without a terminal tab: one list that
 * tools/install-genesis-tasks.ps1 registers (through `genesis task-definitions`) and
 * `genesis check` reports on. GenesisHeadroom is separate (tools/headroom-service.ps1) and is
 * never part of this list, so `-Uninstall` cannot remove it.
 */

import { win32 } from 'node:path';

export interface TaskDefinition {
  name: string;
  description: string;
  /** What the task runs, relative to the repo root. */
  command: string;
  /** The task starts when its user logs on. */
  trigger: 'logon';
  restartOnFailure: { count: number; intervalMinutes: number };
}

/** A task as the install script registers it: paths made absolute for one repo root. */
export interface TaskRegistration {
  name: string;
  description: string;
  /** The program to run, and its arguments (hidden window, output appended to the log). */
  execute: string;
  argument: string;
  workingFolder: string;
  logFile: string;
  trigger: 'logon';
  restartCount: number;
  restartIntervalMinutes: number;
}

// Count and interval as tools/headroom-service.ps1.
const RESTART = { count: 999, intervalMinutes: 1 };

const POWERSHELL_FILE = 'powershell -NoProfile -ExecutionPolicy Bypass -File';

export const TASKS: readonly TaskDefinition[] = [
  {
    name: 'GenesisRun',
    description: 'Genesis supervisor: genesis run, the view and the token-test Headroom',
    command: `${POWERSHELL_FILE} tools/start-genesis.ps1`,
    trigger: 'logon',
    restartOnFailure: RESTART,
  },
  {
    name: 'GenesisGateway',
    description: 'Genesis phone gateway (tools/headroom-lan, genesis profile)',
    command: `${POWERSHELL_FILE} tools/headroom-lan/start-gateway.ps1 --profile genesis`,
    trigger: 'logon',
    restartOnFailure: RESTART,
  },
  {
    name: 'GenesisUsageGuard',
    description: 'Genesis usage guard (tools/usage-guard.py)',
    command: 'python tools/usage-guard.py',
    trigger: 'logon',
    restartOnFailure: RESTART,
  },
];

/** The log file of a task, under `.state/logs` in the repo root. */
export function taskLogFile(repoRoot: string, name: string): string {
  return win32.join(repoRoot, '.state', 'logs', `${name}.log`);
}

/** Each task made absolute for `repoRoot`: run in the repo, hidden, output appended to its log. */
export function renderRegistration(repoRoot: string, tasks: readonly TaskDefinition[] = TASKS): TaskRegistration[] {
  return tasks.map((task) => {
    const logFile = taskLogFile(repoRoot, task.name);
    return {
      name: task.name,
      description: task.description,
      execute: 'powershell.exe',
      argument: `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "${task.command} *>> '${logFile}'"`,
      workingFolder: repoRoot,
      logFile,
      trigger: task.trigger,
      restartCount: task.restartOnFailure.count,
      restartIntervalMinutes: task.restartOnFailure.intervalMinutes,
    };
  });
}

/** The task names `-Uninstall` removes: exactly the ones in the list. */
export function uninstallNames(tasks: readonly TaskDefinition[] = TASKS): string[] {
  return tasks.map((task) => task.name);
}
