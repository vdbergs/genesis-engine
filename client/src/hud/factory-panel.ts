import type { WorldStore } from '../data';
import { factoryIssues, factorySwitchCommand, type CommandSink } from './controls';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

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
  const { backdrop, dialog: panel } = modalShell(root, {
    cls: 'ge-factory-panel',
    testid: 'factory-panel',
    titleId: 'ge-factory-title',
  });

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

  const modal = makeModal(panel, backdrop, {
    focusDialog: true,
    fallbackFocus: returnFocusTo,
    onEscape: () => close(),
  });

  let factoryId: string | null = null;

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
    status.textContent = factory.isOpen ? 'Open' : 'Closed';
    toggle.checked = factory.isOpen;
    toggle.setAttribute('aria-checked', String(factory.isOpen));
    toggleText.textContent = factory.isOpen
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
          text: `#${r.issue} · ${rung} · ${r.agent}`,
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

  toggle.addEventListener('change', () => {
    if (!factoryId) return;
    const id = factoryId;
    toggle.disabled = true;
    error.textContent = '';
    sink
      .send(factorySwitchCommand(id, toggle.checked))
      .catch((err: unknown) => {
        error.textContent = err instanceof Error ? err.message : String(err);
      })
      .finally(() => {
        toggle.disabled = false;
        // State changes only when the server's events come back; until then show the real one.
        if (factoryId === id) render();
      });
  });
  closeBtn.addEventListener('click', () => close());
  const unsubscribe = store.subscribe('factories', () => {
    if (modal.isOpen()) render();
  });

  function open(id: string, options: { focus?: boolean } = {}): void {
    if (factoryId !== id) error.textContent = '';
    factoryId = id;
    render();
    modal.open({ focus: options.focus !== false });
    // Already open (switching factories from the list): modal.open is a no-op, so refocus here.
    if (options.focus !== false) panel.focus();
  }

  function close(): void {
    factoryId = null;
    modal.close();
  }

  return {
    open,
    close,
    destroy() {
      unsubscribe();
      modal.close({ restoreFocus: false });
      backdrop.remove();
    },
  };
}
