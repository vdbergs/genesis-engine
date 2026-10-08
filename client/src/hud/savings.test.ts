// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_MS } from '../data/connection';
import { mountHud } from './hud';
import { fixtureSource } from './source';
import { mountSavings } from './savings';

const totals = (tokensSaved: number, percentSaved: number, calls: number) => ({
  tokensIn: Math.round(tokensSaved / (percentSaved / 100 || 1)),
  tokensOut: Math.round(tokensSaved / (percentSaved / 100 || 1)) - tokensSaved,
  tokensSaved,
  percentSaved,
  calls,
});
const report = {
  run: { ...totals(4000, 25, 3), byCaller: {}, byModel: {} },
  day: {
    ...totals(12_400, 31.25, 9),
    byCaller: { worker: totals(9000, 30, 5), critic: totals(3400, 35, 4) },
    byModel: { 'sonnet-5-5': totals(12_400, 31.25, 9) },
  },
  noData: false,
};
const zeros = { ...totals(0, 0, 0), byCaller: {}, byModel: {} };
const empty = { run: zeros, day: zeros, noData: true };

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('savings item', () => {
  let root: HTMLElement;
  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
  });
  afterEach(() => {
    root.remove();
    vi.useRealTimers();
  });

  async function mount(fetchSavings: () => Promise<unknown>) {
    const s = mountSavings(root, { fetchSavings });
    root.append(s.item);
    await flush();
    return s;
  }
  const value = (): string => root.querySelector('[data-testid=savings-value]')!.textContent!;

  it('shows tokens saved and percent saved', async () => {
    await mount(async () => report);
    expect(value()).toBe('12k · 31.3%');
  });

  it('shows the saved-token count and percent from the endpoint', async () => {
    const s = await mount(async () => report);
    expect(value()).toBe('12k · 31.3%');
    expect(s.item.dataset.state).toBe('data');
    expect(s.item.getAttribute('aria-label')).toContain('12k tokens saved, 31.3%');
    const summary = root.querySelector('[data-testid=savings-summary]')!.textContent!;
    expect(summary).toContain('This run: 4k saved (25%)');
  });

  it('shows the no data label when noData is true', async () => {
    const s = await mount(async () => empty);
    expect(value()).toBe('no data');
    expect(s.item.dataset.state).toBe('empty');
  });

  it.each([
    ['empty data', async () => empty],
    ['a 500', () => Promise.reject(new Error('savings 500'))],
  ])('shows no data for %s', async (_n, fetchSavings) => {
    const s = await mount(fetchSavings);
    expect(value()).toBe('no data');
    expect(s.item.getAttribute('aria-label')).toBe('Headroom savings: no data');
  });

  it('opens a breakdown with one row per caller and per model', async () => {
    const s = await mount(async () => report);
    s.item.click();
    const dialog = root.querySelector<HTMLElement>('[data-testid=savings-modal]')!;
    expect(dialog.hidden).toBe(false);
    expect(dialog.querySelectorAll('[data-testid=savings-caller-row]')).toHaveLength(2);
    expect(dialog.querySelectorAll('[data-testid=savings-model-row]')).toHaveLength(1);
  });

  it('has an accessible label, traps focus and closes with Escape', async () => {
    const s = await mount(async () => report);
    expect(s.item.getAttribute('aria-label')).toContain('12k tokens saved');
    s.item.focus();
    s.item.click();
    const dialog = root.querySelector<HTMLElement>('[data-testid=savings-modal]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const close = dialog.querySelector<HTMLElement>('[data-testid=savings-close]')!;
    expect(document.activeElement).toBe(close);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(close);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(dialog.hidden).toBe(true);
    expect(document.activeElement).toBe(s.item);
  });

  it("polls on the resource bar's interval", async () => {
    vi.useFakeTimers();
    const fetchSavings = vi.fn(async () => report);
    const s = mountSavings(root, { fetchSavings });
    expect(fetchSavings).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchSavings).toHaveBeenCalledTimes(2);
    s.destroy();
  });

  it('sits inside the resource bar built by mountHud', async () => {
    const unmount = mountHud(root, fixtureSource('quiet'), undefined, {
      fetchSavings: async () => report,
    });
    await flush();
    const bar = root.querySelector('[data-testid=resource-bar]');
    expect(bar?.querySelector('[data-testid=savings-item]')).not.toBeNull();
    expect(bar?.querySelector('[data-testid=savings-value]')?.textContent).toBe('12k · 31.3%');
    unmount();
  });
});
