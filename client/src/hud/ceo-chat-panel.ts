import type { CeoChatApi, CeoChatMessage } from '../data';
import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface CeoChatPanel {
  open(): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

/**
 * How much of the layout viewport the on-screen keyboard covers: the part below the
 * visual viewport. Zero without a keyboard (or without visualViewport).
 */
export function keyboardInset(
  layoutHeight: number,
  visual: { height: number; offsetTop: number } | null | undefined,
): number {
  if (!visual) return 0;
  return Math.max(0, Math.round(layoutHeight - visual.height - visual.offsetTop));
}

/**
 * "Talk to the CEO": the conversation, an input and Send. The owner's message shows at
 * once, then the CEO's reply; a failure shows inline under the message. A modal card on
 * desktop, a bottom sheet on the phone that rides above the on-screen keyboard.
 */
export function mountCeoChatPanel(root: HTMLElement, api: CeoChatApi): CeoChatPanel {
  const { backdrop, dialog } = modalShell(root, {
    cls: 'ge-ceo-chat-dialog',
    testid: 'ceo-chat-panel',
    titleId: 'ge-ceo-chat-title',
  });
  const head = el('div', { cls: 'ge-ceo-chat-head' });
  const title = el('h3', { cls: 'ge-confirm-title', text: 'Talk to the CEO' });
  title.id = 'ge-ceo-chat-title';
  const closeBtn = el('button', { cls: 'ge-hq-btn', testid: 'ceo-chat-close', text: 'Close' });
  head.append(title, closeBtn);

  const log = el('div', { cls: 'ge-ceo-chat-messages', testid: 'ceo-chat-messages' });
  log.setAttribute('role', 'log');
  log.setAttribute('aria-live', 'polite');
  const empty = el('p', {
    cls: 'ge-con-hint ge-ceo-chat-empty',
    testid: 'ceo-chat-empty',
    text: 'Ask what is going on, or ask the CEO to plan something ("plan the Ollama routing work").',
  });
  log.append(empty);

  const form = el('form', { cls: 'ge-ceo-chat-form', testid: 'ceo-chat-form' });
  const input = el('input', { cls: 'ge-ceo-chat-input', testid: 'ceo-chat-input', label: 'Message to the CEO' });
  input.type = 'text';
  input.placeholder = 'Message the CEO';
  input.autocomplete = 'off';
  input.enterKeyHint = 'send';
  const sendBtn = el('button', { cls: 'ge-ceo-chat-send', testid: 'ceo-chat-send', text: 'Send' });
  sendBtn.type = 'submit';
  form.append(input, sendBtn);
  dialog.append(head, log, form);

  const modal = makeModal(dialog, backdrop, { onEscape: () => close() });
  closeBtn.addEventListener('click', () => close());

  const scrollToEnd = (): void => {
    log.scrollTop = log.scrollHeight;
  };

  const addMessage = (role: CeoChatMessage['role'], content: string): HTMLElement => {
    empty.hidden = true;
    const item = el('div', { cls: `ge-ceo-chat-message ge-ceo-chat-${role}`, testid: `ceo-chat-${role}` });
    item.append(el('p', { cls: 'ge-ceo-chat-text', text: role === 'assistant' ? plainText(content) : content }));
    log.append(item);
    scrollToEnd();
    return item;
  };

  const addError = (text: string): void => {
    const error = el('p', { cls: 'ge-confirm-error ge-ceo-chat-error', testid: 'ceo-chat-error', text });
    error.setAttribute('role', 'alert');
    log.append(error);
    scrollToEnd();
  };

  // The stored conversation loads once, the first time the panel opens.
  let historyLoaded = false;
  const loadHistory = (): void => {
    if (historyLoaded) return;
    historyLoaded = true;
    api
      .history()
      .then((messages) => {
        const first = log.querySelector('.ge-ceo-chat-message, .ge-ceo-chat-error');
        for (const m of messages) {
          const item = addMessage(m.role, m.content);
          // Older messages go above anything sent while the history was loading.
          if (first) log.insertBefore(item, first);
        }
        scrollToEnd();
      })
      .catch(() => {
        historyLoaded = false; // try again next time
      });
  };

  let sending = false;
  const setSending = (value: boolean): void => {
    sending = value;
    sendBtn.disabled = value;
    sendBtn.textContent = value ? 'Sending…' : 'Send';
    dialog.setAttribute('aria-busy', String(value));
  };

  const send = async (): Promise<void> => {
    const message = input.value.trim();
    if (sending || !message) return;
    setSending(true);
    input.value = '';
    addMessage('user', message);
    try {
      const outcome = await api.send(message);
      if (outcome.ok) addMessage('assistant', outcome.reply);
      else addError(outcome.error);
    } catch (error) {
      addError(`Could not reach the server: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSending(false);
      if (modal.isOpen()) input.focus();
    }
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void send();
  });

  // Phones: iOS overlays the keyboard on the page, so lift the sheet by the part it covers.
  const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
  const fitKeyboard = (): void => {
    const inset = keyboardInset(window.innerHeight, viewport);
    backdrop.style.setProperty('--ge-keyboard-inset', `${inset}px`);
  };

  function open(): void {
    modal.open();
    loadHistory();
    fitKeyboard();
    viewport?.addEventListener('resize', fitKeyboard);
    viewport?.addEventListener('scroll', fitKeyboard);
    input.focus();
    scrollToEnd();
  }

  function close(): void {
    viewport?.removeEventListener('resize', fitKeyboard);
    viewport?.removeEventListener('scroll', fitKeyboard);
    modal.close();
  }

  return {
    open,
    close,
    isOpen: () => modal.isOpen(),
    destroy() {
      close();
      backdrop.remove();
    },
  };
}

/**
 * The chat shows text as it is. The CEO is asked for plain text; markdown that slips
 * through (bold, headings, bullets) is turned into readable text rather than shown raw.
 */
export function plainText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '• ');
}
