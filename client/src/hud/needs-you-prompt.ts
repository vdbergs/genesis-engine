import { issueRef } from './format';
import type { WorldStore } from '../data';
import type { EscalationConfig, TiersConfig } from '@config/types';
import {
  dismissCommand,
  pendingNeedsYou,
  retryCommand,
  retryRungs,
  type CommandSink,
} from './controls';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface NeedsYouPrompt {
  destroy(): void;
}

/** The ladder slices the prompt needs to know which rungs a tier may retry at. */
export interface LadderSource {
  (): Promise<{ escalation: EscalationConfig; tiers: TiersConfig }>;
}

/** Modal for an issue that ran out of rungs: retry at an allowed rung, or dismiss. */
export function mountNeedsYouPrompt(
  root: HTMLElement,
  store: WorldStore,
  sink: CommandSink,
  ladder: LadderSource,
  options: { onRetry?: (issue: number) => void } = {},
): NeedsYouPrompt {
  const { backdrop, dialog } = modalShell(root, {
    cls: 'ge-needsyou-dialog',
    testid: 'needsyou-prompt',
    titleId: 'ge-needsyou-title',
  });
  // What the last answer did, shown on the next prompt so moving on is visible.
  const done = el('p', { cls: 'ge-needsyou-done', testid: 'needsyou-done' });
  done.setAttribute('role', 'status');
  const title = el('h2', { cls: 'ge-needsyou-title', testid: 'needsyou-title' });
  title.id = 'ge-needsyou-title';
  const summary = el('p', { cls: 'ge-needsyou-summary', testid: 'needsyou-summary' });
  const retryLabel = el('p', { cls: 'ge-needsyou-retry', text: 'Retry at rung:' });
  retryLabel.id = 'ge-needsyou-retry-label';
  const rungs = el('div', { cls: 'ge-needsyou-options' });
  rungs.setAttribute('role', 'group');
  rungs.setAttribute('aria-labelledby', retryLabel.id);
  const dismiss = el('button', {
    cls: 'ge-needsyou-dismiss',
    testid: 'needsyou-dismiss',
    text: 'Dismiss',
  });
  const error = el('p', { cls: 'ge-needsyou-error', testid: 'needsyou-error' });
  const body = el('div', { cls: 'ge-modal-content' });
  body.append(done, title, summary, retryLabel, rungs, dismiss, error);
  dialog.append(body);

  const dismissed = new Set<number>();
  let current: number | null = null;
  let token = 0;
  let sending = false;
  let signoff = false;

  const clearError = (): void => {
    error.textContent = '';
  };

  const showError = (message: string): void => {
    error.textContent = message;
  };

  const disableButtons = (disabled: boolean): void => {
    for (const btn of rungs.querySelectorAll('button')) {
      (btn as HTMLButtonElement).disabled = disabled;
    }
    (dismiss as HTMLButtonElement).disabled = disabled;
  };

  let lastDone = '';
  const finish = async (
    command: ReturnType<typeof dismissCommand> | ReturnType<typeof retryCommand>,
    issue: number,
    outcome: string,
    retried = false,
  ): Promise<void> => {
    if (sending) return;
    sending = true;
    clearError();
    disableButtons(true);
    try {
      await sink.send(command);
      if (retried) options.onRetry?.(issue);
      lastDone = `Done: #${issue} ${outcome}.`;
      dismissed.add(issue);
      current = null;
      sending = false;
      modal.close();
      // Straight on to the next issue waiting, if any, rather than at the next update.
      void sync();
    } catch (err) {
      sending = false;
      disableButtons(false);
      showError(err instanceof Error ? err.message : String(err));
    }
  };
  const modal = makeModal(dialog, backdrop, {
    onEscape: () => {
      // Esc only hides it; the issue stays in needs-you until the manager decides.
      if (current !== null) dismissed.add(current);
      current = null;
      modal.close();
    },
  });
  dismiss.addEventListener('click', () => {
    if (current === null) return;
    // A sign-off is not parked by closing the prompt: it stays waiting in the review inbox.
    if (signoff) {
      dismissed.add(current);
      current = null;
      modal.close();
      return;
    }
    void finish(dismissCommand(current), current, 'is parked');
  });

  const sync = async (): Promise<void> => {
    if (modal.isOpen()) return;
    const { factories, events } = store.getState();
    const item = pendingNeedsYou(factories, events, dismissed);
    if (!item) return;
    const mine = ++token;
    try {
      const { escalation, tiers } = await ladder();
      if (mine !== token || modal.isOpen()) return;
      current = item.issue;
      clearError();
      done.textContent = lastDone;
      lastDone = '';
      signoff = item.signoff === true;
      retryLabel.hidden = signoff;
      rungs.hidden = signoff;
      dismiss.textContent = signoff ? 'Later' : 'Dismiss';
      title.textContent = signoff
        ? `${issueRef(item.issue, store.getState().issueTitles)}: Waiting for your sign-off`
        : `${issueRef(item.issue, store.getState().issueTitles)} needs you (${item.factory.name})`;
      summary.textContent = item.summary;
      rungs.replaceChildren();
      for (const rung of signoff ? [] : retryRungs(item.factory.tier, escalation, tiers)) {
        const btn = el('button', {
          cls: 'ge-needsyou-rung',
          testid: `needsyou-rung-${rung.index}`,
          text: `${rung.index + 1}: ${rung.model}`,
          label: `Retry at rung ${rung.index + 1}, ${rung.model}`,
        });
        btn.addEventListener('click', () => {
          void finish(
            retryCommand(item.issue, rung.index, item.factory.tier),
            item.issue,
            `will retry from ${rung.model}`,
            true,
          );
        });
        rungs.append(btn);
      }
      modal.open();
    } catch (err) {
      if (mine !== token) return;
      current = item.issue;
      title.textContent = `${issueRef(item.issue, store.getState().issueTitles)} needs you (${item.factory.name})`;
      summary.textContent = item.summary;
      showError(err instanceof Error ? err.message : String(err));
      rungs.replaceChildren();
      const again = el('button', {
        cls: 'ge-needsyou-rung',
        testid: 'needsyou-reload',
        text: 'Try again',
      });
      again.addEventListener('click', () => {
        modal.close();
        void sync();
      });
      rungs.append(again);
      modal.open();
    }
  };

  const run = (): void => void sync();
  run();
  const offFactories = store.subscribe('factories', run);
  const offEvents = store.subscribe('events', run);

  return {
    destroy() {
      token++;
      offFactories();
      offEvents();
      modal.close();
      backdrop.remove();
    },
  };
}
