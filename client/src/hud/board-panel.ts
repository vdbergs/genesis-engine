import type { BoardApi, BoardCard, BoardColumnId, BoardData, BoardMoveTarget, BoardTicket } from '../data';
import { plainText } from './ceo-chat-panel';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface BoardPanel {
  open(): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

/** "12:34" for twelve and a half minutes; "1:02:03" past an hour; never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** The header line about the next flight. */
export function countdownText(nextDeparture: number | null, now: number): string {
  if (nextDeparture === null) return 'No flight scheduled';
  if (nextDeparture <= now) return 'Flight boarding now';
  return `Next flight in ${formatCountdown(nextDeparture - now)}`;
}

/** A label short enough for a chip: "genesis:working" → "working". */
export function shortLabel(label: string): string {
  return label.replace(/^genesis:/, '');
}

/** Labels that only say which column a card is in; the lane already says it. */
const COLUMN_LABELS = new Set([
  'idea',
  'needs-you',
  'genesis:parked',
  'genesis:planning',
  'genesis:plan-review',
  'genesis:working',
  'genesis:review',
  'genesis:critic',
  'genesis:approved',
  'genesis:merged',
]);
const MAX_CHIPS = 3;

const FLIGHT_STATUS: Record<BoardData['flights'][number]['status'], string> = {
  boarding: 'boarding',
  shipped: 'shipped',
  grounded: 'grounded',
  empty: 'nothing to ship',
};

/** The owner's moves, and the columns a ticket can be moved from. */
const MOVES: Array<{ to: BoardMoveTarget; text: string; hiddenIn: BoardCard['column'][] }> = [
  { to: 'backlog', text: 'Move to backlog', hiddenIn: ['backlog'] },
  { to: 'parked', text: 'Park', hiddenIn: ['parked'] },
  { to: 'rejected', text: 'Reject', hiddenIn: [] },
];
const MOVABLE: Array<BoardCard['column']> = ['ideas', 'backlog', 'needs-you', 'parked'];

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The Board: the local board's columns as lanes of ticket cards, the warehouse and a
 * countdown to the next flight. A card opens its detail (body and the reviewer, critic and
 * plan-reviewer notes) with the owner's moves. Lanes sit side by side on desktop; on the
 * phone the panel is a bottom sheet showing one lane at a time behind column tabs.
 */
export function mountBoardPanel(root: HTMLElement, api: BoardApi, options: { now?: () => number } = {}): BoardPanel {
  const now = options.now ?? Date.now;

  // ---- the board ----
  const { backdrop, dialog } = modalShell(root, { cls: 'ge-board-dialog', testid: 'board-panel', titleId: 'ge-board-title' });
  const head = el('div', { cls: 'ge-board-head' });
  const title = el('h3', { cls: 'ge-confirm-title', text: 'Board' });
  title.id = 'ge-board-title';
  const closeBtn = el('button', { cls: 'ge-hq-btn', testid: 'board-close', text: 'Close' });
  head.append(title, closeBtn);

  const status = el('div', { cls: 'ge-board-status', testid: 'board-status' });
  const warehouse = el('span', { cls: 'ge-board-warehouse', testid: 'board-warehouse' });
  const countdown = el('span', { cls: 'ge-board-countdown', testid: 'board-countdown' });
  countdown.setAttribute('role', 'timer');
  const lastFlight = el('span', { cls: 'ge-board-last-flight', testid: 'board-last-flight' });
  status.append(warehouse, countdown, lastFlight);

  const form = el('form', { cls: 'ge-board-add', testid: 'board-add-form' });
  const titleInput = el('input', { cls: 'ge-board-input', testid: 'board-add-title', label: 'New ticket title' });
  titleInput.type = 'text';
  titleInput.placeholder = 'New ticket title';
  titleInput.autocomplete = 'off';
  titleInput.maxLength = 200;
  const bodyInput = el('textarea', { cls: 'ge-board-input', testid: 'board-add-body', label: 'Details (optional)' });
  bodyInput.placeholder = 'Details (optional)';
  bodyInput.rows = 2;
  const addIdea = el('button', { cls: 'ge-hq-btn', testid: 'board-add-idea', text: 'Add idea' });
  const addBacklog = el('button', { cls: 'ge-hq-btn', testid: 'board-add-backlog', text: 'Add to backlog' });
  const addButtons = el('div', { cls: 'ge-board-add-buttons' });
  addButtons.append(addIdea, addBacklog);
  const addError = el('p', { cls: 'ge-confirm-error', testid: 'board-add-error' });
  addError.setAttribute('role', 'alert');
  form.append(titleInput, bodyInput, addButtons, addError);

  const tabs = el('div', { cls: 'ge-board-tabs', testid: 'board-tabs' });
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Columns');
  const lanes = el('div', { cls: 'ge-board-lanes', testid: 'board-lanes' });
  const loadError = el('p', { cls: 'ge-confirm-error', testid: 'board-error' });
  loadError.setAttribute('role', 'alert');
  dialog.append(head, status, form, tabs, loadError, lanes);

  const modal = makeModal(dialog, backdrop, { onEscape: () => close() });
  closeBtn.addEventListener('click', () => close());

  // ---- a ticket's detail ----
  const detailShell = modalShell(root, { cls: 'ge-board-detail-dialog', testid: 'board-detail', titleId: 'ge-board-detail-title' });
  const detailDialog = detailShell.dialog;
  const detailHead = el('div', { cls: 'ge-board-head' });
  const detailTitle = el('h3', { cls: 'ge-confirm-title', testid: 'board-detail-title' });
  detailTitle.id = 'ge-board-detail-title';
  const detailClose = el('button', { cls: 'ge-hq-btn', testid: 'board-detail-close', text: 'Back' });
  detailHead.append(detailTitle, detailClose);
  const detailScroll = el('div', { cls: 'ge-board-detail-scroll' });
  const detailMeta = el('p', { cls: 'ge-board-detail-meta', testid: 'board-detail-meta' });
  const detailBody = el('p', { cls: 'ge-board-text', testid: 'board-detail-body' });
  const notesTitle = el('h4', { cls: 'ge-board-notes-title', text: 'Notes' });
  const comments = el('ol', { cls: 'ge-board-comments', testid: 'board-detail-comments' });
  detailScroll.append(detailMeta, detailBody, notesTitle, comments);
  const actions = el('div', { cls: 'ge-board-actions', testid: 'board-detail-actions' });
  const moveButtons = new Map<BoardMoveTarget, HTMLButtonElement>();
  for (const move of MOVES) {
    const btn = el('button', { cls: 'ge-hq-btn', testid: `board-move-${move.to}`, text: move.text });
    btn.addEventListener('click', () => (move.to === 'rejected' ? askReject() : void moveTo(move.to)));
    moveButtons.set(move.to, btn);
    actions.append(btn);
  }
  const rejectConfirm = el('div', { cls: 'ge-board-reject', testid: 'board-reject-confirm' });
  rejectConfirm.hidden = true;
  const rejectYes = el('button', { cls: 'ge-confirm-yes', testid: 'board-reject-yes', text: 'Reject it' });
  const rejectNo = el('button', { cls: 'ge-confirm-no', testid: 'board-reject-no', text: 'Keep it' });
  rejectConfirm.append(el('span', { text: 'Reject this ticket? It is closed with a note.' }), rejectYes, rejectNo);
  const detailError = el('p', { cls: 'ge-confirm-error', testid: 'board-detail-error' });
  detailError.setAttribute('role', 'alert');
  detailDialog.append(detailHead, detailScroll, actions, rejectConfirm, detailError);
  const detailModal = makeModal(detailDialog, detailShell.backdrop, { onEscape: () => detailModal.close() });
  detailClose.addEventListener('click', () => detailModal.close());

  // ---- state ----
  let data: BoardData | null = null;
  let active: BoardColumnId = 'ideas';
  let current: BoardTicket | null = null;
  let busy = false;
  let loadToken = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const renderCountdown = (): void => {
    countdown.textContent = data ? countdownText(data.nextDeparture, now()) : '';
  };

  const selectLane = (id: BoardColumnId, focusTab = false): void => {
    active = id;
    for (const tab of tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
      const selected = tab.dataset.column === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focusTab) tab.focus();
    }
    for (const lane of lanes.querySelectorAll<HTMLElement>('.ge-board-lane')) lane.dataset.active = String(lane.dataset.column === id);
  };

  const card = (item: BoardCard): HTMLLIElement => {
    const li = el('li');
    const btn = el('button', { cls: 'ge-board-card', testid: `board-card-${item.number}` });
    btn.dataset.number = String(item.number);
    btn.append(el('span', { cls: 'ge-board-card-title', text: `#${item.number} ${item.title}` }));
    const chips = item.labels.filter((l) => !COLUMN_LABELS.has(l)).slice(0, MAX_CHIPS);
    // Past the critic: the merge check and the merge into the local main are running.
    if (item.labels.includes('genesis:approved')) btn.append(el('span', { cls: 'ge-board-merging', testid: 'board-merging', text: 'merging' }));
    if (chips.length > 0) {
      const row = el('span', { cls: 'ge-board-chips' });
      for (const label of chips) row.append(el('span', { cls: 'ge-board-chip', testid: 'board-chip', text: shortLabel(label) }));
      btn.append(row);
    }
    btn.addEventListener('click', () => void openTicket(item.number));
    li.append(btn);
    return li;
  };

  const render = (): void => {
    if (!data) return;
    warehouse.textContent = `Waiting for GitHub: ${data.warehouse}`;
    renderCountdown();
    const last = data.flights[0];
    lastFlight.textContent = last ? `Last flight #${last.id}: ${FLIGHT_STATUS[last.status]}` : 'No flights yet';
    lastFlight.title = last?.message ?? '';
    tabs.replaceChildren();
    lanes.replaceChildren();
    for (const column of data.columns) {
      const tab = el('button', { cls: 'ge-board-tab', testid: `board-tab-${column.id}`, text: `${column.title} (${column.items.length})` });
      tab.setAttribute('role', 'tab');
      tab.dataset.column = column.id;
      tab.setAttribute('aria-controls', `ge-board-lane-${column.id}`);
      tab.addEventListener('click', () => selectLane(column.id));
      tabs.append(tab);

      const lane = el('section', { cls: 'ge-board-lane', testid: `board-lane-${column.id}` });
      lane.id = `ge-board-lane-${column.id}`;
      lane.dataset.column = column.id;
      lane.setAttribute('role', 'tabpanel');
      lane.setAttribute('aria-label', column.title);
      const laneHead = el('h4', { cls: 'ge-board-lane-title', text: `${column.title} ` });
      laneHead.append(el('span', { cls: 'ge-board-count', text: String(column.items.length) }));
      const list = el('ul', { cls: 'ge-board-cards' });
      if (column.items.length === 0) list.append(el('li', { cls: 'ge-board-empty', text: 'Nothing here' }));
      for (const item of column.items) list.append(card(item));
      lane.append(laneHead, list);
      lanes.append(lane);
    }
    selectLane(active);
  };

  // Arrow keys move between tabs (the phone's column picker).
  tabs.addEventListener('keydown', (e) => {
    if (!data || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    const ids = data.columns.map((c) => c.id);
    const at = ids.indexOf(active);
    const next = ids[(at + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length]!;
    e.preventDefault();
    selectLane(next, true);
  });

  async function load(): Promise<void> {
    const token = ++loadToken;
    try {
      const fresh = await api.board();
      if (token !== loadToken) return;
      data = fresh;
      loadError.textContent = '';
      render();
    } catch (error) {
      if (token !== loadToken) return;
      loadError.textContent = `Could not load the board: ${errorText(error)}`;
    }
  }

  async function add(idea: boolean): Promise<void> {
    const ticketTitle = titleInput.value.trim();
    if (busy) return;
    if (!ticketTitle) {
      addError.textContent = 'Give the ticket a title first.';
      titleInput.focus();
      return;
    }
    busy = true;
    addIdea.disabled = addBacklog.disabled = true;
    addError.textContent = '';
    try {
      const details = bodyInput.value.trim();
      const outcome = await api.add({ title: ticketTitle, ...(details ? { body: details } : {}), idea });
      if (!outcome.ok) {
        addError.textContent = outcome.error;
        return;
      }
      form.reset();
      if (outcome.ticket.column !== 'closed') active = outcome.ticket.column;
      await load();
    } catch (error) {
      addError.textContent = `Could not reach the server: ${errorText(error)}`;
    } finally {
      busy = false;
      addIdea.disabled = addBacklog.disabled = false;
    }
  }

  addIdea.addEventListener('click', () => void add(true));
  addBacklog.addEventListener('click', () => void add(false));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void add(true);
  });

  // ---- detail ----
  const showTicket = (t: BoardTicket): void => {
    current = t;
    const column = data?.columns.find((c) => c.id === t.column)?.title ?? t.column;
    detailTitle.textContent = `#${t.number} ${t.title}`;
    detailMeta.textContent = [column, `from ${t.source}`, t.labels.length ? `labels: ${t.labels.join(', ')}` : ''].filter(Boolean).join(' · ');
    detailBody.textContent = t.body.trim() ? plainText(t.body) : 'No details.';
    comments.replaceChildren();
    if (t.comments.length === 0) comments.append(el('li', { cls: 'ge-board-empty', text: 'No notes yet.' }));
    for (const c of t.comments) {
      const li = el('li', { cls: 'ge-board-comment', testid: 'board-comment' });
      const who = el('p', { cls: 'ge-board-comment-head' });
      who.append(el('strong', { testid: 'board-comment-author', text: c.author }), ` · ${new Date(c.createdAt).toLocaleString()}`);
      li.append(who, el('p', { cls: 'ge-board-text', testid: 'board-comment-body', text: plainText(c.body) }));
      comments.append(li);
    }
    const movable = MOVABLE.includes(t.column);
    actions.hidden = !movable;
    for (const move of MOVES) moveButtons.get(move.to)!.hidden = !movable || move.hiddenIn.includes(t.column);
    rejectConfirm.hidden = true;
  };

  async function openTicket(number: number): Promise<void> {
    detailError.textContent = '';
    detailTitle.textContent = `#${number}`;
    detailMeta.textContent = 'Loading…';
    detailBody.textContent = '';
    comments.replaceChildren();
    actions.hidden = true;
    rejectConfirm.hidden = true;
    current = null;
    detailModal.open();
    detailClose.focus();
    try {
      const t = await api.ticket(number);
      if (detailModal.isOpen()) showTicket(t);
    } catch (error) {
      detailMeta.textContent = '';
      detailError.textContent = `Could not load #${number}: ${errorText(error)}`;
    }
  }

  function askReject(): void {
    rejectConfirm.hidden = false;
    rejectNo.focus();
  }
  rejectNo.addEventListener('click', () => {
    rejectConfirm.hidden = true;
    moveButtons.get('rejected')!.focus();
  });
  rejectYes.addEventListener('click', () => void moveTo('rejected'));

  async function moveTo(to: BoardMoveTarget): Promise<void> {
    if (!current || busy) return;
    busy = true;
    detailError.textContent = '';
    for (const b of [...moveButtons.values(), rejectYes]) b.disabled = true;
    try {
      const outcome = await api.move(current.number, to);
      if (!outcome.ok) {
        detailError.textContent = outcome.error;
        return;
      }
      if (to === 'rejected') detailModal.close();
      else showTicket(outcome.ticket);
      if (outcome.ticket.column !== 'closed') active = outcome.ticket.column;
      await load();
    } catch (error) {
      detailError.textContent = `Could not reach the server: ${errorText(error)}`;
    } finally {
      busy = false;
      for (const b of [...moveButtons.values(), rejectYes]) b.disabled = false;
    }
  }

  // ---- open / close ----
  function open(): void {
    modal.open();
    addError.textContent = '';
    void load();
    if (!timer) timer = setInterval(renderCountdown, 1000);
    closeBtn.focus();
  }

  function close(): void {
    if (timer) clearInterval(timer);
    timer = null;
    loadToken += 1;
    detailModal.close({ restoreFocus: false });
    modal.close();
  }

  return {
    open,
    close,
    isOpen: () => modal.isOpen(),
    destroy() {
      close();
      backdrop.remove();
      detailShell.backdrop.remove();
    },
  };
}
