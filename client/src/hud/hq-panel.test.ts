// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { busySnapshot } from '@world/fixtures';
import { mountHqPanel } from './hq-panel';
import { WorldStore } from '../data/store';

describe('HQ panel mode', () => {
  let root: HTMLElement;
  let store: WorldStore;

  beforeEach(() => {
    document.body.innerHTML = '';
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

describe('HQ drain status line', () => {
  let root: HTMLElement;
  let store: WorldStore;

  beforeEach(() => {
    document.body.innerHTML = '';
    root = document.createElement('div');
    document.body.append(root);
    store = new WorldStore();
    store.applySnapshot(busySnapshot);
    mountHqPanel(root, store, { send: async () => ({}) }, () => undefined);
  });

  const line = (): HTMLElement => root.querySelector('[data-testid="hq-draining"]') as HTMLElement;

  it('is hidden when not draining', () => {
    expect(line().hidden).toBe(true);
  });

  it('shows how many tickets are finishing while draining, and hides again after', () => {
    store.applySnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, draining: { tickets: 2 } } });
    expect(line().hidden).toBe(false);
    expect(line().textContent).toBe('Draining: 2 tickets finishing, no new work');

    store.applySnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, draining: { tickets: 1 } } });
    expect(line().textContent).toBe('Draining: 1 ticket finishing, no new work');

    store.applySnapshot(busySnapshot);
    expect(line().hidden).toBe(true);
  });
});
