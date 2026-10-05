// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { closeAllModals, makeModal as makeManagedModal } from './modal';

const makeModal = (
  d: HTMLElement,
  b: HTMLElement,
  options: { onEscape?: () => void } = {},
): ReturnType<typeof makeManagedModal> => makeManagedModal(d, b, { focusDialog: true, ...options });

const createDialog = (id: string): { backdrop: HTMLElement; dialog: HTMLElement } => {
  const backdrop = document.createElement('div');
  backdrop.dataset.testid = `${id}-backdrop`;
  backdrop.hidden = true;
  const dialog = document.createElement('div');
  dialog.dataset.testid = id;
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  dialog.tabIndex = -1;
  dialog.hidden = true;

  const title = document.createElement('h2');
  title.id = `${id}-title`;
  title.textContent = id;

  const btn = document.createElement('button');
  btn.textContent = `Focus in ${id}`;
  btn.dataset.testid = `${id}-btn`;

  dialog.append(title, btn);
  backdrop.append(dialog);
  document.body.append(backdrop);

  return { backdrop, dialog };
};

describe('modal manager', () => {
  beforeEach(() => {
    closeAllModals();
    document.body.replaceChildren();
  });

  it('opens a modal and sets focus to the dialog', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const modal = makeModal(dialog, backdrop);
    expect(dialog.hidden).toBe(true);
    expect(backdrop.hidden).toBe(true);
    modal.open();
    expect(dialog.hidden).toBe(false);
    expect(backdrop.hidden).toBe(false);
    expect(document.activeElement).toBe(dialog);
  });

  it('closes a modal and returns focus to the opener', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const modal = makeModal(dialog, backdrop);
    const opener = document.createElement('button');
    opener.textContent = 'Open';
    document.body.prepend(opener);
    opener.focus();
    modal.open();
    expect(document.activeElement).toBe(dialog);
    modal.close();
    expect(document.activeElement).toBe(opener);
    expect(dialog.hidden).toBe(true);
    expect(backdrop.hidden).toBe(true);
    expect(modal.isOpen()).toBe(false);
  });

  it('keeps focus inside the modal when tabbing', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const modal = makeModal(dialog, backdrop);
    modal.open();
    expect(document.activeElement).toBe(dialog);
    // Simulate Tab from the dialog
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true });
    document.dispatchEvent(event);
    const btn = dialog.querySelector('button')!;
    expect(document.activeElement).toBe(btn);
  });

  it('closes only the top modal when Esc is pressed', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('limit-prompt');
    const { backdrop: b2, dialog: d2 } = createDialog('needs-you-prompt');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);

    modal1.open();
    expect(d1.hidden).toBe(false);
    modal2.open();
    expect(d2.hidden).toBe(false);

    // Press Esc to close the top modal (needs-you-prompt)
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    document.dispatchEvent(event);

    expect(d2.hidden).toBe(true);
    expect(d1.hidden).toBe(false);
  });

  it('opens a second modal while the first is open without fighting over focus', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('limit-prompt');
    const { backdrop: b2, dialog: d2 } = createDialog('needs-you-prompt');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);

    modal1.open();
    expect(document.activeElement).toBe(d1);

    modal2.open();
    expect(document.activeElement).toBe(d2);
  });

  it('returns focus to the previous modal when the top modal is closed', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('limit-prompt');
    const { backdrop: b2, dialog: d2 } = createDialog('needs-you-prompt');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);

    modal1.open();
    expect(document.activeElement).toBe(d1);
    modal2.open();
    expect(document.activeElement).toBe(d2);

    modal2.close();
    expect(d2.hidden).toBe(true);
    expect(d1.hidden).toBe(false);
    expect(document.activeElement).toBe(d1);
  });

  it('closeAllModals closes every open modal', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);
    modal1.open();
    modal2.open();
    closeAllModals();
    expect(d1.hidden).toBe(true);
    expect(d2.hidden).toBe(true);
    expect(modal1.isOpen()).toBe(false);
    expect(modal2.isOpen()).toBe(false);
  });

  it('shows only the top modal backdrop and restores the one below on close', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);
    modal1.open();
    modal2.open();
    expect(b1.hidden).toBe(true);
    expect(b2.hidden).toBe(false);
    modal2.close();
    expect(b1.hidden).toBe(false);
  });

  it('closing a non-top modal removes it from the stack without disturbing the top', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);
    modal1.open();
    modal2.open();

    modal1.close();
    expect(d1.hidden).toBe(true);
    expect(d2.hidden).toBe(false);
    expect(document.activeElement).toBe(d2);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(d2.hidden).toBe(true);
    expect(modal2.isOpen()).toBe(false);
  });

  it('reopening a modal closed while not on top does not duplicate it', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);
    modal1.open();
    modal2.open();
    modal1.close();
    modal1.open();
    expect(document.activeElement).toBe(d1);

    // Esc closes modal1 (top), then modal2; nothing is left behind.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(d1.hidden).toBe(true);
    expect(d2.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(d2.hidden).toBe(true);
  });

  it('an onEscape handler that closes a lower modal leaves the stack consistent', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2, { onEscape: () => modal1.close() });
    modal1.open();
    modal2.open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(d1.hidden).toBe(true);
    expect(d2.hidden).toBe(false);
    expect(modal2.isOpen()).toBe(true);
  });

  it('focus: false shows the modal without taking focus', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const modal = makeModal(dialog, backdrop);
    const opener = document.createElement('button');
    document.body.prepend(opener);
    opener.focus();
    modal.open({ focus: false });
    expect(dialog.hidden).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('falls back to fallbackFocus when nothing had focus', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const fallback = document.createElement('button');
    document.body.prepend(fallback);
    const modal = makeManagedModal(dialog, backdrop, { fallbackFocus: fallback });
    modal.open();
    modal.close();
    expect(document.activeElement).toBe(fallback);
  });

  it('close with restoreFocus: false leaves focus alone', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const opener = document.createElement('button');
    document.body.prepend(opener);
    opener.focus();
    const modal = makeModal(dialog, backdrop);
    modal.open();
    modal.close({ restoreFocus: false });
    expect(document.activeElement).not.toBe(opener);
  });

  it('pulls focus back into the top modal when Tab is pressed from outside it', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);
    modal1.open();
    modal2.open();
    d1.querySelector('button')!.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(d2.querySelector('button'));
  });

  it('isOpen returns the correct state', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const modal = makeModal(dialog, backdrop);
    expect(modal.isOpen()).toBe(false);
    modal.open();
    expect(modal.isOpen()).toBe(true);
    modal.close();
    expect(modal.isOpen()).toBe(false);
  });

  it('can reopen a modal after closing it', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const modal = makeModal(dialog, backdrop);
    modal.open();
    expect(modal.isOpen()).toBe(true);
    modal.close();
    expect(modal.isOpen()).toBe(false);
    modal.open();
    expect(modal.isOpen()).toBe(true);
  });

  it('calls onEscape callback when Esc is pressed', () => {
    const { backdrop, dialog } = createDialog('modal1');
    let escaped = false;
    const modal = makeModal(dialog, backdrop, { onEscape: () => { escaped = true; } });
    modal.open();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    document.dispatchEvent(event);
    expect(escaped).toBe(true);
    expect(dialog.hidden).toBe(false); // onEscape prevents default close
  });
  const addButtons = (dialog: HTMLElement): HTMLElement[] => {
    const extra = document.createElement('button');
    extra.textContent = 'Second';
    dialog.append(extra);
    return [...dialog.querySelectorAll<HTMLElement>('button')];
  };
  const press = (key: string, shiftKey = false): KeyboardEvent => {
    const e = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
    document.dispatchEvent(e);
    return e;
  };

  it('wraps Tab from last to first and Shift+Tab from first to last', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const modal = makeModal(dialog, backdrop);
    const [first, last] = addButtons(dialog) as [HTMLElement, HTMLElement];
    modal.open();
    last.focus();
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(press('Tab', true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
    first.focus();
    expect(press('Tab').defaultPrevented).toBe(false);
  });

  it('Esc on the top modal returns focus to the modal below, not the original trigger', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    const trigger = document.createElement('button');
    document.body.prepend(trigger);
    trigger.focus();
    makeModal(d1, b1).open();
    makeModal(d2, b2).open();
    press('Escape');
    expect(d2.hidden).toBe(true);
    expect(b1.hidden).toBe(false);
    expect(document.activeElement).toBe(d1);
    press('Escape');
    expect(document.activeElement).toBe(trigger);
  });

  it('closing the top with restoreFocus: false still moves focus off the hidden dialog', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    makeModal(d1, b1).open();
    const top = makeModal(d2, b2);
    top.open();
    top.close({ restoreFocus: false });
    expect(b1.hidden).toBe(false);
    expect(d1.contains(document.activeElement)).toBe(true);
  });

  it('falls back to fallbackFocus when the opener was removed', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const fallback = document.createElement('button');
    const opener = document.createElement('button');
    document.body.prepend(fallback, opener);
    opener.focus();
    const modal = makeManagedModal(dialog, backdrop, { fallbackFocus: fallback });
    modal.open();
    opener.remove();
    modal.close();
    expect(document.activeElement).toBe(fallback);
  });

  it('a modal opened with focus: false does not trap Tab', () => {
    const { backdrop, dialog } = createDialog('modal1');
    const outside = document.createElement('button');
    document.body.prepend(outside);
    outside.focus();
    makeModal(dialog, backdrop).open({ focus: false });
    expect(press('Tab').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(outside);
  });
});
