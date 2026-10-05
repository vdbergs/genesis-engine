// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import type { CommandSink } from './controls';
import { mountFactoryPanel } from './factory-panel';
import { WorldStore } from '../data/store';
import type { WorldSnapshot } from '@world/types';

describe('factory panel', () => {
  let root: HTMLElement;
  let store: WorldStore;
  let commandResults: boolean[] = [];

  beforeEach(() => {
    root = document.createElement('div');
    store = new WorldStore();
    commandResults = [];

    const snapshot: WorldSnapshot = {
      schemaVersion: '1.0',
      generatedAt: Date.now(),
      hq: {
        proxyHealthy: true,
        usage: {
          weeklyFraction: 0.25,
          weeklyResetsAtMs: Date.now() + 3 * 24 * 60 * 60 * 1000,
          fiveHourFraction: 0.15,
          fiveHourResetsAtMs: Date.now() + 2 * 60 * 60 * 1000,
          currentLimit: 0.5,
          alertLevel: 'green',
          awaitingCEO: false,
          headroomTokensSavedToday: 0,
          raiseOptions: [],
        },
      },
      factories: [
        {
          id: 'test/repo',
          name: 'Test Repo',
          repo: 'test/repo',
          tier: 'silver',
          isOpen: true,
          nameplate: 'normal',
          zones: [{ id: 'main', agents: [] }],
          dockQueue: [],
        },
      ],
      events: [],
    };
    store.applySnapshot(snapshot);
  });

  it('toggle shows the new state before the server event arrives', async () => {
    const commandSink: CommandSink = {
      send: async (command) => {
        commandResults.push(true);
        return { ok: true, events: [] };
      },
    };

    const panel = mountFactoryPanel(root, store, commandSink);
    panel.open('test/repo', { focus: false });

    const toggle = root.querySelector('[data-testid="factory-switch"]') as HTMLInputElement;
    const status = root.querySelector('[data-testid="factory-status"]') as HTMLElement;

    expect(toggle.checked).toBe(true);
    expect(status.textContent).toBe('Open');

    // Toggle the switch
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));

    // Check that toggle shows new state immediately
    expect(toggle.checked).toBe(false);

    // Wait for command to be processed
    await Promise.resolve();

    // Toggle should still show the new state even though store hasn't updated yet
    expect(toggle.checked).toBe(false);

    // Now simulate the server event arriving
    store.applyEvent({
      kind: 'factory_closed',
      factory: 'test/repo',
      reason: 'ceo',
      timestamp: Date.now(),
    });

    // Status should now be updated
    expect(status.textContent).toBe('Closed');

    panel.destroy();
  });
});
