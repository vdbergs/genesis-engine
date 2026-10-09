import type { ReviewApi, ReviewDecision, ReviewRequest } from '../data';
import { plainText } from './ceo-chat-panel';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface ReviewPanel {
  open(): void;
  close(): void;
  isOpen(): boolean;
  /** Re-read the open requests now, open or not, so the HQ count stays live. */
  refresh(): void;
  destroy(): void;
}

/** How often the open requests are re-read (main.ts drives it), so the HQ count follows them. */
export const REVIEW_REFRESH_MS = 5_000;

export interface ReviewPanelOptions {
  /** Called with the number of open requests after every read. */
  onCount?: (count: number) => void;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const STATUS_TEXT: Record<ReviewRequest['status'], string> = {
  open: 'Open',
  approved: 'Approved',
  changes_requested: 'Changes requested',
  dismissed: 'Dismissed',
  archived: 'Archived',
};

const IMAGE = /\.(png|jpe?g)$/i;

/**
 * The Reviews inbox: visuals the workers and the CEO sent to the owner. The list shows open
 * requests newest first (the Archive tab is read-only); a request opens its visuals, the
 * question, the ticket and the answer buttons with a note. Visuals are untrusted: images load
 * as images, SVG and HTML only in an iframe with an empty sandbox (no scripts, no same-origin),
 * and nothing is ever put into the page itself. On the phone the panel is a bottom sheet.
 */
export function mountReviewPanel(root: HTMLElement, api: ReviewApi, options: ReviewPanelOptions = {}): ReviewPanel {
  const { backdrop, dialog } = modalShell(root, { cls: 'ge-board-dialog ge-review-dialog', testid: 'review-panel', titleId: 'ge-review-title' });
  const head = el('div', { cls: 'ge-board-head' });
  const title = el('h3', { cls: 'ge-confirm-title', testid: 'review-title', text: 'Reviews' });
  title.id = 'ge-review-title';
  const closeBtn = el('button', { cls: 'ge-hq-btn', testid: 'review-close', text: 'Close' });
  head.append(title, closeBtn);

  const tabs = el('div', { cls: 'ge-review-tabs', testid: 'review-tabs' });
  tabs.setAttribute('role', 'tablist');
  const openTab = el('button', { cls: 'ge-review-tab', testid: 'review-tab-open' });
  const archiveTab = el('button', { cls: 'ge-review-tab', testid: 'review-tab-archive', text: 'Archive' });
  for (const tab of [openTab, archiveTab]) tab.setAttribute('role', 'tab');
  tabs.append(openTab, archiveTab);

  const loadError = el('p', { cls: 'ge-confirm-error', testid: 'review-error' });
  loadError.setAttribute('role', 'alert');
  const list = el('ul', { cls: 'ge-review-list', testid: 'review-list' });

  const detail = el('div', { cls: 'ge-review-detail', testid: 'review-detail' });
  detail.hidden = true;
  const back = el('button', { cls: 'ge-hq-btn', testid: 'review-back', text: 'Back to the list' });
  const detailTitle = el('h4', { cls: 'ge-review-detail-title', testid: 'review-detail-title' });
  const meta = el('p', { cls: 'ge-board-detail-meta', testid: 'review-detail-meta' });
  const ticketLink = el('p', { cls: 'ge-board-detail-meta', testid: 'review-detail-ticket' });
  const question = el('p', { cls: 'ge-board-text', testid: 'review-detail-question' });
  const visuals = el('div', { cls: 'ge-review-visuals', testid: 'review-visuals' });
  const answered = el('p', { cls: 'ge-board-text', testid: 'review-detail-answer' });
  const form = el('div', { cls: 'ge-review-answer', testid: 'review-answer' });
  const note = el('textarea', { cls: 'ge-board-input', testid: 'review-note', label: 'Note to the sender' });
  note.placeholder = 'Note (needed when asking for changes)';
  note.rows = 3;
  note.maxLength = 2000;
  const buttons = el('div', { cls: 'ge-board-actions' });
  const approveBtn = el('button', { cls: 'ge-hq-btn', testid: 'review-approve', text: 'Approve' });
  const changesBtn = el('button', { cls: 'ge-hq-btn', testid: 'review-changes', text: 'Request changes' });
  const dismissBtn = el('button', { cls: 'ge-hq-btn', testid: 'review-dismiss', text: 'Dismiss' });
  buttons.append(approveBtn, changesBtn, dismissBtn);
  form.append(note, buttons);
  const detailError = el('p', { cls: 'ge-confirm-error', testid: 'review-detail-error' });
  detailError.setAttribute('role', 'alert');
  const scroll = el('div', { cls: 'ge-board-detail-scroll ge-review-scroll' });
  scroll.append(detailTitle, meta, ticketLink, question, visuals, answered);
  detail.append(back, scroll, form, detailError);

  dialog.append(head, tabs, loadError, list, detail);
  const modal = makeModal(dialog, backdrop, { onEscape: () => (detail.hidden ? close() : showList()) });
  closeBtn.addEventListener('click', () => close());

  let tab: 'open' | 'archive' = 'open';
  let openRequests: ReviewRequest[] = [];
  let archived: ReviewRequest[] = [];
  let archiveTotal = 0;
  let current: ReviewRequest | null = null;
  let busy = false;
  let token = 0;

  const renderTabs = (): void => {
    openTab.textContent = `Open (${openRequests.length})`;
    openTab.setAttribute('aria-selected', String(tab === 'open'));
    archiveTab.setAttribute('aria-selected', String(tab === 'archive'));
  };

  const renderList = (): void => {
    renderTabs();
    list.replaceChildren();
    const items = tab === 'open' ? openRequests : archived;
    if (items.length === 0) list.append(el('li', { cls: 'ge-board-empty', testid: 'review-empty', text: tab === 'open' ? 'Nothing to review' : 'Nothing archived yet' }));
    for (const item of items) {
      const li = el('li');
      const btn = el('button', { cls: 'ge-board-card', testid: `review-item-${item.id}` });
      btn.append(el('span', { cls: 'ge-board-card-title', text: item.title }));
      const sub = [item.ticket !== null ? `#${item.ticket}` : 'no ticket', `from ${item.fromRole} (${item.fromModel})`, new Date(item.createdAt).toLocaleString()];
      if (tab === 'archive') sub.push(STATUS_TEXT[item.status]);
      btn.append(el('span', { cls: 'ge-board-chips', text: sub.join(' · ') }));
      btn.addEventListener('click', () => void show(item.id));
      li.append(btn);
      list.append(li);
    }
    if (tab === 'archive' && archived.length < archiveTotal) {
      const more = el('button', { cls: 'ge-hq-btn', testid: 'review-more', text: 'Load more' });
      more.addEventListener('click', () => void loadArchive(true));
      const li = el('li');
      li.append(more);
      list.append(li);
    }
  };

  async function loadOpen(): Promise<void> {
    try {
      openRequests = await api.list();
      loadError.textContent = '';
      options.onCount?.(openRequests.length);
      if (modal.isOpen() && detail.hidden && tab === 'open') renderList();
      else renderTabs();
    } catch (error) {
      loadError.textContent = `Could not load the reviews: ${errorText(error)}`;
    }
  }

  async function loadArchive(more = false): Promise<void> {
    try {
      const page = await api.archive({ offset: more ? archived.length : 0 });
      archived = more ? [...archived, ...page.items] : page.items;
      archiveTotal = page.total;
      loadError.textContent = '';
      if (tab === 'archive' && detail.hidden) renderList();
    } catch (error) {
      loadError.textContent = `Could not load the archive: ${errorText(error)}`;
    }
  }

  const selectTab = (next: 'open' | 'archive'): void => {
    tab = next;
    showList();
    renderList();
    void (next === 'open' ? loadOpen() : loadArchive());
  };
  openTab.addEventListener('click', () => selectTab('open'));
  archiveTab.addEventListener('click', () => selectTab('archive'));

  function showList(): void {
    detail.hidden = true;
    list.hidden = false;
    tabs.hidden = false;
    current = null;
    renderList();
  }
  back.addEventListener('click', () => showList());

  /** A visual: an image as an image; SVG and HTML in an iframe with no script, no same-origin, no network. */
  const visual = (request: ReviewRequest, name: string): HTMLElement => {
    const figure = el('figure', { cls: 'ge-review-visual', testid: 'review-visual' });
    const url = api.fileUrl(request.id, name);
    if (IMAGE.test(name)) {
      const img = el('img', { cls: 'ge-review-image', label: name });
      img.alt = name;
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.src = url;
      figure.append(img);
    } else {
      const frame = el('iframe', { cls: 'ge-review-frame', testid: 'review-frame', label: name });
      frame.setAttribute('sandbox', '');
      frame.referrerPolicy = 'no-referrer';
      frame.title = name;
      frame.src = url;
      figure.append(frame);
    }
    figure.append(el('figcaption', { text: name }));
    return figure;
  };

  const showRequest = (request: ReviewRequest): void => {
    current = request;
    detailTitle.textContent = request.title;
    meta.textContent = `from ${request.fromRole} (${request.fromModel}) · ${new Date(request.createdAt).toLocaleString()} · ${STATUS_TEXT[request.status]}`;
    ticketLink.textContent = request.ticket !== null ? `Ticket #${request.ticket}` : 'No ticket';
    question.textContent = plainText(request.question);
    visuals.replaceChildren(...request.files.map((name) => visual(request, name)));
    answered.textContent = request.status === 'open' ? '' : `${STATUS_TEXT[request.status]}${request.answer ? `: ${request.answer}` : ''}`;
    // The archive is read-only: only an open request can be answered.
    form.hidden = request.status !== 'open';
    note.value = '';
    detailError.textContent = '';
    list.hidden = true;
    tabs.hidden = true;
    detail.hidden = false;
    back.focus();
  };

  async function show(id: number): Promise<void> {
    const mine = ++token;
    try {
      const request = await api.get(id);
      if (mine === token && modal.isOpen()) showRequest(request);
    } catch (error) {
      loadError.textContent = `Could not load the request: ${errorText(error)}`;
    }
  }

  async function answer(decision: ReviewDecision): Promise<void> {
    if (!current || busy) return;
    const text = note.value.trim();
    if (decision === 'changes' && !text) {
      detailError.textContent = 'Say what to change first.';
      note.focus();
      return;
    }
    busy = true;
    for (const b of [approveBtn, changesBtn, dismissBtn]) b.disabled = true;
    try {
      const outcome = await api.answer(current.id, decision, text || undefined);
      if (!outcome.ok) {
        detailError.textContent = outcome.error;
        return;
      }
      openRequests = openRequests.filter((r) => r.id !== outcome.request.id);
      options.onCount?.(openRequests.length);
      tab = 'open';
      showList();
      void loadOpen();
    } catch (error) {
      detailError.textContent = `Could not reach the server: ${errorText(error)}`;
    } finally {
      busy = false;
      for (const b of [approveBtn, changesBtn, dismissBtn]) b.disabled = false;
    }
  }
  approveBtn.addEventListener('click', () => void answer('approve'));
  changesBtn.addEventListener('click', () => void answer('changes'));
  dismissBtn.addEventListener('click', () => void answer('dismiss'));

  function open(): void {
    modal.open();
    tab = 'open';
    showList();
    void loadOpen();
    closeBtn.focus();
  }

  function close(): void {
    token += 1;
    modal.close();
  }

  function refresh(): void {
    if (busy) return;
    void loadOpen();
  }

  renderTabs();
  return {
    open,
    close,
    isOpen: () => modal.isOpen(),
    refresh,
    destroy() {
      close();
      backdrop.remove();
    },
  };
}
