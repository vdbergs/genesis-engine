import type { WorldStore } from '../data';
import { approveProposalCommand, rejectProposalCommand, type CommandSink } from './controls';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface ProposalsPanel {
  open(): void;
  close(): void;
  destroy(): void;
}

function bullets(title: string, items: string[]): HTMLElement {
  const box = el('div');
  box.append(el('h4', { cls: 'ge-prop-h4', text: title }));
  const ul = el('ul', { cls: 'ge-prop-bullets' });
  for (const item of items) ul.append(el('li', { text: item }));
  box.append(ul);
  return box;
}

/**
 * CEO proposals: each pending proposal can be approved or rejected (with an optional reason).
 * A proposal leaves the list once its command went through; on failure it stays with the error.
 */
export function mountProposalsPanel(
  root: HTMLElement,
  store: WorldStore,
  sink: CommandSink,
): ProposalsPanel {
  const { backdrop, dialog } = modalShell(root, {
    cls: 'ge-proposals-dialog',
    testid: 'proposals-panel',
    titleId: 'ge-proposals-title',
  });
  const body = el('div', { cls: 'ge-modal-content' });
  const head = el('div', { cls: 'ge-prop-head' });
  const title = el('h3', { cls: 'ge-confirm-title', text: 'CEO proposals' });
  title.id = 'ge-proposals-title';
  const close = el('button', { cls: 'ge-hq-btn', testid: 'proposals-close', text: 'Close' });
  head.append(title, close);
  const empty = el('p', { cls: 'ge-con-hint', testid: 'proposals-empty', text: 'No pending proposals.' });
  const list = el('ul', { cls: 'ge-prop-list', testid: 'proposals-list' });
  body.append(head, empty, list);
  dialog.append(body);

  const modal = makeModal(dialog, backdrop);
  close.addEventListener('click', () => modal.close());

  // Ids whose command went through; hidden at once, before the next snapshot drops them.
  const done = new Set<string>();
  const rows = new Map<string, HTMLLIElement>();

  const makeRow = (id: string): HTMLLIElement => {
    const li = el('li', { cls: 'ge-prop-item', testid: 'proposal' });
    const heading = el('h4', { cls: 'ge-prop-title', testid: 'proposal-title' });
    const why = el('p', { cls: 'ge-prop-why', testid: 'proposal-why' });
    const details = el('details', { cls: 'ge-prop-details', testid: 'proposal-details' });
    const reason = el('input', { cls: 'ge-con-input', testid: 'proposal-reason' });
    reason.type = 'text';
    reason.placeholder = 'Reason (optional)';
    reason.setAttribute('aria-label', 'Reason for rejecting (optional)');
    const approve = el('button', { cls: 'ge-confirm-yes', testid: 'proposal-approve', text: 'Approve' });
    const reject = el('button', { cls: 'ge-confirm-no', testid: 'proposal-reject', text: 'Reject' });
    const buttons = el('div', { cls: 'ge-prop-buttons' });
    buttons.append(approve, reject);
    const error = el('p', { cls: 'ge-confirm-error', testid: 'proposal-error' });
    error.setAttribute('role', 'alert');
    li.append(heading, why, details, reason, buttons, error);

    let sending = false;
    const send = (command: ReturnType<typeof approveProposalCommand>): void => {
      if (sending) return;
      sending = true;
      approve.disabled = true;
      reject.disabled = true;
      error.textContent = '';
      sink
        .send(command)
        .then(() => {
          done.add(id);
          render();
        })
        .catch((err: unknown) => {
          error.textContent = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          sending = false;
          approve.disabled = false;
          reject.disabled = false;
        });
    };
    approve.addEventListener('click', () => send(approveProposalCommand(id)));
    reject.addEventListener('click', () =>
      send(rejectProposalCommand(id, reason.value.trim() || undefined)),
    );
    return li;
  };

  // Rows are kept per proposal so a snapshot never drops typed text or an expanded item.
  const render = (): void => {
    const proposals = store.getState().proposals.filter((p) => !done.has(p.id));
    const ids = new Set(proposals.map((p) => p.id));
    for (const [id, li] of rows) {
      if (!ids.has(id)) {
        li.remove();
        rows.delete(id);
      }
    }
    for (const p of proposals) {
      let li = rows.get(p.id);
      if (!li) {
        li = makeRow(p.id);
        rows.set(p.id, li);
        const heading = li.querySelector('[data-testid=proposal-title]')!;
        heading.textContent = p.title;
        li.querySelector('[data-testid=proposal-why]')!.textContent = p.why;
        const details = li.querySelector('details')!;
        details.append(
          el('summary', { text: `Build and acceptance (${p.build.length + p.acceptance.length})` }),
          bullets('Build', p.build),
          bullets('Acceptance', p.acceptance),
        );
      }
      list.append(li);
    }
    empty.hidden = proposals.length > 0;
  };
  render();
  const unsubscribe = store.subscribe('proposals', render);

  return {
    open() {
      render();
      modal.open();
    },
    close: () => modal.close(),
    destroy() {
      unsubscribe();
      modal.close();
      backdrop.remove();
    },
  };
}
