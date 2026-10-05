import type { WorldStore } from '../data';
import type { Agent, Factory } from '@world/types';
import {
  activityLabel,
  defaultAgent,
  factoryAgents,
  issueLabel,
  roleLabel,
  summaryText,
} from './agent-info';
import { formatRelativeTime } from './format';

export interface AgentPanel {
  /** Open the panel for a factory, near `at` (viewport px) if given. Focus moves into it. */
  open(factoryId: string, at?: { x: number; y: number }): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

const MARGIN = 8;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts: { cls?: string; testid?: string; text?: string } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts.cls) node.className = opts.cls;
  if (opts.testid) node.dataset.testid = opts.testid;
  if (opts.text !== undefined) node.textContent = opts.text;
  return node;
}

/**
 * The right-click panel: who an agent is and, in plain words, what it is doing.
 * Reads the store only (live updates via the `factories` slice); Esc closes it and
 * focus returns to whatever opened it. `returnFocusTo` is used when nothing in
 * the page was focused (a mouse right-click on the canvas).
 */
export function mountAgentPanel(
  root: HTMLElement,
  store: WorldStore,
  returnFocusTo: HTMLElement,
): AgentPanel {
  const panel = el('section', { cls: 'ge-panel ge-agent-panel', testid: 'agent-panel' });
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'ge-agent-title');
  panel.tabIndex = -1;
  panel.hidden = true;

  const head = el('header', { cls: 'ge-agent-head' });
  const title = el('h2', { cls: 'ge-agent-title', testid: 'agent-panel-title' });
  title.id = 'ge-agent-title';
  const closeBtn = el('button', { cls: 'ge-agent-close', testid: 'agent-panel-close', text: '×' });
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close agent panel');
  head.append(title, closeBtn);

  const tabs = el('div', { cls: 'ge-agent-tabs', testid: 'agent-panel-tabs' });
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Agents in this factory');

  const facts = el('dl', { cls: 'ge-agent-facts' });
  const fact = (label: string, testid: string): HTMLElement => {
    const value = el('dd', { testid });
    facts.append(el('dt', { text: label }), value);
    return value;
  };
  const role = fact('Role', 'agent-role');
  const model = fact('Model', 'agent-model');
  const issue = fact('Issue', 'agent-issue');
  const activity = fact('Doing', 'agent-activity');

  const summary = el('p', { cls: 'ge-agent-summary', testid: 'agent-summary' });
  summary.setAttribute('aria-live', 'polite');
  const updated = el('p', { cls: 'ge-agent-updated', testid: 'agent-summary-updated' });

  panel.append(head, tabs, facts, summary, updated);
  root.append(panel);

  let factoryId: string | null = null;
  let agentId: string | null = null;
  let opener: HTMLElement | null = null;
  let updatedAt: number | null = null;
  let tabButtons = new Map<string, HTMLButtonElement>();

  const factoryOf = (): Factory | undefined =>
    store.getState().factories.find((f) => f.id === factoryId);

  function render(): void {
    const factory = factoryOf();
    const agents = factory ? factoryAgents(factory) : [];
    const agent: Agent | undefined =
      agents.find((a) => a.id === agentId) ?? (agentId === null ? defaultAgent(agents) : undefined);
    if (!factory || !agent) {
      // The factory or agent went away: nothing left to explain.
      close();
      return;
    }
    agentId = agent.id;
    title.textContent = `${agent.id} · ${factory.name}`;
    role.textContent = roleLabel(agent.role);
    model.textContent = agent.model;
    issue.textContent = issueLabel(agent, store.getState().issueTitles);
    activity.textContent = activityLabel(agent.activity);
    summary.textContent = summaryText(agent);
    updatedAt = agent.summary?.updatedAt ?? null;
    tickUpdated();

    tabs.hidden = agents.length < 2;
    if (agents.map((a) => a.id).join() !== [...tabButtons.keys()].join()) {
      tabButtons = new Map(
        agents.map((a) => {
          const b = el('button', { cls: 'ge-agent-tab', testid: 'agent-tab', text: a.id });
          b.type = 'button';
          b.dataset.agent = a.id;
          b.addEventListener('click', () => {
            agentId = a.id;
            render();
          });
          return [a.id, b];
        }),
      );
      tabs.replaceChildren(...tabButtons.values());
    }
    for (const [id, b] of tabButtons) b.setAttribute('aria-pressed', String(id === agent.id));
  }

  function tickUpdated(): void {
    updated.textContent =
      updatedAt === null ? '' : `Updated ${formatRelativeTime(updatedAt, Date.now())}`;
  }

  function place(at?: { x: number; y: number }): void {
    // Keyboard open: dock bottom-left, clear of the resource bar and the feed.
    if (!at) {
      panel.style.left = `${MARGIN * 2}px`;
      panel.style.top = '';
      panel.style.bottom = `${MARGIN * 2}px`;
      return;
    }
    panel.style.bottom = '';
    const { offsetWidth: w, offsetHeight: h } = panel;
    panel.style.left = `${Math.max(MARGIN, Math.min(at.x, window.innerWidth - w - MARGIN))}px`;
    panel.style.top = `${Math.max(MARGIN, Math.min(at.y, window.innerHeight - h - MARGIN))}px`;
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  const unsubscribe = store.subscribe('factories', () => {
    if (!panel.hidden) render();
  });
  const timer = setInterval(() => {
    if (!panel.hidden) tickUpdated();
  }, 1000);
  closeBtn.addEventListener('click', () => close());

  function open(id: string, at?: { x: number; y: number }): void {
    if (panel.hidden) {
      const active = document.activeElement;
      opener = active instanceof HTMLElement && active !== document.body ? active : returnFocusTo;
      document.addEventListener('keydown', onKey, true);
    }
    factoryId = id;
    agentId = null;
    panel.hidden = false;
    render();
    if (panel.hidden) return;
    place(at);
    panel.focus();
  }

  function close(): void {
    if (panel.hidden) return;
    panel.hidden = true;
    document.removeEventListener('keydown', onKey, true);
    factoryId = agentId = null;
    const target = opener?.isConnected ? opener : returnFocusTo;
    opener = null;
    target.focus();
  }

  return {
    open,
    close,
    isOpen: () => !panel.hidden,
    destroy() {
      clearInterval(timer);
      unsubscribe();
      document.removeEventListener('keydown', onKey, true);
      panel.remove();
    },
  };
}
