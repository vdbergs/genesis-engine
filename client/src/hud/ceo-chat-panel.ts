/**
 * CEO chat panel: bottom sheet on mobile, modal on desktop.
 * Shows message history, input field, and handles sending messages.
 */

import { el, modalShell } from './dom';
import { makeModal } from './modal';

export interface CeoChatPanel {
  open(): void;
  close(): void;
  destroy(): void;
}

export interface CeoChatOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** Message displayed in the chat. */
interface DisplayMessage {
  role: 'user' | 'assistant';
  content: string;
  error?: boolean;
}

export function mountCeoChatPanel(root: HTMLElement, options: CeoChatOptions = {}): CeoChatPanel {
  const baseUrl = (options.baseUrl || 'http://127.0.0.1:8790').replace(/\/+$/, '');
  const fetchImpl = options.fetch ?? ((...args) => fetch(...args));

  const { backdrop, dialog } = modalShell(root, {
    cls: 'ge-ceo-chat-dialog',
    testid: 'ceo-chat-panel',
    titleId: 'ge-ceo-chat-title',
  });

  // Header
  const head = el('div', { cls: 'ge-ceo-chat-head' });
  const title = el('h3', { cls: 'ge-confirm-title', text: 'Talk to the CEO' });
  title.id = 'ge-ceo-chat-title';
  const closeBtn = el('button', { cls: 'ge-hq-btn', testid: 'ceo-chat-close', text: 'Close' });
  head.append(title, closeBtn);

  // Messages area
  const messagesArea = el('div', { cls: 'ge-ceo-chat-messages', testid: 'ceo-chat-messages' });
  messagesArea.setAttribute('role', 'log');
  messagesArea.setAttribute('aria-live', 'polite');

  // Input area
  const inputArea = el('div', { cls: 'ge-ceo-chat-input-area' });
  const input = el('input', { cls: 'ge-ceo-chat-input', testid: 'ceo-chat-input' });
  input.type = 'text';
  input.placeholder = 'Ask a question or request planning...';
  input.setAttribute('aria-label', 'Message to CEO');
  const sendBtn = el('button', { cls: 'ge-ceo-chat-send', testid: 'ceo-chat-send', text: 'Send' });

  inputArea.append(input, sendBtn);

  // Body
  const body = el('div', { cls: 'ge-ceo-chat-body' });
  body.append(messagesArea, inputArea);
  dialog.append(head, body);

  const modal = makeModal(dialog, backdrop);
  closeBtn.addEventListener('click', () => modal.close());

  // Message history and state
  const messages: DisplayMessage[] = [];
  let sending = false;

  const renderMessages = (): void => {
    messagesArea.innerHTML = '';
    for (const msg of messages) {
      const msgEl = el('div', { cls: `ge-ceo-chat-message ge-ceo-chat-${msg.role}` });
      const content = el('p', { cls: 'ge-ceo-chat-text', text: msg.content });
      if (msg.error) {
        msgEl.setAttribute('role', 'alert');
        msgEl.classList.add('ge-ceo-chat-error');
      }
      msgEl.append(content);
      messagesArea.append(msgEl);
    }
    // Scroll to bottom
    messagesArea.scrollTop = messagesArea.scrollHeight;
  };

  const send = async (): Promise<void> => {
    if (sending) return;
    const message = input.value.trim();
    if (!message) return;

    sending = true;
    input.value = '';
    sendBtn.disabled = true;

    // Add user message
    messages.push({ role: 'user', content: message });
    renderMessages();

    try {
      const res = await fetchImpl(`${baseUrl}/api/ceo/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Request failed' }));
        const errorMsg = (body as { error?: string }).error || `HTTP ${res.status}`;
        messages.push({ role: 'assistant', content: errorMsg, error: true });
      } else {
        const body = (await res.json()) as { ok?: boolean; reply?: string; error?: string };
        if (body.ok && body.reply) {
          messages.push({ role: 'assistant', content: body.reply });
        } else {
          messages.push({ role: 'assistant', content: body.error || 'No response', error: true });
        }
      }
    } catch (error) {
      messages.push({
        role: 'assistant',
        content: error instanceof Error ? error.message : 'Connection error',
        error: true,
      });
    }

    renderMessages();
    // Focus back on input
    input.focus();
    sending = false;
    sendBtn.disabled = false;
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send().catch((err) => console.error('Chat send error:', err));
    }
  });

  sendBtn.addEventListener('click', () => {
    send().catch((err) => console.error('Chat send error:', err));
  });

  return {
    open: () => {
      modal.open();
      input.focus();
    },
    close: () => modal.close(),
    destroy() {
      modal.close();
      backdrop.remove();
    },
  };
}
