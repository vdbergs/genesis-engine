// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { busySnapshot } from '@world/fixtures';
import { mountHqPanel } from './hq-panel';
import { WorldStore } from '../data/store';

describe('HQ panel mode', () => {
  let root: HTMLElement;
  let store: WorldStore;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    store = new WorldStore();
  });

  const mode = (): HTMLElement => root.querySelector<HTMLElement>('[data-testid="hq-mode"]')!;

  it('reads Live for a live snapshot', () => {
    store.applySnapshot(busySnapshot);
    mountHqPanel(root, store, { send: async () => ({}) }, () => undefined);
    expect(mode().textContent).toBe('Live');
  });

  it('reads Replay with the speed for a replay snapshot, and follows later snapshots', () => {
    store.applySnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, replay: { speed: 60 } } });
    mountHqPanel(root, store, { send: async () => ({}) }, () => undefined);
    expect(mode().textContent).toBe('Replay 60x');
    expect(mode().dataset.mode).toBe('replay');

    store.applySnapshot(busySnapshot);
    expect(mode().textContent).toBe('Live');
  });
});
