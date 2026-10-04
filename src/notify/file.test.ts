/**
 * Tests for FileNotifier.
 *
 * Verifies JSONL output and file creation in temp directories.
 */

import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { FileNotifier } from './file.js';
import type {
  FiveHourPauseNotification,
  LimitReachedNotification,
  NeedsYouNotification,
  ProxyDownNotification,
  UsageAlertNotification,
} from './types.js';

describe('FileNotifier', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(process.cwd(), `.test-notifier-${Date.now()}-${Math.random()}`);
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it('creates file if missing', async () => {
    const notifier = new FileNotifier({ stateDir: tempDir });
    const msg: UsageAlertNotification = {
      type: 'usage_alert',
      day: 'Tuesday',
      percent: 40,
    };
    await notifier.send(msg);

    const filePath = join(tempDir, 'notifications.jsonl');
    const content = readFileSync(filePath, 'utf8');
    expect(content).toBe(`{"type":"usage_alert","day":"Tuesday","percent":40}\n`);
  });

  it('appends to existing file', async () => {
    const notifier = new FileNotifier({ stateDir: tempDir });

    const msg1: UsageAlertNotification = {
      type: 'usage_alert',
      day: 'Monday',
      percent: 30,
    };
    const msg2: UsageAlertNotification = {
      type: 'usage_alert',
      day: 'Tuesday',
      percent: 40,
    };

    await notifier.send(msg1);
    await notifier.send(msg2);

    const filePath = join(tempDir, 'notifications.jsonl');
    const content = readFileSync(filePath, 'utf8');
    const lines = content.split('\n').filter((l) => l.length > 0);

    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0])).toEqual(msg1);
    expect(JSON.parse(lines[1])).toEqual(msg2);
  });

  it('appends valid JSONL for all notification types', async () => {
    const notifier = new FileNotifier({ stateDir: tempDir });

    const msgs = [
      { type: 'usage_alert', day: 'Wednesday', percent: 45 } as UsageAlertNotification,
      { type: 'limit_reached', percent: 50, options: [0.6, 0.7] } as LimitReachedNotification,
      { type: 'five_hour_pause', resetsAt: 1234567890 } as FiveHourPauseNotification,
      {
        type: 'needs_you',
        factory: 'alpha',
        issue: 42,
        summary: 'Test',
      } as NeedsYouNotification,
      { type: 'proxy_down', detail: 'Connection refused' } as ProxyDownNotification,
    ];

    for (const msg of msgs) {
      await notifier.send(msg);
    }

    const filePath = join(tempDir, 'notifications.jsonl');
    const content = readFileSync(filePath, 'utf8');
    const lines = content.split('\n').filter((l) => l.length > 0);

    expect(lines).toHaveLength(5);
    for (let i = 0; i < msgs.length; i++) {
      expect(JSON.parse(lines[i])).toEqual(msgs[i]);
    }
  });

  it('uses custom filename', async () => {
    const notifier = new FileNotifier({
      stateDir: tempDir,
      filename: 'custom.jsonl',
    });
    const msg: UsageAlertNotification = {
      type: 'usage_alert',
      day: 'Friday',
      percent: 80,
    };
    await notifier.send(msg);

    const filePath = join(tempDir, 'custom.jsonl');
    const content = readFileSync(filePath, 'utf8');
    expect(JSON.parse(content.trim())).toEqual(msg);
  });

  it('creates nested directories if needed', async () => {
    const nestedDir = join(tempDir, 'nested', 'deep', 'path');
    const notifier = new FileNotifier({ stateDir: nestedDir });
    const msg: UsageAlertNotification = {
      type: 'usage_alert',
      day: 'Saturday',
      percent: 50,
    };
    await notifier.send(msg);

    const filePath = join(nestedDir, 'notifications.jsonl');
    const content = readFileSync(filePath, 'utf8');
    expect(JSON.parse(content.trim())).toEqual(msg);
  });
});
