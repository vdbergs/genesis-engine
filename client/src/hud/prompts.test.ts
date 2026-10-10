// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EscalationConfig, TiersConfig } from '@config/types';
import { limitReachedSnapshot, quietSnapshot } from '@world/fixtures';
import type { WorldSnapshot } from '@world/types';
import { WorldStore } from '../data/store';
import { mountLimitPrompt } from './limit-prompt';
import { mountFactoryPanel } from './factory-panel';
import { mountHqPanel } from './hq-panel';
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

  it('stays dismissed through later usage updates, and returns on a new awaiting state', () => {
    const store = new WorldStore();
    store.applySnapshot(awaiting([0.7]));
    mountLimitPrompt(root, store, { send: vi.fn() });
    const dialog = q(root, 'limit-prompt')!;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(dialog.hidden).toBe(true);
    store.applySnapshot(awaiting([0.7]));
    expect(dialog.hidden).toBe(true);
    store.applySnapshot(quietSnapshot);
    store.applySnapshot(awaiting([0.7]));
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

  it('shows a sign-off without retry rungs, and Later does not park it', async () => {
    const store = new WorldStore();
    const snapshot = needy();
    snapshot.events = [
      { kind: 'needs_you', factory: snapshot.factories[0]!.id, issue: 42, timestamp: 1, reason: 'owner-signoff' },
    ];
    store.applySnapshot(snapshot);
    const send = vi.fn().mockResolvedValue({});
    mountNeedsYouPrompt(root, store, { send }, async () => ({ escalation, tiers }));
    await flush();
    expect(q(root, 'needsyou-prompt')!.hidden).toBe(false);
    expect(q(root, 'needsyou-title')!.textContent).toContain('Waiting for your sign-off');
    expect(q(root, 'needsyou-rung-0')).toBeNull();
    expect(q(root, 'needsyou-dismiss')!.textContent).toBe('Later');
    click(root, 'needsyou-dismiss');
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(q(root, 'needsyou-prompt')!.hidden).toBe(true);
  });

  it('says what the last answer did when it moves on to the next issue', async () => {
    const store = new WorldStore();
    const snapshot = needy();
    snapshot.events.push({ kind: 'needs_you', factory: snapshot.factories[0]!.id, issue: 43, timestamp: 2 });
    store.applySnapshot(snapshot);
    mountNeedsYouPrompt(root, store, { send: vi.fn().mockResolvedValue({}) }, async () => ({ escalation, tiers }));
    await flush();
    const first = q(root, 'needsyou-title')!.textContent;
    expect(q(root, 'needsyou-done')!.textContent).toBe('');
    click(root, 'needsyou-rung-1');
    await flush();
    await flush();
    expect(q(root, 'needsyou-prompt')!.hidden).toBe(false);
    expect(q(root, 'needsyou-title')!.textContent).not.toBe(first);
    expect(q(root, 'needsyou-done')!.textContent).toMatch(/^Done: #4[23] will retry from sonnet\.$/);
  });

  it('calls onRetry with the issue after a retry, and not after a dismiss', async () => {
    const store = new WorldStore();
    store.applySnapshot(needy());
    const onRetry = vi.fn();
    mountNeedsYouPrompt(root, store, { send: vi.fn().mockResolvedValue({}) }, async () => ({ escalation, tiers }), { onRetry });
    await flush();
    click(root, 'needsyou-dismiss');
    await flush();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('calls onRetry once the retry command was sent', async () => {
    const store = new WorldStore();
    store.applySnapshot(needy());
    const onRetry = vi.fn();
    mountNeedsYouPrompt(root, store, { send: vi.fn().mockResolvedValue({}) }, async () => ({ escalation, tiers }), { onRetry });
    await flush();
    click(root, 'needsyou-rung-1');
    await flush();
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith(42);
  });
});

describe('command failures in the panels', () => {
  it('HQ confirm stays open with the error when the send fails, and closes on retry', async () => {
    const store = new WorldStore();
    store.applySnapshot(quietSnapshot);
    const send = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({});
    mountHqPanel(root, store, { send }, () => undefined);
    click(root, 'hq-close-all');
    click(root, 'hq-confirm-yes');
    await flush();
    expect(q(root, 'hq-confirm')!.hidden).toBe(false);
    expect(q(root, 'hq-confirm-error')!.textContent).toContain('down');
    click(root, 'hq-confirm-yes');
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(q(root, 'hq-confirm')!.hidden).toBe(true);
  });

  it('factory switch shows the error and keeps the real state when the send fails', async () => {
    const store = new WorldStore();
    store.applySnapshot(quietSnapshot);
    const factory = quietSnapshot.factories[0]!;
    const send = vi.fn().mockRejectedValue(new Error('refused'));
    const panel = mountFactoryPanel(root, store, { send });
    panel.open(factory.id, { focus: false });
    const toggle = q(root, 'factory-switch') as HTMLInputElement;
    toggle.checked = !factory.isOpen;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(q(root, 'factory-error')!.textContent).toContain('refused');
    expect(toggle.checked).toBe(factory.isOpen);
  });
});
