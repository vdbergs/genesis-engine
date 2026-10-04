/**
 * FactoryStore: persistent open/closed state per factory.
 *
 * Persists to a JSON file in the state directory. Falls back to "all open" with a logged
 * warning if the file is missing or corrupt. All state changes are immediately written to disk.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FactoryStateRecord, FactoryStoreState, GracefulStopper } from './types.js';

export interface FactoryStoreOptions {
  /** Directory where factory state is persisted. */
  stateDir: string;
  /** Optional file name (defaults to 'factory.json'). */
  filename?: string;
  /** Optional graceful stopper for running sessions (injected). */
  gracefulStopper?: GracefulStopper;
  /** Optional logger (defaults to console). */
  logger?: { warn: (message: string) => void };
}

/**
 * Persistent factory open/closed state store.
 */
export class FactoryStore {
  private filePath: string;
  private state: FactoryStoreState;
  private gracefulStopper: GracefulStopper | undefined;
  private logger: { warn: (message: string) => void };

  constructor(options: FactoryStoreOptions) {
    const filename = options.filename ?? 'factory.json';
    this.filePath = join(options.stateDir, filename);
    this.gracefulStopper = options.gracefulStopper;
    this.logger = options.logger ?? console;

    this.state = this.loadState();
  }

  /**
   * Load state from disk, or return default (all open) if missing or corrupt.
   * Logs a warning if state cannot be loaded.
   * Validates shape to catch malformed-but-valid-JSON files.
   */
  private loadState(): FactoryStoreState {
    try {
      const content = readFileSync(this.filePath, 'utf8');
      const loaded = JSON.parse(content);

      // Validate shape: must be an object with a 'factories' property that is itself an object
      if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
        throw new Error('State file is not a JSON object');
      }
      if (!loaded.factories || typeof loaded.factories !== 'object' || Array.isArray(loaded.factories)) {
        throw new Error('State file is missing or malformed \'factories\' property');
      }

      return loaded as FactoryStoreState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.logger.warn(`Factory state file not found at ${this.filePath}, starting with all factories open`);
      } else {
        this.logger.warn(`Failed to load factory state from ${this.filePath}: ${String(error)}, starting with all factories open`);
      }
      return { factories: {} };
    }
  }

  /**
   * Save state to disk. Creates directories if needed.
   */
  private saveState(): void {
    try {
      const dir = dirname(this.filePath);
      mkdirSync(dir, { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }

    const content = JSON.stringify(this.state, null, 2);
    writeFileSync(this.filePath, content, 'utf8');
  }

  /**
   * Get the state record for a factory, creating it if it doesn't exist.
   */
  private getOrCreateRecord(factoryId: string): FactoryStateRecord {
    if (!this.state.factories[factoryId]) {
      this.state.factories[factoryId] = {
        id: factoryId,
        isOpen: true,
      };
    }
    return this.state.factories[factoryId];
  }

  /**
   * Open a factory.
   */
  async open(factoryId: string): Promise<void> {
    const wasNew = !this.state.factories[factoryId];
    const record = this.getOrCreateRecord(factoryId);
    if (!record.isOpen) {
      record.isOpen = true;
      delete record.closedBy;
      delete record.closedAtMs;
      delete record.reason;
      this.saveState();
    } else if (wasNew) {
      // Always persist newly created records, even if already open by default
      this.saveState();
    }
  }

  /**
   * Close a factory.
   * Calls the graceful stopper if provided to stop any running sessions.
   */
  async close(factoryId: string, reason: string, closedBy?: string): Promise<void> {
    const record = this.getOrCreateRecord(factoryId);
    if (record.isOpen) {
      record.isOpen = false;
      record.closedBy = closedBy;
      record.closedAtMs = Date.now();
      record.reason = reason;
      this.saveState();

      if (this.gracefulStopper) {
        await this.gracefulStopper.requestStop(factoryId, reason);
      }
    }
  }

  /**
   * Close all known factories.
   */
  async closeAll(reason: string, closedBy?: string): Promise<void> {
    const factoryIds = Object.keys(this.state.factories);
    for (const factoryId of factoryIds) {
      await this.close(factoryId, reason, closedBy);
    }
  }

  /**
   * Open all known factories.
   */
  async openAll(): Promise<void> {
    const factoryIds = Object.keys(this.state.factories);
    for (const factoryId of factoryIds) {
      await this.open(factoryId);
    }
  }

  /**
   * Check whether a factory is open.
   * Unknown factories default to open.
   */
  isOpen(factoryId: string): boolean {
    const record = this.state.factories[factoryId];
    return record?.isOpen !== false;
  }

  /**
   * Gate for starting a new issue: returns false if the factory is closed.
   * Unknown factories default to open (can start issues).
   */
  canStartNewIssue(factoryId: string): boolean {
    return this.isOpen(factoryId);
  }

  /**
   * Get all known factories and their state records.
   */
  getAll(): Record<string, FactoryStateRecord> {
    return { ...this.state.factories };
  }

  /**
   * Get the list of known factory IDs.
   */
  knownFactoryIds(): string[] {
    return Object.keys(this.state.factories);
  }

  /**
   * Get the current state (for snapshot building).
   */
  getState(): FactoryStoreState {
    return this.state;
  }
}
