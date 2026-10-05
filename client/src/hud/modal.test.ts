// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EscalationConfig, TiersConfig } from '@config/types';
import { limitReachedSnapshot } from '@world/fixtures';
import type { WorldSnapshot } from '@world/types';
import { WorldStore } from '../data/store';
import { modalShell } from './dom';
import { mountFactoryPanel } from './factory-panel';
import { mountLimitPrompt } from './limit-prompt';
import { closeAllModals, makeModal } from './modal';
import { mountNeedsYouPrompt } from './needs-you-prompt';

const press = (key: string, shiftKey = false): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
  (document.activeElement ?? document).dispatchEvent(e);
  return e;
};

/** Tab as a browser does it: the manager may move focus, else focus goes to the next control. */
const tab = (shiftKey = false): void => {
  if (press('Tab', shiftKey).defaultPrevented) return;
  const all = [
    ...document.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'),
  ].filter((node) => !node.closest('[hidden]'));
  const at = all.indexOf(document.activeElement as HTMLElement);
  all[(at + (shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const q = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

/** A real HUD dialog shell with two buttons. */
const dialog = (
  id: string,
): { backdrop: HTMLElement; dialog: HTMLElement; buttons: HTMLElement[] } => {
  const shell = modalShell(document.body, { cls: id, testid: id, titleId: `${id}-title` });
  const buttons = ['one', 'two'].map((name) => {
    const b = document.createElement('button');
    b.textContent = `${id} ${name}`;
    shell.dialog.append(b);
    return b;
  });
  return { ...shell, buttons };
};

const button = (text: string): HTMLButtonElement => {
  const b = document.createElement('button');
  b.textContent = text;
  document.body.append(b);
  return b;
};

beforeEach(() => {
  closeAllModals();
  document.body.replaceChildren();
});

describe('modal manager', () => {
  it('moves focus in, traps Tab both ways, and returns focus to the opener', () => {
    const a = dialog('a');
    const modal = makeModal(a.dialog, a.backdrop);
    const opener = button('open');
    opener.focus();

    modal.open();
    expect(a.dialog.hidden).toBe(false);
    expect(a.dialog.getAttribute('aria-modal')).toBe('true');
    const [first, last] = a.buttons as [HTMLElement, HTMLElement];
    expect(document.activeElement).toBe(first);
    expect(press('Tab', true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    // Focus that escaped the dialog is pulled back in.
    opener.focus();
    press('Tab');
    expect(document.activeElement).toBe(first);

    modal.close();
    expect(a.dialog.hidden).toBe(true);
    expect(a.backdrop.hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it('shows one modal at a time: a new one hides the one below until it closes', () => {
    const a = dialog('a');
    const b = dialog('b');
    const ma = makeModal(a.dialog, a.backdrop);
    const mb = makeModal(b.dialog, b.backdrop);
    const opener = button('open');
    opener.focus();
    ma.open();
    mb.open();
    expect(a.backdrop.hidden).toBe(true);
    expect(b.backdrop.hidden).toBe(false);
    expect(document.activeElement).toBe(b.buttons[0]);

    press('Escape');
    expect(mb.isOpen()).toBe(false);
    expect(ma.isOpen()).toBe(true);
    expect(a.backdrop.hidden).toBe(false);
    expect(document.activeElement).toBe(a.buttons[0]);

    press('Escape');
    expect(ma.isOpen()).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('closing a modal that is not on top leaves the top alone and the stack clean', () => {
    const a = dialog('a');
    const b = dialog('b');
    const ma = makeModal(a.dialog, a.backdrop);
    const mb = makeModal(b.dialog, b.backdrop);
    ma.open();
    mb.open();
    ma.close();
    expect(ma.isOpen()).toBe(false);
    expect(b.backdrop.hidden).toBe(false);
    expect(document.activeElement).toBe(b.buttons[0]);

    // Reopened, it goes on top once; two Escapes empty the stack.
    ma.open();
    expect(document.activeElement).toBe(a.buttons[0]);
    press('Escape');
    expect(ma.isOpen()).toBe(false);
    expect(mb.isOpen()).toBe(true);
    press('Escape');
    expect(mb.isOpen()).toBe(false);
    expect(press('Tab').defaultPrevented).toBe(false);
  });

  it('an onEscape handler runs only for the top modal', () => {
    const a = dialog('a');
    const b = dialog('b');
    const onA = vi.fn();
    const ma = makeModal(a.dialog, a.backdrop, { onEscape: onA });
    const mb = makeModal(b.dialog, b.backdrop, { onEscape: () => ma.close() });
    ma.open();
    mb.open();
    press('Escape');
    expect(onA).not.toHaveBeenCalled();
    expect(ma.isOpen()).toBe(false);
    expect(mb.isOpen()).toBe(true);
    expect(b.backdrop.hidden).toBe(false);
  });

  it('closeAllModals closes every modal', () => {
    const a = dialog('a');
    const b = dialog('b');
    const ma = makeModal(a.dialog, a.backdrop);
    const mb = makeModal(b.dialog, b.backdrop);
    ma.open();
    mb.open();
    closeAllModals();
    expect(ma.isOpen()).toBe(false);
    expect(mb.isOpen()).toBe(false);
    expect(a.dialog.hidden && b.dialog.hidden).toBe(true);
  });

  it('restoreFocus: false skips the opener', () => {
    const a = dialog('a');
    const modal = makeModal(a.dialog, a.backdrop);
    const opener = button('open');
    opener.focus();
    modal.open();
    modal.close({ restoreFocus: false });
    expect(document.activeElement).toBe(document.body);
    opener.focus();
    modal.open();
    modal.close();
    expect(document.activeElement).toBe(opener);
  });

  it('falls back to fallbackFocus when the opener is gone', () => {
    const a = dialog('a');
    const fallback = button('fallback');
    const opener = button('open');
    opener.focus();
    const modal = makeModal(a.dialog, a.backdrop, { fallbackFocus: fallback });
    modal.open();
    opener.remove();
    modal.close();
    expect(document.activeElement).toBe(fallback);
  });

  it('focus: false shows a passive modal that neither takes focus nor traps Tab', () => {
    const a = dialog('a');
    const modal = makeModal(a.dialog, a.backdrop, { focusDialog: true });
    const outside = button('outside');
    outside.focus();
    modal.open({ focus: false });
    expect(a.dialog.hidden).toBe(false);
    expect(a.dialog.getAttribute('aria-modal')).toBe('false');
    expect(document.activeElement).toBe(outside);
    expect(press('Tab').defaultPrevented).toBe(false);

    // Another handler that takes Esc wins; otherwise Esc closes the passive modal.
    const other = (e: KeyboardEvent): void => e.preventDefault();
    outside.addEventListener('keydown', other);
    press('Escape');
    expect(modal.isOpen()).toBe(true);
    outside.removeEventListener('keydown', other);

    // Opening it with focus makes it modal.
    modal.open();
    expect(a.dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(a.dialog);
    press('Escape');
    expect(modal.isOpen()).toBe(false);
    expect(document.activeElement).toBe(outside);
  });

  it('a passive modal waits beneath a modal the user is answering', () => {
    const a = dialog('a');
    const b = dialog('b');
    const ma = makeModal(a.dialog, a.backdrop);
    const passive = makeModal(b.dialog, b.backdrop);
    ma.open();
    passive.open({ focus: false });
    expect(b.backdrop.hidden).toBe(true);
    expect(document.activeElement).toBe(a.buttons[0]);
    press('Escape');
    expect(ma.isOpen()).toBe(false);
    expect(b.backdrop.hidden).toBe(false);
    expect(passive.isOpen()).toBe(true);
  });

  it('forgets a modal whose dialog was removed from the page', () => {
    const a = dialog('a');
    const ma = makeModal(a.dialog, a.backdrop);
    ma.open();
    a.backdrop.remove();
    expect(press('Tab').defaultPrevented).toBe(false);
    expect(ma.isOpen()).toBe(false);
  });
});

describe('real prompts through the manager', () => {
  const escalation: EscalationConfig = [
    { model: 'haiku', max_rounds: 3 },
    { model: 'sonnet', max_rounds: 2 },
    'needs_you',
  ];
  const tiers = { bronze: {}, silver: {}, gold: {} } as unknown as TiersConfig;
  const factory = limitReachedSnapshot.factories[0]!;
  const limitAndNeedsYou = (): WorldSnapshot => ({
    ...limitReachedSnapshot,
    factories: [{ ...factory, nameplate: 'needs-you' }, ...limitReachedSnapshot.factories.slice(1)],
    events: [{ kind: 'needs_you', factory: factory.id, issue: 42, timestamp: 1 }],
  });

  it('the needs-you prompt opening over the limit prompt does not fight over focus', async () => {
    const opener = button('opener');
    opener.focus();
    const store = new WorldStore();
    store.applySnapshot(limitAndNeedsYou());
    const send = vi.fn().mockResolvedValue({});
    mountLimitPrompt(document.body, store, { send });
    const limit = q('limit-prompt');
    expect(limit.hidden).toBe(false);
    expect(limit.contains(document.activeElement)).toBe(true);

    mountNeedsYouPrompt(document.body, store, { send }, async () => ({ escalation, tiers }));
    await flush();
    const needsYou = q('needsyou-prompt');
    expect(needsYou.hidden).toBe(false);
    expect(q('limit-prompt-backdrop').hidden).toBe(true);
    expect(needsYou.contains(document.activeElement)).toBe(true);

    // Tab cycles inside the needs-you prompt only.
    const seen = new Set<Element | null>();
    for (let i = 0; i < 12; i++) {
      tab();
      seen.add(document.activeElement);
    }
    for (const node of seen) expect(needsYou.contains(node)).toBe(true);

    // Esc closes only the needs-you prompt; the limit prompt comes back with focus.
    press('Escape');
    expect(needsYou.hidden).toBe(true);
    expect(limit.hidden).toBe(false);
    expect(q('limit-prompt-backdrop').hidden).toBe(false);
    expect(limit.contains(document.activeElement)).toBe(true);

    // Choosing a raise option closes it and focus goes back where it was.
    q('limit-raise-60').click();
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(limit.hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it('the factory panel is a labelled modal that traps focus and returns it', () => {
    const store = new WorldStore();
    store.applySnapshot({
      ...limitReachedSnapshot,
      hq: {
        ...limitReachedSnapshot.hq,
        usage: { ...limitReachedSnapshot.hq.usage, awaitingCEO: false },
      },
    });
    const canvas = button('canvas');
    const panel = mountFactoryPanel(document.body, store, { send: vi.fn() }, canvas);
    const dialogEl = q('factory-panel');
    const opener = button('list item');
    opener.focus();

    panel.open(factory.id);
    expect(dialogEl.getAttribute('role')).toBe('dialog');
    expect(dialogEl.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialogEl.getAttribute('aria-labelledby')!)!.textContent).toBe(
      factory.name,
    );
    expect(document.activeElement).toBe(dialogEl);
    for (let i = 0; i < 6; i++) {
      tab();
      expect(dialogEl.contains(document.activeElement)).toBe(true);
    }
    press('Escape');
    expect(dialogEl.hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
    panel.destroy();
  });
});
