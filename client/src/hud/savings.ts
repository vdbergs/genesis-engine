import { el, modalShell } from './dom';
import { formatTokens } from './format';
import { POLL_MS } from '../data/connection';
import { makeModal } from './modal';

interface Totals {
  tokensIn: number;
  tokensOut: number;
  tokensSaved: number;
  percentSaved: number;
  calls: number;
}

interface Day extends Totals {
  byCaller: Record<string, Totals>;
  byModel: Record<string, Totals>;
}

interface Report {
  day: Day;
  /** Since this run started; null when the endpoint doesn't report it. */
  run: Totals | null;
}

export interface SavingsOptions {
  /** Resolves the /api/headroom/savings body; rejects on an error status. */
  fetchSavings: () => Promise<unknown>;
  pollMs?: number;
}

export interface Savings {
  item: HTMLButtonElement;
  destroy(): void;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function totals(v: unknown): Totals {
  const t = (v ?? {}) as Record<string, unknown>;
  return {
    tokensIn: num(t.tokensIn),
    tokensOut: num(t.tokensOut),
    tokensSaved: num(t.tokensSaved),
    percentSaved: num(t.percentSaved),
    calls: num(t.calls),
  };
}

function group(v: unknown): [string, Totals][] {
  if (!v || typeof v !== 'object') return [];
  return Object.entries(v as Record<string, unknown>)
    .map(([name, t]): [string, Totals] => [name, totals(t)])
    .sort((a, b) => b[1].tokensSaved - a[1].tokensSaved);
}

/** Today's and this run's savings from a report body, or null when there are no records. */
function parseReport(body: unknown): Report | null {
  const b = body as { day?: unknown; run?: unknown; noData?: unknown } | null;
  if (b?.noData === true) return null;
  const day = b?.day;
  if (!day || typeof day !== 'object') return null;
  const t = totals(day);
  if (t.calls <= 0) return null;
  const d = day as { byCaller?: unknown; byModel?: unknown };
  return {
    day: {
      ...t,
      byCaller: Object.fromEntries(group(d.byCaller)),
      byModel: Object.fromEntries(group(d.byModel)),
    },
    run: b?.run && typeof b.run === 'object' ? totals(b.run) : null,
  };
}

/** "12.3%": the endpoint already reports a percent. */
export function formatSavedPercent(percent: number): string {
  return `${Math.round(percent * 10) / 10}%`;
}

/**
 * Resource-bar item with today's Headroom savings, polled on the resource bar's interval. Click opens a
 * paper-card breakdown by caller and by model; no records or an error show "no data".
 */
export function mountSavings(root: HTMLElement, options: SavingsOptions): Savings {
  const item = el('button', { cls: 'ge-stat ge-savings', testid: 'savings-item' });
  const label = el('span', { text: 'Saved today' });
  const value = el('span', { cls: 'ge-num', testid: 'savings-value' });
  item.append(label, value);

  const { backdrop, dialog } = modalShell(root, {
    cls: 'ge-savings-dialog',
    testid: 'savings-modal',
    titleId: 'ge-savings-title',
  });
  const body = el('div', { cls: 'ge-modal-content' });
  const head = el('div', { cls: 'ge-prop-head' });
  const title = el('h3', { cls: 'ge-confirm-title', text: 'Headroom savings today' });
  title.id = 'ge-savings-title';
  const close = el('button', { cls: 'ge-hq-btn', testid: 'savings-close', text: 'Close' });
  head.append(title, close);
  const summary = el('p', { cls: 'ge-con-hint', testid: 'savings-summary' });
  const tables = el('div', { testid: 'savings-tables' });
  body.append(head, summary, tables);
  dialog.append(body);

  const modal = makeModal(dialog, backdrop);
  close.addEventListener('click', () => modal.close());
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) modal.close();
  });

  let report: Report | null = null;

  function table(kind: 'caller' | 'model', heading: string, rows: Record<string, Totals>): HTMLElement {
    const section = el('section');
    section.append(el('h4', { cls: 'ge-prop-h4', text: heading }));
    const t = el('table', { cls: 'ge-savings-table', testid: `savings-by-${kind}` });
    const header = t.createTHead().insertRow();
    for (const h of [kind === 'caller' ? 'Caller' : 'Model', 'Saved', '%', 'Calls']) {
      const th = el('th', { text: h });
      th.scope = 'col';
      header.append(th);
    }
    const tbody = t.createTBody();
    for (const [name, r] of Object.entries(rows)) {
      const tr = tbody.insertRow();
      tr.dataset.testid = `savings-${kind}-row`;
      tr.append(
        el('th', { text: name }),
        el('td', { cls: 'ge-num', text: formatTokens(r.tokensSaved) }),
        el('td', { cls: 'ge-num', text: formatSavedPercent(r.percentSaved) }),
        el('td', { cls: 'ge-num', text: String(r.calls) }),
      );
      (tr.firstElementChild as HTMLElement).setAttribute('scope', 'row');
    }
    section.append(t);
    return section;
  }

  function render(): void {
    tables.replaceChildren();
    if (!report) {
      value.textContent = 'no data';
      item.dataset.state = 'empty';
      item.setAttribute('aria-label', 'Headroom savings: no data');
      summary.textContent = 'No Headroom savings data yet.';
      return;
    }
    const { day, run } = report;
    const tokens = formatTokens(day.tokensSaved);
    const pct = formatSavedPercent(day.percentSaved);
    value.textContent = `${tokens} · ${pct}`;
    item.dataset.state = 'data';
    item.setAttribute(
      'aria-label',
      `Headroom savings today: ${tokens} tokens saved, ${pct}. Open the breakdown.`,
    );
    summary.textContent =
      `${tokens} tokens saved today (${pct}) over ${day.calls} calls: ` +
      `${formatTokens(day.tokensIn)} in, ${formatTokens(day.tokensOut)} out.`;
    if (run) {
      summary.textContent +=
        ` This run: ${formatTokens(run.tokensSaved)} saved (${formatSavedPercent(run.percentSaved)}), ` +
        `${formatTokens(run.tokensIn)} in, ${formatTokens(run.tokensOut)} out.`;
    }
    // Claude calls cannot be measured per call (only Headroom's daily total), so the per-call
    // tables show only when some calls were measured, e.g. local models.
    if (Object.keys(day.byCaller).length > 0) tables.append(table('caller', 'By caller', day.byCaller));
    if (Object.keys(day.byModel).length > 0) tables.append(table('model', 'By model', day.byModel));
    if (tables.childElementCount === 0) {
      tables.append(el('p', { cls: 'ge-con-hint', text: "Headroom's total for today, across every call that went through it." }));
    }
  }

  item.setAttribute('aria-haspopup', 'dialog');
  item.title = 'Show the Headroom savings breakdown';
  item.addEventListener('click', () => {
    // One modal at a time: the backdrop already blocks the page, so just don't stack on ourselves.
    if (!modal.isOpen()) modal.open();
  });

  let stopped = false;
  async function refresh(): Promise<void> {
    let next: Report | null = null;
    try {
      next = parseReport(await options.fetchSavings());
    } catch {
      next = null;
    }
    if (stopped) return;
    report = next;
    render();
  }

  render();
  void refresh();
  const timer = setInterval(() => void refresh(), options.pollMs ?? POLL_MS);

  return {
    item,
    destroy() {
      stopped = true;
      clearInterval(timer);
      modal.close();
      backdrop.remove();
    },
  };
}
