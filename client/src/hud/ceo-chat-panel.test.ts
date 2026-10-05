// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CeoChatApi, CeoChatMessage, CeoChatOutcome } from '../data';
import { keyboardInset, mountCeoChatPanel, plainText, type CeoChatPanel } from './ceo-chat-panel';

/** A promise the test settles by hand, to see the panel between send and reply. */
function deferred<T>(): { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('mountCeoChatPanel', () => {
  let root: HTMLElement;
  let panel: CeoChatPanel;
  let api: { history: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> };

  const q = <T extends Element = HTMLElement>(testid: string): T =>
    root.querySelector(`[data-testid="${testid}"]`) as T;
  const bubbles = (): string[] =>
    [...root.querySelectorAll('[data-testid="ceo-chat-messages"] .ge-ceo-chat-message')].map(
      (m) => `${m.classList.contains('ge-ceo-chat-user') ? 'user' : 'ceo'}: ${m.textContent}`,
    );
  const type = (text: string): void => {
    q<HTMLInputElement>('ceo-chat-input').value = text;
  };

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    api = { history: vi.fn(() => Promise.resolve([] as CeoChatMessage[])), send: vi.fn() };
    panel = mountCeoChatPanel(root, api as unknown as CeoChatApi);
  });

  afterEach(() => {
    panel.destroy();
    root.remove();
  });

  it('opens as a dialog with a message list, an input and Send', () => {
    expect(q('ceo-chat-panel').hidden).toBe(true);
    panel.open();
    expect(q('ceo-chat-panel').hidden).toBe(false);
    expect(q('ceo-chat-panel').getAttribute('role')).toBe('dialog');
    expect(q('ceo-chat-messages').getAttribute('role')).toBe('log');
    expect(document.activeElement).toBe(q('ceo-chat-input'));
    expect(q('ceo-chat-send').textContent).toBe('Send');
  });

  it('sending a message shows it at once, then the reply', async () => {
    const reply = deferred<CeoChatOutcome>();
    api.send.mockReturnValue(reply.promise);
    panel.open();
    type('What is going on?');
    q<HTMLButtonElement>('ceo-chat-send').click();

    expect(api.send).toHaveBeenCalledWith('What is going on?');
    expect(bubbles()).toEqual(['user: What is going on?']);
    expect(q<HTMLInputElement>('ceo-chat-input').value).toBe('');
    expect(q<HTMLButtonElement>('ceo-chat-send').disabled).toBe(true);

    reply.resolve({ ok: true, reply: 'One agent is on #7.', proposals: [] });
    await flush();
    expect(bubbles()).toEqual(['user: What is going on?', 'ceo: One agent is on #7.']);
    expect(q<HTMLButtonElement>('ceo-chat-send').disabled).toBe(false);
    expect(q('ceo-chat-error')).toBeNull();
  });

  it('shows a server error inline, under the message', async () => {
    api.send.mockResolvedValue({ ok: false, error: 'The CEO could not answer: proxy down' });
    panel.open();
    type('Status?');
    q<HTMLFormElement>('ceo-chat-form').requestSubmit();
    await flush();
    expect(bubbles()).toEqual(['user: Status?']);
    const error = q('ceo-chat-error');
    expect(error.textContent).toBe('The CEO could not answer: proxy down');
    expect(error.getAttribute('role')).toBe('alert');
    expect(q<HTMLButtonElement>('ceo-chat-send').disabled).toBe(false);
  });

  it('shows an unreachable server inline', async () => {
    api.send.mockRejectedValue(new TypeError('Failed to fetch'));
    panel.open();
    type('Hello');
    q<HTMLFormElement>('ceo-chat-form').requestSubmit();
    await flush();
    expect(q('ceo-chat-error').textContent).toContain('Failed to fetch');
  });

  it('ignores an empty message and a second send while one is in flight', async () => {
    const reply = deferred<CeoChatOutcome>();
    api.send.mockReturnValue(reply.promise);
    panel.open();
    type('   ');
    q<HTMLFormElement>('ceo-chat-form').requestSubmit();
    expect(api.send).not.toHaveBeenCalled();
    type('One');
    q<HTMLFormElement>('ceo-chat-form').requestSubmit();
    type('Two');
    q<HTMLFormElement>('ceo-chat-form').requestSubmit();
    expect(api.send).toHaveBeenCalledTimes(1);
    reply.resolve({ ok: true, reply: 'Done.', proposals: [] });
    await flush();
  });

  it('loads the stored conversation on first open, once', async () => {
    api.history.mockResolvedValue([
      { role: 'user', content: 'Earlier question', timestamp: 1 },
      { role: 'assistant', content: 'Earlier answer', timestamp: 2 },
    ]);
    panel.open();
    await flush();
    expect(bubbles()).toEqual(['user: Earlier question', 'ceo: Earlier answer']);
    expect(q('ceo-chat-empty').hidden).toBe(true);
    panel.close();
    panel.open();
    await flush();
    expect(api.history).toHaveBeenCalledTimes(1);
  });

  it('closes with the Close button and with Escape', () => {
    panel.open();
    q<HTMLButtonElement>('ceo-chat-close').click();
    expect(panel.isOpen()).toBe(false);
    expect(q('ceo-chat-panel').hidden).toBe(true);
    panel.open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.isOpen()).toBe(false);
  });
});

describe('plainText', () => {
  it('turns markdown that slips through into readable text', () => {
    expect(plainText('**Three PRs are waiting:**\n- #203 (Headroom)\n* #193\n## Next\nUse `npm run verify`.')).toBe(
      'Three PRs are waiting:\n• #203 (Headroom)\n• #193\nNext\nUse npm run verify.',
    );
    expect(plainText('Plain text stays as it is.')).toBe('Plain text stays as it is.');
  });
});

describe('keyboardInset', () => {
  it('is the part of the layout viewport below the visual viewport', () => {
    expect(keyboardInset(844, { height: 500, offsetTop: 0 })).toBe(344);
    expect(keyboardInset(844, { height: 500, offsetTop: 44 })).toBe(300);
  });

  it('is zero without a keyboard or visualViewport', () => {
    expect(keyboardInset(844, { height: 844, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(844, null)).toBe(0);
  });
});
