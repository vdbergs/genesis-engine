import type { WorldStore } from '../data';
import { keepClosedCommand, raiseCommand, type CommandSink } from './controls';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface LimitPrompt {
  destroy(): void;
  reopen(): void;
}

/**
 * Modal shown while usage says awaiting-CEO: raise the weekly limit or keep the factories
 * closed until reset. Esc dismisses it for now (the paused badge stays and `reopen()` brings
 * it back); later usage updates do not reopen it, only a new awaiting state does.
 */
export function mountLimitPrompt(
  root: HTMLElement,
  store: WorldStore,
  sink: CommandSink,
): LimitPrompt {
  const { backdrop, dialog } = modalShell(root, {
    cls: 'ge-limit-dialog',
    testid: 'limit-prompt',
    titleId: 'ge-limit-title',
  });
  const title = el('h2', {
    cls: 'ge-limit-title',
    testid: 'limit-title',
    text: 'Weekly limit reached',
  });
  title.id = 'ge-limit-title';
  const message = el('p', { cls: 'ge-limit-message', testid: 'limit-message' });
  const options = el('div', { cls: 'ge-limit-options' });
  const error = el('p', { cls: 'ge-limit-error', testid: 'limit-error' });
  const body = el('div', { cls: 'ge-modal-content' });
  body.append(title, message, options, error);
  dialog.append(body);

  let dismissed = false;
  let sending = false;

  const modal = makeModal(dialog, backdrop, {
    onEscape: () => {
      dismissed = true;
      modal.close();
    },
  });

  const clearError = (): void => {
    error.textContent = '';
  };

  const showError = (message: string): void => {
    error.textContent = message;
  };

  const disableButtons = (disabled: boolean): void => {
    for (const btn of options.querySelectorAll('button')) {
      (btn as HTMLButtonElement).disabled = disabled;
    }
  };

  const choose = async (command: ReturnType<typeof keepClosedCommand>): Promise<void> => {
    if (sending) return;
    sending = true;
    clearError();
    disableButtons(true);
    try {
      await sink.send(command);
      // Keep-closed leaves the state awaiting; the badge brings this back.
      dismissed = true;
      modal.close();
    } catch (err) {
      sending = false;
      disableButtons(false);
      showError(err instanceof Error ? err.message : String(err));
    }
  };

  const sync = (): void => {
    const usage = store.getState().usage;
    const awaiting = usage?.awaitingCEO === true;
    if (!usage || !awaiting) {
      dismissed = false;
      modal.close();
      return;
    }
    if (dismissed || modal.isOpen()) return;
    clearError();
    sending = false;
    message.textContent = `Claude work stopped at ${Math.round(usage.currentLimit * 100)}% of the week. Raise the limit or keep it closed until reset.`;
    options.replaceChildren();
    for (const option of usage.raiseOptions) {
      const pct = Math.round(option * 100);
      const btn = el('button', {
        cls: 'ge-limit-option',
        testid: `limit-raise-${pct}`,
        text: `Raise to ${pct}%`,
      });
      btn.addEventListener('click', () => void choose(raiseCommand(option)));
      options.append(btn);
    }
    const keep = el('button', {
      cls: 'ge-limit-option ge-limit-keep-closed',
      testid: 'limit-keep-closed',
      text: 'Keep closed until reset',
    });
    keep.addEventListener('click', () => void choose(keepClosedCommand()));
    options.append(keep);
    modal.open();
  };

  sync();
  const unsubscribe = store.subscribe('usage', sync);

  return {
    reopen() {
      dismissed = false;
      sync();
    },
    destroy() {
      unsubscribe();
      modal.close();
      backdrop.remove();
    },
  };
}
