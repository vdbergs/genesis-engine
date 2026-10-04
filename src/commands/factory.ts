/**
 * CLI: factory status, open, and close commands.
 *
 * `genesis factory status [--config p]` prints each factory and whether it's open or closed.
 * `genesis factory open <id>` / `genesis factory close <id>` flip the state.
 * `genesis factory open|close --all` operates on all factories.
 */

import { FactoryStore } from '../factory/store.js';
import { EventLog } from '../events/index.js';
import { join } from 'node:path';
import { homedir } from 'node:os';

export interface FactoryCommandOptions {
  stateDir?: string;
}

export class FactoryCommand {
  private stateDir: string;

  constructor(options: FactoryCommandOptions = {}) {
    this.stateDir =
      options.stateDir ?? join(homedir(), '.genesis', 'state');
  }

  async execute(args: string[]): Promise<number> {
    const [subcommand, ...rest] = args;

    try {
      if (subcommand === 'status') {
        return await this.status(rest);
      } else if (subcommand === 'open') {
        return await this.open(rest);
      } else if (subcommand === 'close') {
        return await this.close(rest);
      } else {
        process.stderr.write('factory: unknown subcommand\n');
        this.printUsage();
        return 2;
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      process.stderr.write(`factory error: ${message}\n`);
      return 1;
    }
  }

  private async status(args: string[]): Promise<number> {
    // Parse args (--config is accepted but not required for status)
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--config' && i + 1 < args.length) {
        i += 1;
      }
    }

    const store = new FactoryStore({ stateDir: this.stateDir });
    const factories = store.getAll();

    if (Object.keys(factories).length === 0) {
      process.stdout.write('No factories recorded yet\n');
      return 0;
    }

    for (const factory of Object.values(factories)) {
      const status = factory.isOpen ? 'open' : 'closed';
      let line = `${factory.id}: ${status}`;

      if (!factory.isOpen && factory.closedAtMs) {
        const date = new Date(factory.closedAtMs).toISOString();
        line += ` (${date}`;
        if (factory.reason) {
          line += `, ${factory.reason}`;
        }
        if (factory.closedBy) {
          line += `, by ${factory.closedBy}`;
        }
        line += ')';
      }

      process.stdout.write(`${line}\n`);
    }

    return 0;
  }

  private async open(args: string[]): Promise<number> {
    let factoryId: string | undefined;
    let all = false;

    for (const arg of args) {
      if (arg === '--all') {
        all = true;
      } else if (!arg.startsWith('-')) {
        factoryId = arg;
      }
    }

    const store = new FactoryStore({ stateDir: this.stateDir });
    const eventLog = new EventLog({ stateDir: this.stateDir });

    if (all) {
      await store.openAll();
      eventLog.record({
        kind: 'factory_open_close',
        factory: 'all',
        event: 'open',
        timestamp: Date.now(),
      });
      process.stdout.write('All factories opened\n');
      return 0;
    }

    if (!factoryId) {
      process.stderr.write('factory open: factory id required\n');
      this.printUsage();
      return 2;
    }

    await store.open(factoryId);
    eventLog.record({
      kind: 'factory_open_close',
      factory: factoryId,
      event: 'open',
      timestamp: Date.now(),
    });
    process.stdout.write(`Opened factory: ${factoryId}\n`);
    return 0;
  }

  private async close(args: string[]): Promise<number> {
    let factoryId: string | undefined;
    let all = false;

    for (const arg of args) {
      if (arg === '--all') {
        all = true;
      } else if (!arg.startsWith('-')) {
        factoryId = arg;
      }
    }

    const store = new FactoryStore({ stateDir: this.stateDir });
    const eventLog = new EventLog({ stateDir: this.stateDir });

    if (all) {
      await store.closeAll('manual-close', 'user');
      eventLog.record({
        kind: 'factory_open_close',
        factory: 'all',
        event: 'close',
        timestamp: Date.now(),
      });
      process.stdout.write('All factories closed\n');
      return 0;
    }

    if (!factoryId) {
      process.stderr.write('factory close: factory id required\n');
      this.printUsage();
      return 2;
    }

    await store.close(factoryId, 'manual-close', 'user');
    eventLog.record({
      kind: 'factory_open_close',
      factory: factoryId,
      event: 'close',
      timestamp: Date.now(),
    });
    process.stdout.write(`Closed factory: ${factoryId}\n`);
    return 0;
  }

  private printUsage(): void {
    process.stdout.write(`Usage:
  genesis factory status [--config <path>]
  genesis factory open [<id> | --all]
  genesis factory close [<id> | --all]
`);
  }
}
