import type { StaffApi, StaffLine, StaffMember, StaffRole, StaffView } from '../data';
import { el, modalShell } from './dom';
import { formatTokens } from './format';
import { makeModal } from './modal';

export interface StaffPanel {
  /** Open the list; with a ticket, focus its card once it is listed. */
  open(issue?: number): void;
  close(): void;
  isOpen(): boolean;
  /** Re-read the staff list now (e.g. on a live event); does nothing while it is closed. */
  refresh(): void;
  destroy(): void;
}

/** How often an open staff list re-reads itself. */
export const STAFF_REFRESH_MS = 3_000;
/** How often an open terminal asks for new lines. */
export const STAFF_POLL_MS = 1_500;
/** The terminal keeps at most this many lines on the page; older ones are dropped. */
export const STAFF_MAX_LINES = 2_000;
/** Within this many pixels of the bottom counts as "at the bottom": the terminal follows. */
const FOLLOW_SLACK_PX = 24;

/** The pipeline's order: a ticket meets these roles in this order. */
const ROLE_ORDER: StaffRole[] = ['planner', 'plan_reviewer', 'worker', 'checks', 'reviewer', 'critic', 'qa', 'artist', 'auditor', 'performance_reviewer', 'foreman'];
const ROLE_NAMES: Record<StaffRole, [one: string, many: string]> = {
  planner: ['Planner', 'planners'],
  plan_reviewer: ['Plan reviewer', 'plan reviewers'],
  worker: ['Worker', 'workers'],
  // Genesis's own test runs (browser tests, the verify after merging main).
  checks: ['Test run', 'test runs'],
  reviewer: ['Reviewer', 'reviewers'],
  critic: ['Critic', 'critics'],
  qa: ['QA', 'QA'],
  artist: ['Artist', 'artists'],
  auditor: ['Auditor', 'auditors'],
  performance_reviewer: ['Performance reviewer', 'performance reviewers'],
  // Checks every ticket in progress every few minutes (src/foreman).
  foreman: ['Foreman', 'foreman checks'],
};

/** "Worker", "Plan reviewer": the role in plain words. */
export function roleName(role: StaffRole): string {
  return ROLE_NAMES[role]?.[0] ?? role;
}

/** "6 tickets: 3 workers · 2 test runs · 1 critic", in pipeline order; empty when nobody works. */
export function roleCounts(members: readonly StaffMember[]): string {
  const tickets = new Set(members.map((m) => m.issue)).size;
  const roles = ROLE_ORDER.map((role) => {
    const n = members.filter((m) => m.role === role).length;
    if (n === 0) return '';
    return `${n} ${n === 1 ? ROLE_NAMES[role][0].toLowerCase() : ROLE_NAMES[role][1]}`;
  })
    .filter(Boolean)
    .join(' · ');
  return roles ? `${tickets} ticket${tickets === 1 ? '' : 's'}: ${roles}` : '';
}

/** Time on task: "45s", "12m", "1h 05m". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** Plain words for an outcome: "approve" reads "approved". */
export function outcomeText(outcome: string | null): string {
  if (!outcome) return 'no outcome';
  return { approve: 'approved', reject: 'rejected' }[outcome] ?? outcome;
}

/** Good, bad or neither, for the outcome's colour (the words always carry the meaning too). */
function outcomeTone(outcome: string | null): 'good' | 'bad' | 'plain' {
  if (!outcome) return 'plain';
  if (/^(approve|approved|tests passed|done|merged)$/i.test(outcome)) return 'good';
  if (/reject|fail|error|limit/i.test(outcome)) return 'bad';
  return 'plain';
}

/** A test line's verdict from its wording: a failure anywhere in the first line wins. */
export function testTone(text: string): 'pass' | 'fail' {
  const first = text.split('\n', 1)[0] ?? '';
  return /\b(fail|failed|failing|error|errors)\b/i.test(first) ? 'fail' : 'pass';
}

