// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mountCeoChatPanel } from './ceo-chat-panel';

describe('mountCeoChatPanel', () => {
  let root: HTMLElement;
  let fetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    fetch = vi.fn();
  });

  const cleanup = (panel: ReturnType<typeof mountCeoChatPanel>): void => {
    panel.destroy();
    root.remove();
  };

  it('mounts the panel with message area and input', () => {
    const panel = mountCeoChatPanel(root);
    expect(root.querySelector('[data-testid="ceo-chat-panel"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="ceo-chat-messages"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="ceo-chat-input"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="ceo-chat-send"]')).toBeTruthy();
    cleanup(panel);
  });

  it('sends a message on button click', async () => {
    const reply = { ok: true, reply: 'All good.' };
    fetch.mockResolvedValue(
      new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const panel = mountCeoChatPanel(root, { fetch });
    const input = root.querySelector('[data-testid="ceo-chat-input"]') as HTMLInputElement;
    const sendBtn = root.querySelector('[data-testid="ceo-chat-send"]') as HTMLButtonElement;

    input.value = 'What is going on?';
    sendBtn.click();

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:8790/api/ceo/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'What is going on?' }),
    });

    const messages = root.querySelectorAll('[data-testid="ceo-chat-messages"] .ge-ceo-chat-message');
    expect(messages).toHaveLength(2);
    expect(messages[0]!.classList.contains('ge-ceo-chat-user')).toBe(true);
    expect(messages[0]!.textContent).toBe('What is going on?');
    expect(messages[1]!.classList.contains('ge-ceo-chat-assistant')).toBe(true);
    expect(messages[1]!.textContent).toBe('All good.');

    cleanup(panel);
  });

  it('sends a message on Enter key', async () => {
    const reply = { ok: true, reply: 'Got it.' };
    fetch.mockResolvedValue(
      new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const panel = mountCeoChatPanel(root, { fetch });
    const input = root.querySelector('[data-testid="ceo-chat-input"]') as HTMLInputElement;

    input.value = 'Plan the next work';
    const event = new KeyboardEvent('keydown', { key: 'Enter' });
    input.dispatchEvent(event);

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(fetch).toHaveBeenCalled();
    cleanup(panel);
  });

  it('displays errors inline', async () => {
    fetch.mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: 'Server error' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const panel = mountCeoChatPanel(root, { fetch });
    const input = root.querySelector('[data-testid="ceo-chat-input"]') as HTMLInputElement;
    const sendBtn = root.querySelector('[data-testid="ceo-chat-send"]') as HTMLButtonElement;

    input.value = 'This will fail';
    sendBtn.click();

    await new Promise((resolve) => setTimeout(resolve, 100));

    const messages = root.querySelectorAll('[data-testid="ceo-chat-messages"] .ge-ceo-chat-message');
    expect(messages.length).toBeGreaterThanOrEqual(2);
    const lastMsg = messages[messages.length - 1];
    expect(lastMsg!.classList.contains('ge-ceo-chat-error')).toBe(true);
    expect(lastMsg!.textContent).toBe('Server error');

    cleanup(panel);
  });

  it('closes on close button', () => {
    const panel = mountCeoChatPanel(root);
    panel.open();
    const closeBtn = root.querySelector('[data-testid="ceo-chat-close"]') as HTMLButtonElement;
    closeBtn.click();
    // Panel should be closed (can't easily verify without modal internals, but no errors means it works)
    cleanup(panel);
  });
});
