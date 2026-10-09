import type { WorldStore } from '../data';
import { bulkCommand, type CommandSink } from './controls';
import { el, modalShell } from './dom';
import { makeModal } from './modal';
import { isPhoneLayout } from './phone';

export interface HqPanel {
  /** The number on the Reviews button: open review requests. */
  setReviewCount(count: number): void;
  /** What is live: the web app's build time (ms since epoch) and commit, from /api/health. */
  setBuild(info: { builtAt: number; commit: string }): void;
  destroy(): void;
}

/** HQ controls: Open all / Close all (each behind a confirm step) and a list of factories. */
export function mountHqPanel(
  root: HTMLElement,
  store: WorldStore,
  sink: CommandSink,
  onOpenFactory: (factoryId: string) => void,
  onOpenProposals: () => void = () => undefined,
  onOpenCeoChat: () => void = () => undefined,
  onOpenBoard: () => void = () => undefined,
  onOpenStaff: () => void = () => undefined,
  onOpenReviews: () => void = () => undefined,
): HqPanel {
  const panel = el('section', { cls: 'ge-panel ge-hq-panel', testid: 'hq-panel' });
  panel.setAttribute('aria-label', 'HQ controls');
  const openAll = el('button', { cls: 'ge-hq-btn', testid: 'hq-open-all', text: 'Open all' });
  const closeAll = el('button', { cls: 'ge-hq-btn', testid: 'hq-close-all', text: 'Close all' });
  const controls = el('div', { cls: 'ge-hqp-controls' });
  const proposalsBtn = el('button', { cls: 'ge-hq-btn', testid: 'hq-proposals' });
  proposalsBtn.addEventListener('click', onOpenProposals);
  const renderProposals = (): void => {
    proposalsBtn.textContent = `CEO proposals (${store.getState().proposals.length})`;
  };
  renderProposals();
  const unsubscribeProposals = store.subscribe('proposals', renderProposals);
  const ceoChatBtn = el('button', { cls: 'ge-hq-btn', testid: 'hq-ceo-chat', text: 'Talk to the CEO' });
  ceoChatBtn.addEventListener('click', onOpenCeoChat);
  const boardBtn = el('button', { cls: 'ge-hq-btn', testid: 'hq-board', text: 'Board' });
  boardBtn.addEventListener('click', onOpenBoard);
  const staffBtn = el('button', { cls: 'ge-hq-btn', testid: 'hq-staff', text: 'Staff' });
  staffBtn.addEventListener('click', onOpenStaff);
  const reviewsBtn = el('button', { cls: 'ge-hq-btn', testid: 'hq-reviews', text: 'Reviews (0)' });
  reviewsBtn.addEventListener('click', onOpenReviews);
  controls.append(openAll, closeAll, proposalsBtn, ceoChatBtn, boardBtn, staffBtn, reviewsBtn);
  const drainLine = el('p', { cls: 'ge-hq-drain', testid: 'hq-draining' });
  drainLine.setAttribute('role', 'status');
  const renderDrain = (): void => {
    const draining = store.getState().draining;
    drainLine.hidden = !draining;
    drainLine.textContent = draining
      ? `Lunch break: ${draining.tickets} ${draining.tickets === 1 ? 'ticket' : 'tickets'} finishing, nothing new starts`
      : '';
  };
  renderDrain();
  const unsubscribeDrain = store.subscribe('hq', renderDrain);
  const pendingLine = el('p', { cls: 'ge-hq-pending', testid: 'hq-pending' });
  pendingLine.setAttribute('role', 'status');
  const renderPending = (): void => {
    const pending = store.getState().pendingChanges;
    pendingLine.hidden = !pending || pending.count === 0;
    if (!pending || pending.count === 0) {
      pendingLine.textContent = '';
      return;
    }
    const d = new Date(pending.oldestAt);
    const since = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    pendingLine.textContent = `${pending.count} ${pending.count === 1 ? 'change' : 'changes'} waiting to go live (since ${since})`;
  };
  renderPending();
  const unsubscribePending = store.subscribe('hq', renderPending);
  const buildLine = el('p', { cls: 'ge-hq-pending', testid: 'hq-build' });
  buildLine.hidden = true;
  const list = el('ul', { cls: 'ge-factory-issues-list', testid: 'factory-list' });
  list.setAttribute('aria-label', 'Factories');
  // Phones only (CSS hides it elsewhere): the title becomes a tab that opens the panel.
  const toggle = el('button', { cls: 'ge-hq-toggle', testid: 'hq-toggle', text: 'HQ' });
  toggle.type = 'button';
  const setCollapsed = (collapsed: boolean): void => {
    panel.dataset.collapsed = String(collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
  };
  setCollapsed(isPhoneLayout());
  toggle.addEventListener('click', () => setCollapsed(panel.dataset.collapsed !== 'true'));
  // Live, or replaying a recording (`genesis serve --replay`) at the given speed.
  const mode = el('span', { cls: 'ge-hq-mode', testid: 'hq-mode' });
  const renderMode = (): void => {
    const replay = store.getState().replay;
    mode.textContent = replay ? `Replay ${replay.speed}x` : 'Live';
    mode.dataset.mode = replay ? 'replay' : 'live';
  };
  renderMode();
  const unsubscribeMode = store.subscribe('hq', renderMode);
  // Inside the title, so the badge adds no height and the panel does not grow over the agent panel.
  const title = el('h2', { cls: 'ge-hq-title', text: 'HQ' });
  title.append(' ', mode);
  panel.append(toggle, title, controls, drainLine, pendingLine, buildLine, list);
  root.append(panel);

  const { backdrop, dialog } = modalShell(root, {
    cls: 'ge-confirm-dialog',
    testid: 'hq-confirm',
    titleId: 'ge-confirm-title',
    alert: true,
  });
  const confirmTitle = el('h3', { cls: 'ge-confirm-title', testid: 'hq-confirm-title' });
  confirmTitle.id = 'ge-confirm-title';
  const yes = el('button', { cls: 'ge-confirm-yes', testid: 'hq-confirm-yes', text: 'Confirm' });
  const no = el('button', { cls: 'ge-confirm-no', testid: 'hq-confirm-no', text: 'Cancel' });
  const buttons = el('div', { cls: 'ge-confirm-buttons' });
  buttons.append(yes, no);
  const error = el('p', { cls: 'ge-confirm-error', testid: 'hq-confirm-error' });
  error.setAttribute('role', 'alert');
  const body = el('div', { cls: 'ge-modal-content' });
  body.append(confirmTitle, buttons, error);
  dialog.append(body);

  const modal = makeModal(dialog, backdrop);
  let pending: boolean | null = null;

  const ask = (open: boolean): void => {
    pending = open;
    error.textContent = '';
    confirmTitle.textContent = open ? 'Open all factories?' : 'Close all factories?';
    modal.open();
    // Focus the safe choice first.
    no.focus();
  };
  openAll.addEventListener('click', () => ask(true));
  closeAll.addEventListener('click', () => ask(false));
  no.addEventListener('click', () => modal.close());
  let sending = false;
  yes.addEventListener('click', () => {
    if (pending === null || sending) return;
    sending = true;
    yes.disabled = true;
    error.textContent = '';
    // Close only once the command went through; on failure keep the dialog so it can be retried.
    sink
      .send(bulkCommand(pending))
      .then(() => {
        pending = null;
        modal.close();
      })
      .catch((err: unknown) => {
        error.textContent = err instanceof Error ? err.message : String(err);
      })
      .finally(() => {
        sending = false;
        yes.disabled = false;
      });
  });

  // Rows are kept per factory so a state change never drops the keyboard focus.
  const rows = new Map<string, HTMLLIElement>();
  const render = (): void => {
    const factories = store.getState().factories;
    const ids = new Set(factories.map((f) => f.id));
    for (const [id, li] of rows) {
      if (!ids.has(id)) {
        li.remove();
        rows.delete(id);
      }
    }
    for (const f of factories) {
      let li = rows.get(f.id);
      if (!li) {
        const btn = el('button', { cls: 'ge-hq-btn', testid: 'factory-list-item' });
        btn.addEventListener('click', () => onOpenFactory(f.id));
        li = el('li');
        li.append(btn);
        rows.set(f.id, li);
        list.append(li);
      }
      const btn = li.firstElementChild as HTMLButtonElement;
      btn.textContent = `${f.name} (${f.isOpen ? 'open' : 'closed'})`;
    }
  };
  render();
  const unsubscribe = store.subscribe('factories', render);

  return {
    setReviewCount(count) {
      reviewsBtn.textContent = `Reviews (${count})`;
    },
    setBuild(info) {
      const d = new Date(info.builtAt);
      const at = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      buildLine.textContent = `Built ${at} (${info.commit})`;
      buildLine.hidden = false;
    },
    destroy() {
      unsubscribe();
      unsubscribeProposals();
      unsubscribeDrain();
      unsubscribePending();
      unsubscribeMode();
      modal.close();
      panel.remove();
      backdrop.remove();
    },
  };
}
