/**
 * FakeNotifier: records notifications for testing.
 */

import type { Notification, Notifier } from './types.js';

export class FakeNotifier implements Notifier {
  messages: Notification[] = [];

  async send(message: Notification): Promise<void> {
    this.messages.push(message);
  }
}
