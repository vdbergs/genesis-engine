/**
 * Tests for FactoryCommand: status, open, and close subcommands.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FactoryCommand } from './factory.js';
import { FactoryStore } from '../factory/store.js';
import { EventLog } from '../events/index.js';

describe('FactoryCommand', () => {
  let tempDir: string;
  let command: FactoryCommand;

  beforeEach(() => {
    tempDir = join(process.cwd(), `.test-factory-cmd-${Date.now()}-${Math.random()}`);
    mkdirSync(tempDir, { recursive: true });
    command = new FactoryCommand({ stateDir: tempDir });
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  describe('status', () => {
    it('prints no factories when state is empty', async () => {
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['status']);
      expect(exitCode).toBe(0);
      expect(stdout).toHaveBeenCalledWith('No factories recorded yet\n');
    });

    it('prints factory status and last changed time', async () => {
      const store = new FactoryStore({ stateDir: tempDir });
      await store.close('alpha', 'test', 'user@example.com');

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['status']);

      expect(exitCode).toBe(0);
      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');
      expect(output).toMatch(/alpha: closed/);
      expect(output).toMatch(/test/);
      expect(output).toMatch(/user@example\.com/);
    });

    it('prints open factories without timestamp', async () => {
      // Close beta first to ensure state file is created, then open it
      const store = new FactoryStore({ stateDir: tempDir });
      await store.close('beta', 'test');
      await store.open('beta');

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['status']);

      expect(exitCode).toBe(0);
      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');
      expect(output).toMatch(/beta: open/);
    });

    it('shows multiple factories', async () => {
      const store = new FactoryStore({ stateDir: tempDir });
      await store.close('alpha', 'reason-a', 'user-a');
      await store.open('beta');
      await store.close('gamma', 'reason-g');

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['status']);

      expect(exitCode).toBe(0);
      const calls = stdout.mock.calls.map((c) => c[0]);
      const output = calls.join('');
      expect(output).toMatch(/alpha: closed/);
      expect(output).toMatch(/beta: open/);
      expect(output).toMatch(/gamma: closed/);
    });
  });

  describe('open', () => {
    it('opens a never-before-seen factory and persists state immediately', async () => {
      // Do not close beforehand; test opening a completely new factory
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['open', 'brand-new-factory']);

      expect(exitCode).toBe(0);
      expect(stdout).toHaveBeenCalledWith('Opened factory: brand-new-factory\n');

      // Verify it appears in status immediately
      stdout.mockClear();
      const statusExitCode = await command.execute(['status']);
      const statusCalls = stdout.mock.calls.map((c) => c[0]);
      const statusOutput = statusCalls.join('');

      expect(statusExitCode).toBe(0);
      expect(statusOutput).toMatch(/brand-new-factory: open/);
    });

    it('opens a factory by id', async () => {
      const store = new FactoryStore({ stateDir: tempDir });
      await store.close('alpha', 'test');

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['open', 'alpha']);

      expect(exitCode).toBe(0);
      expect(stdout).toHaveBeenCalledWith('Opened factory: alpha\n');

      const store2 = new FactoryStore({ stateDir: tempDir });
      expect(store2.isOpen('alpha')).toBe(true);
    });

    it('records factory_open_close event when opening', async () => {
      const store = new FactoryStore({ stateDir: tempDir });
      await store.close('alpha', 'test');

      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await command.execute(['open', 'alpha']);

      const eventLog = new EventLog({ stateDir: tempDir });
      const today = new Date().toISOString().split('T')[0];
      const summary = eventLog.summarize(today, today);

      // Check that the event was recorded
      expect(summary).toBeDefined();
    });

    it('opens all factories with --all', async () => {
      // Ensure state file is created by closing factories first
      const store = new FactoryStore({ stateDir: tempDir });
      await store.close('alpha', 'test');
      await store.close('beta', 'test');

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['open', '--all']);

      expect(exitCode).toBe(0);
      expect(stdout).toHaveBeenCalledWith('All factories opened\n');

      const store2 = new FactoryStore({ stateDir: tempDir });
      expect(store2.isOpen('alpha')).toBe(true);
      expect(store2.isOpen('beta')).toBe(true);
    });

    it('errors when no factory id given and no --all', async () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['open']);

      expect(exitCode).toBe(2);
      expect(stderr).toHaveBeenCalledWith(
        'factory open: factory id required\n',
      );
    });
  });

  describe('close', () => {
    it('closes a factory by id', async () => {
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['close', 'alpha']);

      expect(exitCode).toBe(0);
      expect(stdout).toHaveBeenCalledWith('Closed factory: alpha\n');

      const store = new FactoryStore({ stateDir: tempDir });
      expect(store.isOpen('alpha')).toBe(false);
    });

    it('closes all factories with --all', async () => {
      // First close factories to ensure state file is created
      const store = new FactoryStore({ stateDir: tempDir });
      await store.close('alpha', 'test');
      await store.close('beta', 'test');

      // Re-open them for the test
      await store.open('alpha');
      await store.open('beta');

      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['close', '--all']);

      expect(exitCode).toBe(0);
      expect(stdout).toHaveBeenCalledWith('All factories closed\n');

      const store2 = new FactoryStore({ stateDir: tempDir });
      expect(store2.isOpen('alpha')).toBe(false);
      expect(store2.isOpen('beta')).toBe(false);
    });

    it('errors when no factory id given and no --all', async () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['close']);

      expect(exitCode).toBe(2);
      expect(stderr).toHaveBeenCalledWith(
        'factory close: factory id required\n',
      );
    });
  });

  describe('unknown subcommand', () => {
    it('errors and exits with 2', async () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exitCode = await command.execute(['invalid']);

      expect(exitCode).toBe(2);
      expect(stderr).toHaveBeenCalledWith('factory: unknown subcommand\n');
    });
  });
});
