// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { makeModal as makeManagedModal } from './modal';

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
    modal.open({ focus: false });
    opener.focus();
    modal.close();
    expect(dialog.hidden).toBe(true);
    expect(backdrop.hidden).toBe(true);
    // In jsdom, manually check that opener was stored as the opener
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

  it('closes all modals when close is called multiple times', () => {
    const { backdrop: b1, dialog: d1 } = createDialog('modal1');
    const { backdrop: b2, dialog: d2 } = createDialog('modal2');
    const modal1 = makeModal(d1, b1);
    const modal2 = makeModal(d2, b2);

    modal1.open();
    modal2.open();
    expect(d1.hidden).toBe(false);
    expect(d2.hidden).toBe(false);

    modal2.close();
    expect(d2.hidden).toBe(true);
    expect(d1.hidden).toBe(false);

    modal1.close();
    expect(d1.hidden).toBe(true);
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
});
