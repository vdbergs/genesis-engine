import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderRegistration, TASKS, uninstallNames } from './definitions.js';

const ROOT = 'E:\\SoftwareFactory';

describe('task definitions', () => {
  it('lists exactly the three Genesis tasks', () => {
    expect(TASKS.map((task) => task.name)).toEqual(['GenesisRun', 'GenesisGateway', 'GenesisUsageGuard']);
  });

  it('runs the supervisor wrapper, the genesis gateway profile and the usage guard', () => {
    const commands = Object.fromEntries(TASKS.map((task) => [task.name, task.command]));
    expect(commands.GenesisRun).toMatch(/tools\/start-genesis\.ps1$/);
    expect(commands.GenesisGateway).toMatch(/tools\/headroom-lan\/start-gateway\.ps1 --profile genesis$/);
    expect(commands.GenesisUsageGuard).toBe('python tools/usage-guard.py');
  });

  it('registers each task at logon, in the repo, hidden, restarting on failure, logging to .state/logs', () => {
    const rendered = renderRegistration(ROOT);
    expect(rendered).toHaveLength(3);
    for (const task of rendered) {
      expect(task.trigger).toBe('logon');
      expect(task.workingFolder).toBe(ROOT);
      expect(task.restartCount).toBeGreaterThan(0);
      expect(task.restartIntervalMinutes).toBeGreaterThan(0);
      expect(task.logFile).toBe(`${ROOT}\\.state\\logs\\${task.name}.log`);
      expect(task.execute).toBe('powershell.exe');
      expect(task.argument).toContain('-WindowStyle Hidden');
      expect(task.argument).toContain(`*>> '${task.logFile}'`);
    }
  });

  it('-Uninstall removes exactly the listed tasks, never GenesisHeadroom', () => {
    expect(uninstallNames()).toEqual(TASKS.map((task) => task.name));
    expect(uninstallNames()).not.toContain('GenesisHeadroom');
  });

  it('the install script takes -Uninstall, reads the shared list and does not name GenesisHeadroom', () => {
    const script = readFileSync(join(__dirname, '..', '..', 'tools', 'install-genesis-tasks.ps1'), 'utf8');
    expect(script).toContain('$Uninstall');
    expect(script).toContain('task-definitions');
    expect(script).toContain('Unregister-ScheduledTask');
    expect(script).not.toMatch(/-TaskName\s+'Genesis/);
    expect(script).not.toMatch(/Unregister-ScheduledTask\s+-TaskName\s+'GenesisHeadroom'/);
  });
});
