// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EscalationConfig, TiersConfig } from '@config/types';
import { limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import type { WorldSnapshot } from '@world/types';
import { WorldStore } from '../data/store';
import { mountLimitPrompt } from './limit-prompt';
import { mountNeedsYouPrompt } from './needs-you-prompt';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const q = (root: HTMLElement, id: string): HTMLElement | null =>
  root.querySelector(`[data-testid="${id}"]`);
const click = (root: HTMLElement, id: string): void => {
  q(root, id)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};

let root: HTMLElement;
beforeEach(() => {
  document.body.replaceChildren();
  root = document.createElement('div');
  document.body.append(root);
});

describe('limit prompt', () => {
  const awaiting = (raiseOptions: number[]): WorldSnapshot => ({
    ...limitReachedSnapshot,
    hq: { ...limitReachedSnapshot.hq, usage: { ...limitReachedSnapshot.hq.usage, raiseOptions } },
  });

  it('offers the raise options from the snapshot', () => {
    const store = new WorldStore();
    store.applySnapshot(awaiting([0.55, 0.75]));
    mountLimitPrompt(root, store, { send: vi.fn() });
    expect(q(root, 'limit-raise-55')).not.toBeNull();
    expect(q(root, 'limit-raise-75')).not.toBeNull();
    expect(q(root, 'limit-raise-60')).toBeNull();
  });

  it('keeps the modal open with the error when the send fails, and closes on success', async () => {
    const store = new WorldStore();
    store.applySnapshot(awaiting([0.7]));
    const send = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({});
    mountLimitPrompt(root, store, { send });
    const dialog = q(root, 'limit-prompt')!;
    click(root, 'limit-raise-70');
    await flush();
    expect(dialog.hidden).toBe(false);
    expect(q(root, 'limit-error')!.textContent).toContain('boom');
    click(root, 'limit-raise-70');
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(dialog.hidden).toBe(true);
  });

  it('can be reopened after Esc', () => {
    const store = new WorldStore();
    store.applySnapshot(awaiting([0.7]));
    const prompt = mountLimitPrompt(root, store, { send: vi.fn() });
    const dialog = q(root, 'limit-prompt')!;
    expect(dialog.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(dialog.hidden).toBe(true);
    prompt.reopen();
    expect(dialog.hidden).toBe(false);
  });
});

describe('needs-you prompt', () => {
  const escalation: EscalationConfig = [
    { model: 'haiku', max_rounds: 3 },
    { model: 'sonnet', max_rounds: 2 },
    'needs_you',
  ];
  const tiers = { bronze: {}, silver: {}, gold: {} } as unknown as TiersConfig;
  const needy = (): WorldSnapshot => ({
    ...quietSnapshot,
    factories: [
      { ...quietSnapshot.factories[0]!, nameplate: 'needs-you' },
      ...quietSnapshot.factories.slice(1),
    ],
    events: [
      { kind: 'needs_you', factory: quietSnapshot.factories[0]!.id, issue: 42, timestamp: 1 },
    ],
  });

  it('shows a failed config fetch instead of swallowing it', async () => {
    const store = new WorldStore();
    store.applySnapshot(needy());
    mountNeedsYouPrompt(root, store, { send: vi.fn() }, () =>
      Promise.reject(new Error('no config')),
    );
    await flush();
    expect(q(root, 'needsyou-prompt')!.hidden).toBe(false);
    expect(q(root, 'needsyou-error')!.textContent).toContain('no config');
  });

  it('keeps the issue un-dismissed and the modal open when the send fails', async () => {
    const store = new WorldStore();
    store.applySnapshot(needy());
    const send = vi.fn().mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce({});
    mountNeedsYouPrompt(root, store, { send }, async () => ({ escalation, tiers }));
    await flush();
    click(root, 'needsyou-dismiss');
    await flush();
    expect(q(root, 'needsyou-prompt')!.hidden).toBe(false);
    expect(q(root, 'needsyou-error')!.textContent).toContain('nope');
    click(root, 'needsyou-dismiss');
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(q(root, 'needsyou-prompt')!.hidden).toBe(true);
  });
});