/** Pipeline order, then oldest first: the list reads like the factory floor. */
function byRole(a: StaffMember, b: StaffMember): number {
  return ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || a.startedAt - b.startedAt;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface StaffPanelOptions {
  now?: () => number;
  /** List re-read interval while open; defaults to {@link STAFF_REFRESH_MS}. */
  refreshMs?: number;
  /** Terminal poll interval while open; defaults to {@link STAFF_POLL_MS}. */
  pollMs?: number;
  /** False while the page is hidden (a background tab): the panel then skips its reads. */
  visible?: () => boolean;
}

/**
 * Staff: every agent at work (planner, plan reviewer, worker, reviewer, critic) as a card
 * with its ticket, model, time on task and newest line, plus the ones that just finished.
 * A card opens that agent's live terminal: what it says, the tools it runs and their output,
 * followed at the bottom while the owner stays there. Everything the model wrote is shown
 * as text only. On the phone both dialogs are bottom sheets.
 */
export function mountStaffPanel(root: HTMLElement, api: StaffApi, options: StaffPanelOptions = {}): StaffPanel {
  const now = options.now ?? Date.now;
  const refreshMs = options.refreshMs ?? STAFF_REFRESH_MS;
  const pollMs = options.pollMs ?? STAFF_POLL_MS;
  const visible = options.visible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden');

  // ---- the list ----
  const { backdrop, dialog } = modalShell(root, { cls: 'ge-staff-dialog', testid: 'staff-panel', titleId: 'ge-staff-title' });
  const head = el('div', { cls: 'ge-board-head' });
  const title = el('h3', { cls: 'ge-confirm-title', text: 'Staff' });
  title.id = 'ge-staff-title';
  const closeBtn = el('button', { cls: 'ge-hq-btn', testid: 'staff-close', text: 'Close' });
  head.append(title, closeBtn);
  const counts = el('p', { cls: 'ge-staff-counts', testid: 'staff-counts' });
  const loadError = el('p', { cls: 'ge-confirm-error', testid: 'staff-error' });
  loadError.setAttribute('role', 'alert');
  const scroll = el('div', { cls: 'ge-staff-scroll', testid: 'staff-scroll' });
  dialog.append(head, counts, loadError, scroll);
  const modal = makeModal(dialog, backdrop, { onEscape: () => close() });
  closeBtn.addEventListener('click', () => close());

  // ---- a member's terminal ----
  const termShell = modalShell(root, { cls: 'ge-staff-detail-dialog', testid: 'staff-detail', titleId: 'ge-staff-detail-title' });
  const termDialog = termShell.dialog;
  const termHead = el('div', { cls: 'ge-board-head' });
  const termTitle = el('h3', { cls: 'ge-confirm-title', testid: 'staff-detail-title' });
  termTitle.id = 'ge-staff-detail-title';
  const termClose = el('button', { cls: 'ge-hq-btn', testid: 'staff-detail-close', text: 'Back' });
  termHead.append(termTitle, termClose);
  const facts = el('dl', { cls: 'ge-staff-facts', testid: 'staff-detail-facts' });
  const termError = el('p', { cls: 'ge-confirm-error', testid: 'staff-detail-error' });
  termError.setAttribute('role', 'alert');
  const termWrap = el('div', { cls: 'ge-staff-term-wrap' });
  const terminal = el('div', { cls: 'ge-staff-term', testid: 'staff-terminal', label: 'Terminal' });
  // A log, but not read aloud line by line: it can move several times a second.
  terminal.setAttribute('role', 'log');
  terminal.setAttribute('aria-live', 'off');
  terminal.tabIndex = 0;
  const jump = el('button', { cls: 'ge-staff-jump', testid: 'staff-jump', text: 'Jump to latest' });
  jump.hidden = true;
  termWrap.append(terminal, jump);
  const finished = el('p', { cls: 'ge-staff-finished', testid: 'staff-finished' });
  finished.setAttribute('role', 'status');
  finished.hidden = true;
  termDialog.append(termHead, facts, termError, termWrap, finished);
  const termModal = makeModal(termDialog, termShell.backdrop, { onEscape: () => closeTerminal() });
  termClose.addEventListener('click', () => closeTerminal());

  // ---- list state ----
  let view: StaffView | null = null;
  let loadToken = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let lastLoad = 0;
  let loading = false;
  let recentOpen = false;
  /** The ticket whose card the next draw focuses (a click on its line), or null. */
  let wantedIssue: number | null = null;

  const statsText = (m: StaffMember): string =>
    [m.turns > 0 ? `${m.turns} turn${m.turns === 1 ? '' : 's'}` : '', `${formatTokens(m.tokens.input + m.tokens.output)} tokens`].filter(Boolean).join(' · ');

  /** Time on task for a card or the terminal: running while working, fixed once ended. */
  const onTask = (m: StaffMember): number => (m.endedAt ?? now()) - m.startedAt;

  const memberCard = (m: StaffMember): HTMLLIElement => {
    const li = el('li');
    const btn = el('button', { cls: 'ge-staff-card', testid: `staff-card-${m.id}` });
    btn.dataset.id = m.id;
    btn.dataset.role = m.role;
    btn.dataset.issue = String(m.issue);
    const top = el('span', { cls: 'ge-staff-card-top' });
    top.append(el('span', { cls: 'ge-staff-role', testid: 'staff-role', text: roleName(m.role) }));
    top.append(el('span', { cls: 'ge-staff-model', testid: 'staff-model', text: m.model }));
    if (m.round > 1) top.append(el('span', { cls: 'ge-staff-round', testid: 'staff-round', text: `round ${m.round}` }));
    const time = el('span', { cls: 'ge-staff-time', testid: 'staff-time', text: formatDuration(onTask(m)) });
    if (m.status === 'working') time.dataset.started = String(m.startedAt);
    top.append(time);
    btn.append(top, el('span', { cls: 'ge-staff-card-title', testid: 'staff-ticket', text: `#${m.issue} ${m.title}` }));
    const stats = el('span', { cls: 'ge-staff-stats', testid: 'staff-stats', text: statsText(m) });
    if (m.status !== 'working') {
      const outcome = el('span', { cls: 'ge-staff-outcome', testid: 'staff-outcome', text: outcomeText(m.outcome) });
      outcome.dataset.tone = outcomeTone(m.outcome);
      stats.prepend(outcome, ' · ');
    }
    btn.append(stats);
    if (m.lastLine) btn.append(el('span', { cls: 'ge-staff-last', testid: 'staff-last-line', text: m.lastLine }));
    btn.title = `${roleName(m.role)} on #${m.issue}: open the terminal`;
    btn.addEventListener('click', () => void openTerminal(m.id));
    li.append(btn);
    return li;
  };

  const render = (): void => {
    if (!view) return;
    const working = [...view.working].sort(byRole);
    counts.textContent = working.length > 0 ? roleCounts(working) : 'Nobody is working right now.';
    // A redraw keeps the owner's place: the scroll and the focused card or toggle.
    const top = scroll.scrollTop;
    const focused = (dialog.ownerDocument.activeElement as HTMLElement | null)?.closest<HTMLElement>('.ge-staff-card, .ge-staff-recent-toggle');
    const focusId = focused?.dataset.id ?? (focused ? 'recent-toggle' : null);
    scroll.replaceChildren();

    const workingSection = el('section', { cls: 'ge-staff-section', testid: 'staff-working' });
    const workingTitle = el('h4', { cls: 'ge-staff-section-title', text: `Working (${working.length})` });
    workingTitle.id = 'ge-staff-working-title';
    workingSection.setAttribute('aria-labelledby', workingTitle.id);
    const list = el('ul', { cls: 'ge-staff-cards' });
    if (working.length === 0) list.append(el('li', { cls: 'ge-board-empty', testid: 'staff-empty', text: 'Nobody is working right now.' }));
    for (const m of working) list.append(memberCard(m));
    workingSection.append(workingTitle, list);

    const recentSection = el('section', { cls: 'ge-staff-section', testid: 'staff-recent' });
    const toggle = el('button', { cls: 'ge-staff-recent-toggle', testid: 'staff-recent-toggle', text: `Recently finished (${view.recent.length})` });
    toggle.dataset.id = 'recent-toggle';
    toggle.setAttribute('aria-expanded', String(recentOpen));
    toggle.setAttribute('aria-controls', 'ge-staff-recent-list');
    const recentList = el('ul', { cls: 'ge-staff-cards', testid: 'staff-recent-list' });
    recentList.id = 'ge-staff-recent-list';
    recentList.hidden = !recentOpen;
    if (view.recent.length === 0) recentList.append(el('li', { cls: 'ge-board-empty', text: 'Nothing finished yet.' }));
    for (const m of view.recent) recentList.append(memberCard(m));
    toggle.addEventListener('click', () => {
      recentOpen = !recentOpen;
      toggle.setAttribute('aria-expanded', String(recentOpen));
      recentList.hidden = !recentOpen;
    });
    const recentTitle = el('h4', { cls: 'ge-staff-section-title' });
    recentTitle.append(toggle);
    recentSection.append(recentTitle, recentList);

    scroll.append(workingSection, recentSection);
    scroll.scrollTop = top;
    if (focusId) [...scroll.querySelectorAll<HTMLElement>('[data-id]')].find((n) => n.dataset.id === focusId)?.focus();
    // Opened on a ticket (a click on its line): bring its card into view, once.
    if (wantedIssue !== null) {
      const card = [...scroll.querySelectorAll<HTMLElement>('.ge-staff-card')].find((n) => n.dataset.issue === String(wantedIssue));
      if (card) {
        wantedIssue = null;
        card.focus();
        card.scrollIntoView?.({ block: 'nearest' });
      }
    }
  };

  /** Times on task tick every second without a redraw, so nothing loses focus. */
  const tickTimes = (): void => {
    for (const span of dialog.querySelectorAll<HTMLElement>('.ge-staff-time[data-started]')) {
      span.textContent = formatDuration(now() - Number(span.dataset.started));
    }
  };

  async function load(): Promise<void> {
    const token = ++loadToken;
    loading = true;
    lastLoad = now();
    try {
      const fresh = await api.view();
      if (token !== loadToken) return;
      loadError.textContent = '';
      // Unchanged: no redraw, so nothing flickers or loses its place.
      if (view && JSON.stringify(fresh) === JSON.stringify(view)) return;
      view = fresh;
      render();
    } catch (error) {
      if (token !== loadToken) return;
      loadError.textContent = `Could not load the staff: ${errorText(error)}`;
    } finally {
      if (token === loadToken) loading = false;
    }
  }

  /** A quiet re-read of the list; skipped while closed, hidden, behind a terminal or already reading. */
  function refresh(): void {
    if (!modal.isOpen() || termModal.isOpen() || !visible() || loading) return;
    void load();
  }

  // ---- terminal state ----
  let member: StaffMember | null = null;
  let memberId: string | null = null;
  let cursor: number | undefined;
  let termToken = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let polling = false;
  let following = true;
  let unseen = 0;

  const isAtBottom = (): boolean => terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight <= FOLLOW_SLACK_PX;
  const toBottom = (): void => {
    terminal.scrollTop = terminal.scrollHeight;
  };
  const showJump = (): void => {
    jump.hidden = following;
    jump.textContent = unseen > 0 ? `Jump to latest (${unseen} new)` : 'Jump to latest';
  };
  terminal.addEventListener('scroll', () => {
    const atBottom = isAtBottom();
    if (atBottom === following) return;
    following = atBottom;
    if (following) unseen = 0;
    showJump();
  });
  jump.addEventListener('click', () => {
    following = true;
    unseen = 0;
    toBottom();
    showJump();
    terminal.focus();
  });

  const fact = (term: string, value: string, testid: string): void => {
    // A div per fact (allowed in a dl) keeps each term over its value in one grid cell.
    const pair = el('div', { cls: 'ge-staff-fact' });
    pair.append(el('dt', { text: term }), el('dd', { testid, text: value }));
    facts.append(pair);
  };

  const showFacts = (m: StaffMember): void => {
    termTitle.textContent = `${roleName(m.role)} on #${m.issue}`;
    facts.replaceChildren();
    fact('Ticket', `#${m.issue} ${m.title}`, 'staff-fact-ticket');
    fact('Model', m.model, 'staff-fact-model');
    if (m.round > 1 || m.role === 'worker') fact('Round', String(m.round), 'staff-fact-round');
    fact('Status', m.status, 'staff-fact-status');
    // The owner's local time, with the date when it is not today.
    const started = new Date(m.startedAt);
    const sameDay = started.toDateString() === new Date(now()).toDateString();
    fact('Started', sameDay ? started.toLocaleTimeString() : started.toLocaleString(), 'staff-fact-started');
    fact('Time on task', formatDuration(onTask(m)), 'staff-fact-duration');
    fact('Turns', String(m.turns), 'staff-fact-turns');
    fact('Tokens', `${formatTokens(m.tokens.input)} in · ${formatTokens(m.tokens.output)} out`, 'staff-fact-tokens');
    if (m.status !== 'working' || m.outcome) fact('Outcome', outcomeText(m.outcome), 'staff-fact-outcome');
  };

  /** One terminal line, by kind; text goes in with textContent only, since the model wrote it. */
  const lineNode = (line: StaffLine): HTMLElement => {
    const row = el('div', { cls: `ge-term-line ge-term-${line.kind}`, testid: 'staff-line' });
    row.dataset.kind = line.kind;
    row.dataset.lineId = String(line.id);
    if (line.kind === 'tool') {
      row.append(el('span', { cls: 'ge-term-prompt', text: '$ ' }), document.createTextNode(line.text));
    } else if (line.kind === 'test') {
      row.dataset.tone = testTone(line.text);
      row.textContent = line.text;
    } else if (line.kind === 'verdict') {
      const [first = '', ...rest] = line.text.split('\n');
      const verdict = el('span', { cls: 'ge-term-verdict-head', text: first });
      verdict.dataset.tone = /^approved?\b/i.test(first.trim()) ? 'good' : /^rejected?\b/i.test(first.trim()) ? 'bad' : 'plain';
      row.append(verdict);
      if (rest.length > 0) row.append(document.createTextNode(`\n${rest.join('\n')}`));
    } else {
      row.textContent = line.text;
    }
    row.title = new Date(line.at).toLocaleTimeString();
    return row;
  };

  const appendLines = (lines: StaffLine[]): void => {
    if (lines.length === 0) return;
    const wasFollowing = following;
    const fragment = document.createDocumentFragment();
    for (const line of lines) fragment.append(lineNode(line));
    terminal.append(fragment);
    // Keep the page light: drop the oldest lines past the cap, keeping the owner's view still.
    let dropped = 0;
    while (terminal.childElementCount > STAFF_MAX_LINES) {
      const oldest = terminal.firstElementChild as HTMLElement;
      dropped += oldest.offsetHeight;
      oldest.remove();
    }
    cursor = lines[lines.length - 1]!.id;
    if (wasFollowing) toBottom();
    else {
      if (dropped > 0) terminal.scrollTop = Math.max(0, terminal.scrollTop - dropped);
      unseen += lines.length;
      showJump();
    }
  };

  const stopPolling = (): void => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };

  /** One read of the open member: new lines after the cursor and its current facts. */
  async function poll(): Promise<void> {
    if (!memberId || polling || !termModal.isOpen()) return;
    const token = termToken;
    const id = memberId;
    polling = true;
    try {
      const detail = await api.detail(id, cursor);
      if (token !== termToken) return;
      termError.textContent = '';
      member = detail.member;
      showFacts(detail.member);
      appendLines(detail.lines);
      // An ended member says nothing more once a read brings no new lines: stop asking.
      if (detail.member.status !== 'working' && detail.lines.length === 0) {
        stopPolling();
        finished.textContent = `Finished: ${outcomeText(detail.member.outcome)}`;
        finished.hidden = false;
      }
    } catch (error) {
      if (token !== termToken) return;
      termError.textContent = `Could not load ${id}: ${errorText(error)}`;
    } finally {
      if (token === termToken) polling = false;
    }
  }

  async function openTerminal(id: string): Promise<void> {
    termToken += 1;
    stopPolling();
    polling = false;
    memberId = id;
    member = null;
    cursor = undefined;
    following = true;
    unseen = 0;
    terminal.replaceChildren();
    facts.replaceChildren();
    termError.textContent = '';
    finished.hidden = true;
    finished.textContent = '';
    showJump();
    termTitle.textContent = 'Loading…';
    termModal.open();
    termClose.focus();
    await poll();
    if (memberId !== id || !termModal.isOpen() || !finished.hidden) return;
    pollTimer = setInterval(() => {
      if (visible()) void poll();
    }, pollMs);
  }

  function closeTerminal(): void {
    termToken += 1;
    stopPolling();
    polling = false;
    memberId = null;
    member = null;
    termModal.close();
    // The list waited underneath; bring it up to date.
    refresh();
  }

  // ---- open / close ----
  function open(issue?: number): void {
    wantedIssue = issue ?? null;
    modal.open();
    void load();
    if (!timer) {
      timer = setInterval(() => {
        tickTimes();
        if (member?.status === 'working' && termModal.isOpen()) {
          const dd = facts.querySelector('[data-testid="staff-fact-duration"]');
          if (dd) dd.textContent = formatDuration(onTask(member));
        }
        if (now() - lastLoad >= refreshMs) refresh();
      }, 1000);
    }
    closeBtn.focus();
  }

  function close(): void {
    if (timer) clearInterval(timer);
    timer = null;
    loadToken += 1;
    loading = false;
    if (termModal.isOpen()) {
      termToken += 1;
      stopPolling();
      polling = false;
      memberId = null;
      member = null;
      termModal.close({ restoreFocus: false });
    }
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
      termShell.backdrop.remove();
    },
  };
}
