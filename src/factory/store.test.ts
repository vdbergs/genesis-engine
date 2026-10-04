/**
 * Tests for FactoryStore.
 *
 * Verifies state persistence, graceful stops, and gate behavior.
 */

import { readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { FactoryStore } from './store.js';

describe('FactoryStore', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(process.cwd(), `.test-factory-${Date.now()}-${Math.random()}`);
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it('defaults to all open when state file is missing', async () => {
    const store = new FactoryStore({ stateDir: tempDir });
    expect(store.isOpen('alpha')).toBe(true);
    expect(store.isOpen('beta')).toBe(true);
  });

  it('creates file on first close', async () => {
    const store = new FactoryStore({ stateDir: tempDir });
    await store.close('alpha', 'test-reason', 'user@example.com');

    const filePath = join(tempDir, 'factory.json');
    const content = readFileSync(filePath, 'utf8');
    const state = JSON.parse(content);

    expect(state.factories.alpha).toMatchObject({
      id: 'alpha',
      isOpen: false,
      closedBy: 'user@example.com',
      reason: 'test-reason',
    });
    expect(state.factories.alpha.closedAtMs).toBeGreaterThan(0);
  });

  it('persists state across reload from disk', async () => {
    // Create and close a factory
    const store1 = new FactoryStore({ stateDir: tempDir });
    await store1.close('alpha', 'maintenance', 'admin');

    // Load in a new instance
    const store2 = new FactoryStore({ stateDir: tempDir });
    expect(store2.isOpen('alpha')).toBe(false);
    expect(store2.isOpen('beta')).toBe(true);

    // Open alpha, close beta
    await store2.open('alpha');
    await store2.close('beta', 'paused');

    // Load again
    const store3 = new FactoryStore({ stateDir: tempDir });
    expect(store3.isOpen('alpha')).toBe(true);
    expect(store3.isOpen('beta')).toBe(false);
  });

  it('handles missing state file with logged warning', async () => {
    const logger = { warn: vi.fn() };
    const store = new FactoryStore({
      stateDir: tempDir,
      logger,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Factory state file not found'),
    );
    expect(store.isOpen('alpha')).toBe(true);
  });

  it('handles corrupt state file with logged warning', async () => {
    mkdirSync(tempDir, { recursive: true });
    const filePath = join(tempDir, 'factory.json');
    writeFileSync(filePath, '{ invalid json', 'utf8');

    const logger = { warn: vi.fn() };
    const store = new FactoryStore({
      stateDir: tempDir,
      logger,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to load factory state'),
    );
    expect(store.isOpen('alpha')).toBe(true);
  });

  it('handles valid JSON with missing factories key', async () => {
    mkdirSync(tempDir, { recursive: true });
    const filePath = join(tempDir, 'factory.json');
    writeFileSync(filePath, '{}', 'utf8');

    const logger = { warn: vi.fn() };
    const store = new FactoryStore({
      stateDir: tempDir,
      logger,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to load factory state'),
    );
    expect(store.isOpen('alpha')).toBe(true);
  });

  it('handles valid JSON with factories as null', async () => {
    mkdirSync(tempDir, { recursive: true });
    const filePath = join(tempDir, 'factory.json');
    writeFileSync(filePath, '{"factories": null}', 'utf8');

    const logger = { warn: vi.fn() };
    const store = new FactoryStore({
      stateDir: tempDir,
      logger,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to load factory state'),
    );
    expect(store.isOpen('alpha')).toBe(true);
  });

  it('handles valid JSON with factories as array', async () => {
    mkdirSync(tempDir, { recursive: true });
    const filePath = join(tempDir, 'factory.json');
    writeFileSync(filePath, '{"factories": []}', 'utf8');

    const logger = { warn: vi.fn() };
    const store = new FactoryStore({
      stateDir: tempDir,
      logger,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to load factory state'),
    );
    expect(store.isOpen('alpha')).toBe(true);
  });

  it('handles valid JSON that is not an object', async () => {
    mkdirSync(tempDir, { recursive: true });
    const filePath = join(tempDir, 'factory.json');
    writeFileSync(filePath, '[]', 'utf8');

    const logger = { warn: vi.fn() };
    const store = new FactoryStore({
      stateDir: tempDir,
      logger,
    });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to load factory state'),
    );
    expect(store.isOpen('alpha')).toBe(true);
  });

  it('calls graceful stopper once when closing', async () => {
    const stopper = {
      requestStop: vi.fn().mockResolvedValue(undefined),
    };
    const store = new FactoryStore({
      stateDir: tempDir,
      gracefulStopper: stopper,
    });

    await store.close('alpha', 'test');

    expect(stopper.requestStop).toHaveBeenCalledOnce();
    expect(stopper.requestStop).toHaveBeenCalledWith('alpha', 'test');
  });

  it('closing already-closed factory is a no-op on stopper', async () => {
    const stopper = {
      requestStop: vi.fn().mockResolvedValue(undefined),
    };
    const store = new FactoryStore({
      stateDir: tempDir,
      gracefulStopper: stopper,
    });

    await store.close('alpha', 'reason1');
    expect(stopper.requestStop).toHaveBeenCalledOnce();

    // Close again: stopper should not be called
    await store.close('alpha', 'reason2');
    expect(stopper.requestStop).toHaveBeenCalledOnce();

    // Verify state is unchanged (first reason sticks)
    const filePath = join(tempDir, 'factory.json');
    const content = JSON.parse(readFileSync(filePath, 'utf8'));
    expect(content.factories.alpha.reason).toBe('reason1');
  });

  it('closeAll covers every known factory', async () => {
    const stopper = {
      requestStop: vi.fn().mockResolvedValue(undefined),
    };
    const store = new FactoryStore({
      stateDir: tempDir,
      gracefulStopper: stopper,
    });

    // Touch some factories
    await store.close('alpha', 'init');
    await store.open('beta', );
    await store.close('gamma', 'init');

    stopper.requestStop.mockClear();

    // Close all
    await store.closeAll('maintenance', 'admin');

    // All should be called (alpha and gamma are already closed, so only beta gets the stop call)
    expect(stopper.requestStop).toHaveBeenCalledOnce();
    expect(stopper.requestStop).toHaveBeenCalledWith('beta', 'maintenance');

    // Verify all are closed
    expect(store.isOpen('alpha')).toBe(false);
    expect(store.isOpen('beta')).toBe(false);
    expect(store.isOpen('gamma')).toBe(false);
  });

  it('openAll opens every known factory', async () => {
    const store = new FactoryStore({ stateDir: tempDir });

    await store.close('alpha', 'test');
    await store.close('beta', 'test');
    await store.close('gamma', 'test');

    await store.openAll();

    expect(store.isOpen('alpha')).toBe(true);
    expect(store.isOpen('beta')).toBe(true);
    expect(store.isOpen('gamma')).toBe(true);
  });

  it('isOpen returns true for unknown factories', async () => {
    const store = new FactoryStore({ stateDir: tempDir });
    expect(store.isOpen('unknown')).toBe(true);
  });

  it('canStartNewIssue returns false when factory is closed', async () => {
    const store = new FactoryStore({ stateDir: tempDir });

    expect(store.canStartNewIssue('alpha')).toBe(true);

    await store.close('alpha', 'closed');

    expect(store.canStartNewIssue('alpha')).toBe(false);
  });

  it('canStartNewIssue returns true when factory is open', async () => {
    const store = new FactoryStore({ stateDir: tempDir });

    await store.close('alpha', 'closed');
    expect(store.canStartNewIssue('alpha')).toBe(false);

    await store.open('alpha');
    expect(store.canStartNewIssue('alpha')).toBe(true);
  });

  it('canStartNewIssue returns true for unknown factories', async () => {
    const store = new FactoryStore({ stateDir: tempDir });
    expect(store.canStartNewIssue('unknown')).toBe(true);
  });

  it('uses custom filename', async () => {
    const store = new FactoryStore({
      stateDir: tempDir,
      filename: 'custom-factory.json',
    });

    await store.close('alpha', 'test');

    const filePath = join(tempDir, 'custom-factory.json');
    const content = JSON.parse(readFileSync(filePath, 'utf8'));
    expect(content.factories.alpha.isOpen).toBe(false);
  });

  it('creates nested directories if needed', async () => {
    const nestedDir = join(tempDir, 'nested', 'deep', 'path');
    const store = new FactoryStore({ stateDir: nestedDir });

    await store.close('alpha', 'test');

    const filePath = join(nestedDir, 'factory.json');
    expect(readFileSync(filePath, 'utf8')).toBeTruthy();
  });

  it('preserves state across open/close cycles', async () => {
    const store = new FactoryStore({ stateDir: tempDir });

    await store.close('alpha', 'reason1', 'user1');
    await store.open('alpha');
    await store.close('alpha', 'reason2', 'user2');

    const filePath = join(tempDir, 'factory.json');
    const content = JSON.parse(readFileSync(filePath, 'utf8'));
    const alpha = content.factories.alpha;

    expect(alpha.isOpen).toBe(false);
    expect(alpha.reason).toBe('reason2');
    expect(alpha.closedBy).toBe('user2');
  });

  it('stopper receives correct factory ID and reason', async () => {
    const stopper = {
      requestStop: vi.fn().mockResolvedValue(undefined),
    };
    const store = new FactoryStore({
      stateDir: tempDir,
      gracefulStopper: stopper,
    });

    await store.close('repo-123', 'usage-limit-reached');

    expect(stopper.requestStop).toHaveBeenCalledWith('repo-123', 'usage-limit-reached');
  });

  it('closeAll with no known factories is a no-op', async () => {
    const stopper = {
      requestStop: vi.fn().mockResolvedValue(undefined),
    };
    const store = new FactoryStore({
      stateDir: tempDir,
      gracefulStopper: stopper,
    });

    await store.closeAll('maintenance');

    expect(stopper.requestStop).not.toHaveBeenCalled();
  });

  it('state file is valid JSON after each operation', async () => {
    const store = new FactoryStore({ stateDir: tempDir });

    await store.close('alpha', 'test');
    await store.close('beta', 'test');
    await store.open('alpha');
    await store.closeAll('all-down');

    const filePath = join(tempDir, 'factory.json');
    const content = JSON.parse(readFileSync(filePath, 'utf8'));

    expect(content).toHaveProperty('factories');
    expect(typeof content.factories).toBe('object');
  });

  it('opening a never-before-seen factory persists state', async () => {
    const store = new FactoryStore({ stateDir: tempDir });

    // Open a brand new factory
    await store.open('newFactory');

    // Verify it appears in getAll
    const factories = store.getAll();
    expect(factories).toHaveProperty('newFactory');
    expect(factories.newFactory.isOpen).toBe(true);

    // Verify it persists to disk
    const filePath = join(tempDir, 'factory.json');
    const content = JSON.parse(readFileSync(filePath, 'utf8'));
    expect(content.factories.newFactory).toMatchObject({
      id: 'newFactory',
      isOpen: true,
    });

    // Verify it persists across store reloads
    const store2 = new FactoryStore({ stateDir: tempDir });
    const factories2 = store2.getAll();
    expect(factories2).toHaveProperty('newFactory');
    expect(factories2.newFactory.isOpen).toBe(true);
  });
});
