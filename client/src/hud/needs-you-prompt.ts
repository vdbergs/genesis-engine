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
): NeedsYouPrompt {
  const { backdrop, dialog } = modalShell(root, {
    cls: 'ge-needsyou-dialog',
    testid: 'needsyou-prompt',
    titleId: 'ge-needsyou-title',
  });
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
  const body = el('div', { cls: 'ge-modal-content' });
  body.append(title, summary, retryLabel, rungs, dismiss);
  dialog.append(body);

  const dismissed = new Set<number>();
  let current: number | null = null;
  let token = 0;

  const finish = (command: ReturnType<typeof dismissCommand>, issue: number): void => {
    dismissed.add(issue);
    current = null;
    void sink.send(command);
    modal.close();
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
    if (current !== null) finish(dismissCommand(current), current);
  });

  const sync = async (): Promise<void> => {
    if (modal.isOpen()) return;
    const { factories, events } = store.getState();
    const item = pendingNeedsYou(factories, events, dismissed);
    if (!item) return;
    const mine = ++token;
    const { escalation, tiers } = await ladder();
    if (mine !== token || modal.isOpen()) return;
    current = item.issue;
    title.textContent = `#${item.issue} needs you (${item.factory.name})`;
    summary.textContent = item.summary;
    rungs.replaceChildren();
    for (const rung of retryRungs(item.factory.tier, escalation, tiers)) {
      const btn = el('button', {
        cls: 'ge-needsyou-rung',
        testid: `needsyou-rung-${rung.index}`,
        text: `${rung.index + 1}: ${rung.model}`,
        label: `Retry at rung ${rung.index + 1}, ${rung.model}`,
      });
      btn.addEventListener('click', () => {
        dismissed.add(item.issue);
        current = null;
        void sink.send(retryCommand(item.issue, rung.index, item.factory.tier));
        modal.close();
      });
      rungs.append(btn);
    }
    modal.open();
  };

  const run = (): void => void sync().catch(() => undefined);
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
