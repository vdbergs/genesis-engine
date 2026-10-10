import type { BoardApi, BoardCard, BoardColumnId, BoardData, BoardMoveTarget, BoardTicket } from '../data';
import { plainText } from './ceo-chat-panel';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface BoardPanel {
  open(): void;
  close(): void;
  isOpen(): boolean;
  /** Re-read the board now (e.g. on a live event); does nothing while the board is closed. */
  refresh(): void;
  destroy(): void;
}

/** How often an open board re-reads itself, so cards move as Genesis moves them. */
export const BOARD_REFRESH_MS = 5_000;
/** How long a card that just moved stays highlighted. */
const MOVED_HIGHLIGHT_MS = 2_500;

/** "12:34" for twelve and a half minutes; "1:02:03" past an hour; never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Why a ticket waits: "cooling down after a failure until HH:MM" (local time, as the Foreman line). */
export function coolingText(until: number): string {
  const d = new Date(until);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `cooling down after a failure until ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
  'genesis:qa',
  'genesis:signoff-wait',
  'genesis:approved',
  'genesis:merged',
]);
const MAX_CHIPS = 3;

const FLIGHT_STATUS = {
  boarding: 'boarding',
  shipped: 'shipped',
  grounded: 'grounded',
};

/** The owner's moves, and the columns a ticket can be moved from. */
const MOVES: Array<{ to: BoardMoveTarget; text: string; hiddenIn: BoardCard['column'][] }> = [
  { to: 'backlog', text: 'Move to backlog', hiddenIn: ['backlog'] },
  { to: 'parked', text: 'Park', hiddenIn: ['parked'] },
  { to: 'rejected', text: 'Reject', hiddenIn: [] },
];
/** The columns whose card has a Park button; a ticket in progress is stopped at its next step. */
const PARKABLE: Array<BoardCard['column']> = ['ideas', 'backlog', 'in-progress', 'needs-you'];
const MOVABLE:Array<BoardCard['column']> = ['ideas', 'backlog', 'needs-you', 'parked'];

/** The Archive tab's id; it sits after the board's columns and lists the archived tickets. */
const ARCHIVE_TAB = 'archive';

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Where each ticket sits: number to column. */
function placements(data: BoardData): Map<number, BoardColumnId> {
  const at = new Map<number, BoardColumnId>();
  for (const column of data.columns) for (const item of column.items) at.set(item.number, column.id);
  return at;
}

export interface BoardPanelOptions {
  now?: () => number;
  /** Re-read interval while open; defaults to {@link BOARD_REFRESH_MS}. */
  refreshMs?: number;
  /** False while the page is hidden (a background tab): the board then skips its re-reads. */
  visible?: () => boolean;
}

/**
 * The Board: the local board's columns as lanes of ticket cards, the warehouse and a
 * countdown to the next flight. A card opens its detail (body and the reviewer, critic and
 * plan-reviewer notes) with the owner's moves. Lanes sit side by side on desktop; on the
 * phone the panel is a bottom sheet showing one lane at a time behind column tabs.
 */
export function mountBoardPanel(root: HTMLElement, api: BoardApi, options: BoardPanelOptions = {}): BoardPanel {
  const now = options.now ?? Date.now;
  const refreshMs = options.refreshMs ?? BOARD_REFRESH_MS;
  const visible = options.visible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden');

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

  // ---- the archive: a tab after the columns, with a search box ----
  const archiveTab = el('button', { cls: 'ge-board-tab', testid: 'board-tab-archive', text: 'Archive' });
  archiveTab.setAttribute('role', 'tab');
  archiveTab.dataset.column = ARCHIVE_TAB;
  archiveTab.setAttribute('aria-controls', 'ge-board-lane-archive');
  const archiveLane = el('section', { cls: 'ge-board-lane', testid: 'board-lane-archive' });
  archiveLane.id = 'ge-board-lane-archive';
  archiveLane.dataset.column = ARCHIVE_TAB;
  archiveLane.setAttribute('role', 'tabpanel');
  archiveLane.setAttribute('aria-label', 'Archive');
  const archiveSearch = el('input', { cls: 'ge-board-input', testid: 'board-archive-search', label: 'Search the archive by number or title' });
  archiveSearch.type = 'search';
  archiveSearch.placeholder = 'Search by number or title';
  archiveSearch.autocomplete = 'off';
  const archiveList = el('ul', { cls: 'ge-board-cards', testid: 'board-archive-list' });
  archiveLane.append(el('h4', { cls: 'ge-board-lane-title', text: 'Archive' }), archiveSearch, archiveList);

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
  let active: BoardColumnId | typeof ARCHIVE_TAB = 'ideas';
  /** The archive list for the current search; read-only. */
  let archived: BoardCard[] = [];
  let archiveToken = 0;
  let current: BoardTicket | null = null;
  let busy = false;
  let loadToken = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  /** When the board was last read (epoch ms), and whether a read is in flight. */
  let lastLoad = 0;
  let loading = false;
  /** Tickets that just changed column, highlighted on the next render. */
  let moved = new Set<number>();

  const renderCountdown = (): void => {
    countdown.textContent = data ? countdownText(data.nextDeparture, now()) : '';
  };

  const selectLane = (id: BoardColumnId | typeof ARCHIVE_TAB, focusTab = false): void => {
    active = id;
    for (const tab of tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
      const selected = tab.dataset.column === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focusTab) tab.focus();
    }
    for (const lane of lanes.querySelectorAll<HTMLElement>('.ge-board-lane')) lane.dataset.active = String(lane.dataset.column === id);
  };

  const renderArchive = (): void => {
    archiveTab.textContent = `Archive (${archived.length})`;
    archiveList.replaceChildren();
    if (archived.length === 0) archiveList.append(el('li', { cls: 'ge-board-empty', text: archiveSearch.value.trim() ? 'No archived ticket matches' : 'Nothing here' }));
    for (const item of archived) archiveList.append(card(item));
  };

  async function loadArchive(): Promise<void> {
    const token = ++archiveToken;
    try {
      const items = await api.archive(archiveSearch.value);
      if (token !== archiveToken) return;
      if (JSON.stringify(items) === JSON.stringify(archived)) return;
      archived = items;
      renderArchive();
    } catch {
      // The archive is history: a failed read keeps what is shown; the board's own errors are reported by load().
    }
  }

  archiveTab.addEventListener('click', () => selectLane(ARCHIVE_TAB));
  archiveSearch.addEventListener('input', () => void loadArchive());

  const card = (item: BoardCard): HTMLLIElement => {
    const li = el('li');
    const btn = el('button', { cls: 'ge-board-card', testid: `board-card-${item.number}` });
    btn.dataset.number = String(item.number);
    if (moved.has(item.number)) {
      btn.classList.add('ge-board-card-moved');
      btn.dataset.moved = 'true';
    }
    btn.append(el('span', { cls: 'ge-board-card-title', text: `#${item.number} ${item.title}` }));
    const chips = item.labels.filter((l) => !COLUMN_LABELS.has(l)).slice(0, MAX_CHIPS);
    // Past the critic: the merge check and the merge into the local main are running.
    if (item.labels.includes('genesis:approved')) btn.append(el('span', { cls: 'ge-board-merging', testid: 'board-merging', text: 'merging' }));
    if (item.labels.includes('genesis:signoff-wait')) btn.append(el('span', { cls: 'ge-board-merging', testid: 'board-signoff', text: 'Waiting for your sign-off' }));
    if (item.coolingUntil !== undefined && item.coolingUntil > now()) {
      btn.append(el('span', { cls: 'ge-board-merging', testid: 'board-cooling', text: coolingText(item.coolingUntil) }));
    }
    if (chips.length > 0) {
      const row = el('span', { cls: 'ge-board-chips' });
      for (const label of chips) row.append(el('span', { cls: 'ge-board-chip', testid: 'board-chip', text: shortLabel(label) }));
      btn.append(row);
    }
    btn.addEventListener('click', () => void openTicket(item.number));
    li.append(btn);
    if (PARKABLE.includes(item.column)) {
      const park = el('button', { cls: 'ge-hq-btn ge-board-card-park', testid: `board-park-${item.number}`, text: 'Park' });
      park.addEventListener('click', () => {
        park.disabled = true;
        void api.move(item.number, 'parked').then(
          (outcome) => {
            if (outcome.ok) return load();
            park.disabled = false;
            loadError.textContent = outcome.error;
          },
          (error: unknown) => {
            park.disabled = false;
            loadError.textContent = `Could not reach the server: ${errorText(error)}`;
          },
        );
      });
      li.append(park);
    }
    return li;
  };

  const render = (): void => {
    if (!data) return;
    warehouse.textContent = `Waiting for GitHub: ${data.warehouse}`;
    renderCountdown();
    const last = data.flights.find((f) => f.kind === 'flight');
    const skipped = data.flights.find((f) => f.kind === 'skipped');
    const lastText = last ? `Last flight #${last.id}: ${FLIGHT_STATUS[last.status]}` : 'No flights yet';
    lastFlight.textContent = skipped ? `${lastText} · ${skipped.count} ${skipped.count === 1 ? 'flight' : 'flights'} skipped` : lastText;
    lastFlight.title = last?.message ?? '';
    // A redraw keeps the owner's place: sideways and per-lane scroll, and the focused card or tab.
    const scrollLeft = lanes.scrollLeft;
    const laneScroll = new Map<string, number>();
    for (const lane of lanes.querySelectorAll<HTMLElement>('.ge-board-lane')) {
      laneScroll.set(lane.dataset.column ?? '', lane.querySelector<HTMLElement>('.ge-board-cards')?.scrollTop ?? 0);
    }
    const focused = (dialog.ownerDocument.activeElement as HTMLElement | null)?.closest<HTMLElement>('.ge-board-card, .ge-board-tab, [data-testid="board-archive-search"]');
    const refocus = focused
      ? focused === archiveSearch
        ? '[data-testid="board-archive-search"]'
        : focused.dataset.number
        ? `.ge-board-card[data-number="${focused.dataset.number}"]`
        : `.ge-board-tab[data-column="${focused.dataset.column}"]`
      : null;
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
      list.scrollTop = laneScroll.get(column.id) ?? 0;
    }
    tabs.append(archiveTab);
    lanes.append(archiveLane);
    renderArchive();
    lanes.scrollLeft = scrollLeft;
    selectLane(active);
    if (refocus) dialog.querySelector<HTMLElement>(refocus)?.focus();
  };

  // Arrow keys move between tabs (the phone's column picker).
  tabs.addEventListener('keydown', (e) => {
    if (!data || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    const ids: Array<BoardColumnId | typeof ARCHIVE_TAB> = [...data.columns.map((c) => c.id), ARCHIVE_TAB];
    const at = ids.indexOf(active);
    const next = ids[(at + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length]!;
    e.preventDefault();
    selectLane(next, true);
  });

  async function load(): Promise<void> {
    const token = ++loadToken;
    loading = true;
    lastLoad = now();
    void loadArchive();
    try {
      const fresh = await api.board();
      if (token !== loadToken) return;
      loadError.textContent = '';
      // Unchanged: no redraw, so nothing flickers or loses its place.
      if (data && JSON.stringify(fresh) === JSON.stringify(data)) return;
      const before = data ? placements(data) : null;
      moved = new Set();
      if (before) for (const [number, column] of placements(fresh)) if (before.get(number) !== column) moved.add(number);
      data = fresh;
      render();
      if (moved.size > 0) {
        const glowing = moved;
        setTimeout(() => {
          for (const n of glowing) {
            const btn = lanes.querySelector<HTMLElement>(`.ge-board-card[data-number="${n}"]`);
            if (!btn) continue;
            btn.classList.remove('ge-board-card-moved');
            delete btn.dataset.moved;
          }
        }, MOVED_HIGHLIGHT_MS);
      }
    } catch (error) {
      if (token !== loadToken) return;
      loadError.textContent = `Could not load the board: ${errorText(error)}`;
    } finally {
      if (token === loadToken) loading = false;
    }
  }

  /** The open ticket, re-read quietly: its column and notes stay current while it is open. */
  async function refreshTicket(): Promise<void> {
    if (!current || !detailModal.isOpen() || busy || !rejectConfirm.hidden) return;
    const number = current.number;
    try {
      const t = await api.ticket(number);
      if (!detailModal.isOpen() || busy || current?.number !== number || !rejectConfirm.hidden) return;
      if (JSON.stringify(t) === JSON.stringify(current)) return;
      const top = detailScroll.scrollTop;
      showTicket(t);
      detailScroll.scrollTop = top;
    } catch {
      // A failed quiet re-read keeps what is shown; opening the ticket again reports errors.
    }
  }

  /** A quiet re-read of the board and the open ticket; skipped while closed, hidden or busy. */
  function refresh(): void {
    if (!modal.isOpen() || !visible() || busy || loading) return;
    void load();
    void refreshTicket();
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
      if (outcome.ticket.column !== 'closed' && outcome.ticket.column !== 'archived') active = outcome.ticket.column;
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
    const column = t.column === 'archived' ? 'Archive' : (data?.columns.find((c) => c.id === t.column)?.title ?? t.column);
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
      if (outcome.ticket.column !== 'closed' && outcome.ticket.column !== 'archived') active = outcome.ticket.column;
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
    if (!timer) {
      timer = setInterval(() => {
        renderCountdown();
        if (now() - lastLoad >= refreshMs) refresh();
      }, 1000);
    }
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
    refresh,
    destroy() {
      close();
      backdrop.remove();
      detailShell.backdrop.remove();
    },
  };
}
