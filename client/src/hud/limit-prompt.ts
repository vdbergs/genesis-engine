import type { WorldStore } from '../data';
import { keepClosedCommand, raiseCommand, raiseOptions, type CommandSink } from './controls';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface LimitPrompt {
  destroy(): void;
}

/**
 * Modal shown while usage says awaiting-CEO: raise the weekly limit or keep the factories
 * closed until reset. Esc dismisses it for now (the paused badge stays); it returns when
 * the awaiting state starts again.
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
  const body = el('div', { cls: 'ge-modal-content' });
  body.append(title, message, options);
  dialog.append(body);

  const modal = makeModal(dialog, backdrop);
  let wasAwaiting = false;

  const choose = (command: ReturnType<typeof keepClosedCommand>): void => {
    void sink.send(command);
    modal.close();
  };

  const sync = (): void => {
    const usage = store.getState().usage;
    const awaiting = usage?.awaitingCEO === true;
    if (!usage || !awaiting) {
      wasAwaiting = false;
      modal.close();
      return;
    }
    if (wasAwaiting) return;
    wasAwaiting = true;
    message.textContent = `Claude work stopped at ${Math.round(usage.currentLimit * 100)}% of the week. Raise the limit or keep it closed until reset.`;
    options.replaceChildren();
    for (const option of raiseOptions(usage)) {
      const pct = Math.round(option * 100);
      const btn = el('button', {
        cls: 'ge-limit-option',
        testid: `limit-raise-${pct}`,
        text: `Raise to ${pct}%`,
      });
      btn.addEventListener('click', () => choose(raiseCommand(option)));
      options.append(btn);
    }
    const keep = el('button', {
      cls: 'ge-limit-option ge-limit-keep-closed',
      testid: 'limit-keep-closed',
      text: 'Keep closed until reset',
    });
    keep.addEventListener('click', () => choose(keepClosedCommand()));
    options.append(keep);
    modal.open();
  };

  sync();
  const unsubscribe = store.subscribe('usage', sync);

  return {
    destroy() {
      unsubscribe();
      modal.close();
      backdrop.remove();
    },
  };
}
