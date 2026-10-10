// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { busySnapshot } from '@world/fixtures';
import { mountConsole } from './console';
import { WorldStore } from '../data/store';
import type { ConfigApi } from '../data';

describe("Manager's console Park button", () => {
  let root: HTMLElement;
  let store: WorldStore;

  beforeEach(() => {
    document.body.innerHTML = '';
    root = document.createElement('div');
    document.body.append(root);
    store = new WorldStore();
  });

  it('parks a running ticket through the board move', async () => {
    store.applySnapshot(busySnapshot);
    const numbers: number[] = [];
    for (const f of store.getState().factories) {
      for (const z of f.zones) for (const a of z.agents) if (a.role === 'worker' && a.currentIssue !== null) numbers.push(a.currentIssue);
    }
    expect(numbers.length).toBeGreaterThan(0);
    const move = vi.fn(async () => ({ ok: false as const, error: 'no' }));
    mountConsole(root, { api: {} as ConfigApi, store, board: { move } });
    const button = root.querySelector<HTMLButtonElement>(`[data-testid="console-park-${numbers[0]}"]`)!;
    button.click();
    expect(move).toHaveBeenCalledWith(numbers[0], 'parked');
  });
});
