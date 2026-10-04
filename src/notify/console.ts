/**
 * ConsoleNotifier: outputs notifications to stdout.
 */

import { formatNotification } from './formatter.js';
import type { Notification, Notifier } from './types.js';

export class ConsoleNotifier implements Notifier {
  async send(message: Notification): Promise<void> {
    const text = formatNotification(message);
    process.stdout.write(`[${message.type}] ${text}\n`);
  }
}
