import { issueRef } from './format';
import type { WorldStore } from '../data';
import { factoryIssues, factorySwitchCommand, type CommandSink } from './controls';
import { el } from './dom';

export interface FactoryPanel {
  /** `focus: false` shows the panel without taking focus (selection from the scene). */
  open(factoryId: string, options?: { focus?: boolean }): void;
  close(): void;
  destroy(): void;
}

/**
 * A factory's panel: name, repo, tier, open/closed, issues with rung and agent, the dock
 * queue and the Open/Close switch. Esc closes it and focus returns to what opened it.
 */
export function mountFactoryPanel(
  root: HTMLElement,
  store: WorldStore,
  sink: CommandSink,
  returnFocusTo?: HTMLElement,
): FactoryPanel {
  const panel = el('section', { cls: 'ge-panel ge-factory-panel', testid: 'factory-panel' });
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'ge-factory-title');
  panel.tabIndex = -1;
  panel.hidden = true;

  const title = el('h2', { cls: 'ge-factory-title', testid: 'factory-title' });
  title.id = 'ge-factory-title';
  const closeBtn = el('button', {
    cls: 'ge-factory-close',
    testid: 'factory-close-panel',
    text: '×',
    label: 'Close factory panel',
  });
  const head = el('header', { cls: 'ge-factory-head' });
  head.append(title, closeBtn);

  const info = el('dl', { cls: 'ge-factory-info' });
  const row = (label: string, testid: string): HTMLElement => {
    const value = el('dd', { testid });
    info.append(el('dt', { text: label }), value);
    return value;
  };
  const repo = row('Repository', 'factory-repo');
  const tier = row('Tier', 'factory-tier');
  const status = row('Status', 'factory-status');

  const toggle = el('input', { testid: 'factory-switch', cls: 'ge-factory-toggle' });
  toggle.type = 'checkbox';
  toggle.id = 'ge-factory-switch';
  toggle.setAttribute('role', 'switch');
  const toggleLabel = el('label', { cls: 'ge-factory-toggle-label' });
  toggleLabel.htmlFor = toggle.id;
  const toggleText = el('span');
  toggleLabel.append(toggle, toggleText);

  const error = el('p', { cls: 'ge-factory-error', testid: 'factory-error' });
  error.setAttribute('role', 'alert');

  const issues = el('ul', { cls: 'ge-factory-issues-list', testid: 'factory-issues' });
  const dock = el('ul', { cls: 'ge-factory-dock-list', testid: 'factory-dock' });
  const section = (heading: string, body: HTMLElement): HTMLElement => {
    const s = el('section', { cls: 'ge-factory-section' });
    s.append(el('h3', { cls: 'ge-factory-section-title', text: heading }), body);
    return s;
  };

  const content = el('div', { cls: 'ge-factory-content' });
  content.append(
    section('Factory', info),
    toggleLabel,
    error,
    section('Current issues', issues),
    section('Dock queue', dock),
  );
  panel.append(head, content);
  root.append(panel);

  let factoryId: string | null = null;
  let opener: HTMLElement | null = null;
  /** The state the user asked for, shown until the server's event confirms it or the command fails. */
  let pending: boolean | null = null;

  function render(): void {
    const state = store.getState();
    const factory = state.factories.find((f) => f.id === factoryId);
    if (!factory) {
      close();
      return;
    }
    title.textContent = factory.name;
    repo.textContent = factory.repo;
    tier.textContent = factory.tier;
    if (pending === factory.isOpen) pending = null;
    const shownOpen = pending ?? factory.isOpen;
    status.textContent = shownOpen ? 'Open' : 'Closed';
    toggle.checked = shownOpen;
    toggle.setAttribute('aria-checked', String(shownOpen));
    toggleText.textContent = shownOpen
      ? 'Open (turn off to close)'
      : 'Closed (turn on to open)';

    issues.replaceChildren();
    const rows = factoryIssues(factory, state.events);
    for (const r of rows) {
      const rung = r.rung === null ? 'first rung' : `rung ${r.rung}`;
      issues.append(
        el('li', {
          cls: 'ge-factory-issue-item',
          testid: 'factory-issue',
          text: `${issueRef(r.issue, state.issueTitles)} · ${rung} · ${r.agent}`,
        }),
      );
    }
    if (rows.length === 0)
      issues.append(el('li', { cls: 'ge-factory-empty', text: 'No issues in progress.' }));

    dock.replaceChildren();
    for (const item of factory.dockQueue) {
      dock.append(
        el('li', {
          cls: 'ge-factory-dock-item',
          testid: 'factory-dock-item',
          text: `#${item.number} ${item.title}`,
        }),
      );
    }
    if (factory.dockQueue.length === 0)
      dock.append(el('li', { cls: 'ge-factory-empty', text: 'Dock is empty.' }));
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    close();
  };

  toggle.addEventListener('change', () => {
    if (!factoryId) return;
    const id = factoryId;
    const wanted = toggle.checked;
    pending = wanted;
    render();
    toggle.disabled = true;
    error.textContent = '';
    const fail = (message: string): void => {
      pending = null;
      error.textContent = message;
    };
    sink
      .send(factorySwitchCommand(id, wanted))
      .then((result) => {
        const failure = result as { ok?: boolean; error?: unknown } | null;
        if (failure && failure.ok === false) fail(String(failure.error ?? 'Command failed'));
      })
      .catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        toggle.disabled = false;
        // On success the wanted state stays until the server's event arrives; a failure shows the store's.
        if (!panel.hidden && factoryId === id && pending === null) render();
      });
  });
  closeBtn.addEventListener('click', () => close());
  const unsubscribe = store.subscribe('factories', () => {
    if (!panel.hidden) render();
  });

  function open(id: string, options: { focus?: boolean } = {}): void {
    if (panel.hidden) {
      const active = document.activeElement;
      opener =
        active instanceof HTMLElement && active !== document.body
          ? active
          : (returnFocusTo ?? null);
      document.addEventListener('keydown', onKey);
    }
    if (factoryId !== id) {
      error.textContent = '';
      pending = null;
    }
    factoryId = id;
    panel.hidden = false;
    render();
    if (!panel.hidden && options.focus !== false) panel.focus();
  }

  function close(): void {
    if (panel.hidden) return;
    panel.hidden = true;
    factoryId = null;
    pending = null;
    document.removeEventListener('keydown', onKey);
    if (opener?.isConnected) opener.focus();
    opener = null;
  }

  return {
    open,
    close,
    destroy() {
      unsubscribe();
      document.removeEventListener('keydown', onKey);
      panel.remove();
    },
  };
}
