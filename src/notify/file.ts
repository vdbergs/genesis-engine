/**
 * FileNotifier: appends notifications as JSON lines to a file in the state directory.
 *
 * Each notification is serialized as JSON (one per line) so a phone bridge or
 * 3D client can read them.
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Notification, Notifier } from './types.js';

export interface FileNotifierOptions {
  /** State directory where the notifications file is stored. */
  stateDir: string;
  /** File name (defaults to 'notifications.jsonl'). */
  filename?: string;
}

export class FileNotifier implements Notifier {
  private filePath: string;

  constructor(options: FileNotifierOptions) {
    const filename = options.filename ?? 'notifications.jsonl';
    this.filePath = join(options.stateDir, filename);
  }

  async send(message: Notification): Promise<void> {
    const dir = dirname(this.filePath);
    try {
      mkdirSync(dir, { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }

    const line = JSON.stringify(message);
    appendFileSync(this.filePath, `${line}\n`, 'utf8');
  }
}
