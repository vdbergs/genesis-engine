// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import type { CommandSink } from './controls';
import { mountFactoryPanel } from './factory-panel';
import { WorldStore } from '../data/store';
import type { WorldSnapshot } from '@world/types';

const snapshot = (): WorldSnapshot => ({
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
  factories: ['test/repo', 'other/repo'].map((repo) => ({
    id: repo,
    name: repo,
    repo,
    tier: 'silver',
    isOpen: true,
    nameplate: 'normal',
    zones: [{ id: 'main', agents: [] }],
    dockQueue: [],
  })),
  events: [],
});

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('factory panel switch', () => {
  let root: HTMLElement;
  let store: WorldStore;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    store = new WorldStore();
    store.applySnapshot(snapshot());
  });

  const mount = (send: CommandSink['send']) => {
    const panel = mountFactoryPanel(root, store, { send });
    panel.open('test/repo', { focus: false });
    const toggle = root.querySelector<HTMLInputElement>('[data-testid="factory-switch"]')!;
    const status = root.querySelector<HTMLElement>('[data-testid="factory-status"]')!;
    const error = root.querySelector<HTMLElement>('[data-testid="factory-error"]')!;
    return { panel, toggle, status, error };
  };

  const flip = (toggle: HTMLInputElement, checked: boolean): void => {
    toggle.checked = checked;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
  };

  it('shows the new state before the server event arrives and survives other renders', async () => {
    const { panel, toggle, status } = mount(async () => ({ ok: true, events: [] }));
    expect(toggle.checked).toBe(true);

    flip(toggle, false);
    expect(toggle.checked).toBe(false);
    expect(status.textContent).toBe('Closed');
    expect(toggle.disabled).toBe(true);

    await flush();
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(false);

    // An unrelated factory event re-renders the panel from the store, which still says open.
    store.applyEvent({
      kind: 'factory_closed',
      factory: 'other/repo',
      reason: 'ceo',
      timestamp: Date.now(),
    });
    expect(toggle.checked).toBe(false);
    expect(status.textContent).toBe('Closed');

    store.applyEvent({
      kind: 'factory_closed',
      factory: 'test/repo',
      reason: 'ceo',
      timestamp: Date.now(),
    });
    expect(toggle.checked).toBe(false);
    expect(status.textContent).toBe('Closed');

    // Confirmed: the store now drives the switch again.
    store.applyEvent({ kind: 'factory_opened', factory: 'test/repo', timestamp: Date.now() });
    expect(toggle.checked).toBe(true);
    panel.destroy();
  });

  it('reverts to the store state and shows the error when the command is refused', async () => {
    const { panel, toggle, status, error } = mount(async () => ({ ok: false, error: 'nope' }));
    flip(toggle, false);
    expect(toggle.checked).toBe(false);
    await flush();
    expect(toggle.checked).toBe(true);
    expect(status.textContent).toBe('Open');
    expect(error.textContent).toBe('nope');
    expect(toggle.disabled).toBe(false);
    panel.destroy();
  });

  it('reverts to the store state when the command throws', async () => {
    const { panel, toggle, error } = mount(async () => {
      throw new Error('offline');
    });
    flip(toggle, false);
    await flush();
    expect(toggle.checked).toBe(true);
    expect(error.textContent).toBe('offline');
    expect(toggle.disabled).toBe(false);
    panel.destroy();
  });
});
