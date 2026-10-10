import { describe, expect, it } from 'vitest';
import { checkTasks, type TaskQuery } from './tasks.js';

const running = { registered: true, running: true };

describe('checkTasks', () => {
  it('reports all three registered and running as a plain line', async () => {
    const query: TaskQuery = async () => ({ GenesisRun: running, GenesisGateway: running, GenesisUsageGuard: running });
    const result = await checkTasks(query);
    expect(result.ok).toBe(true);
    expect(result.warn).toBeUndefined();
    expect(result.message).toContain('registered and running');
  });

  it('warns about a missing task and names the install script', async () => {
    const query: TaskQuery = async () => ({
      GenesisRun: running,
      GenesisGateway: { registered: false, running: false },
      GenesisUsageGuard: running,
    });
    const result = await checkTasks(query);
    expect(result.ok).toBe(true);
    expect(result.warn).toBe(true);
    expect(result.message).toContain('not registered: GenesisGateway');
    expect(result.message).toContain('tools/install-genesis-tasks.ps1');
  });

  it('warns about a stopped task and gives the Start-ScheduledTask fix', async () => {
    const query: TaskQuery = async () => ({
      GenesisRun: { registered: true, running: false },
      GenesisGateway: running,
      GenesisUsageGuard: running,
    });
    const result = await checkTasks(query);
    expect(result.ok).toBe(true);
    expect(result.warn).toBe(true);
    expect(result.message).toContain('not running: GenesisRun');
    expect(result.message).toContain('Start-ScheduledTask -TaskName GenesisRun');
  });

  it('warns, never fails, when the scheduler cannot be read', async () => {
    const result = await checkTasks(async () => {
      throw new Error('no powershell');
    });
    expect(result).toMatchObject({ ok: true, warn: true });
    expect(result.message).toContain('no powershell');
  });
});
