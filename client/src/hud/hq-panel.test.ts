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
    expect(line().textContent).toBe('Lunch break: 2 tickets finishing, nothing new starts');

    store.applySnapshot({ ...busySnapshot, hq: { ...busySnapshot.hq, draining: { tickets: 1 } } });
    expect(line().textContent).toBe('Lunch break: 1 ticket finishing, nothing new starts');

    store.applySnapshot(busySnapshot);
    expect(line().hidden).toBe(true);
  });
});

describe('HQ panel pending changes', () => {
  let root: HTMLElement;
  let store: WorldStore;
  const at = new Date(2026, 9, 9, 9, 15).getTime();

  beforeEach(() => {
    document.body.innerHTML = '';
    root = document.createElement('div');
    document.body.append(root);
    store = new WorldStore();
    store.applySnapshot(busySnapshot);
    mountHqPanel(root, store, { send: async () => ({}) }, () => undefined);
  });

  const line = (): HTMLElement => root.querySelector('[data-testid="hq-pending"]') as HTMLElement;
  const withPending = (count: number) => ({
    ...busySnapshot,
    hq: { ...busySnapshot.hq, pendingChanges: { count, urgent: 0, oldestAt: at, due: true, detectedAt: at } },
  });

  it('is hidden when nothing waits', () => {
    expect(line().hidden).toBe(true);
  });

  it('shows the count and the oldest time, live, and hides again at zero', () => {
    store.applySnapshot(withPending(2));
    expect(line().hidden).toBe(false);
    expect(line().textContent).toBe('2 changes waiting to go live (since 09:15)');

    store.refreshSnapshot(withPending(1));
    expect(line().textContent).toBe('1 change waiting to go live (since 09:15)');

    store.refreshSnapshot(busySnapshot);
    expect(line().hidden).toBe(true);
    expect(store.getState().pendingChanges).toBeNull();
  });
});

describe('HQ panel build line', () => {
  it('is hidden until the build is known, then shows the build time and commit', () => {
    document.body.innerHTML = '';
    const root = document.createElement('div');
    document.body.append(root);
    const store = new WorldStore();
    store.applySnapshot(busySnapshot);
    const panel = mountHqPanel(root, store, { send: async () => ({}) }, () => undefined);
    const line = root.querySelector('[data-testid="hq-build"]') as HTMLElement;
    expect(line.hidden).toBe(true);

    panel.setBuild({ builtAt: new Date(2026, 9, 9, 18, 33).getTime(), commit: 'abc1234' });
    expect(line.hidden).toBe(false);
    expect(line.textContent).toBe('Built 18:33 (abc1234)');
  });
});
