// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { mountLegendPanel, type LegendWorld } from './legend-panel';
import { WorldStore } from '../data/store';
import { ENTITY_REGISTRY, ENTITY_TYPES, type EntityType } from '../world/entities';

function fakeWorld(): LegendWorld & { highlighted: (EntityType | null)[] } {
  const highlighted: (EntityType | null)[] = [];
  return {
    highlighted,
    highlight: (type) => highlighted.push(type),
    legendInput: () => ({
      factories: [],
      commuters: [],
      visits: [{ kind: 'chief' }, { kind: 'chief' }],
      flight: { crates: 4, planeCrates: 0, overflow: 0, grounded: false, skipped: true, planeVisible: true, countdown: null },
      usage: null,
      checks: { queue: [{ id: 4, ticket: 4 }, { id: 5, ticket: 5 }] },
      gateClosed: true,
      lines: [{ round: 2, roundWarning: false }, { round: 3, roundWarning: true, stalled: true }, { round: null, roundWarning: false }],
    }),
  };
}

describe('legend panel', () => {
  it('lists every registry entry with its name, meaning and count', () => {
    const root = document.createElement('div');
    const panel = mountLegendPanel(root, new WorldStore(), fakeWorld());
    const rows = root.querySelectorAll('.ge-legend-row');
    expect(rows).toHaveLength(ENTITY_TYPES.length);
    for (const type of ENTITY_TYPES) {
      const row = root.querySelector(`[data-testid="legend-${type}"]`)!;
      expect(row.textContent).toContain(ENTITY_REGISTRY[type].name);
      expect(row.textContent).toContain(ENTITY_REGISTRY[type].meaning);
    }
    const count = (type: string): string | null | undefined =>
      root.querySelector(`[data-testid="legend-count-${type}"]`)?.textContent;
    expect(count('car')).toBe('2');
    expect(count('crate')).toBe('4');
    expect(count('plane')).toBe('1');
    expect(count('factory')).toBe('0');
    expect(count('marker.drain-gate')).toBe('1');
    expect(root.querySelector('[data-testid="legend-marker.held"]')!.textContent).toContain('Waiting on files');
    expect(root.querySelector('[data-testid="legend-marker.cooldown"]')!.textContent).toContain('Failure cooldown');
    expect(root.querySelector('[data-testid="legend-marker.stalled"]')!.textContent).toContain('Stalled line');
    expect(root.querySelector('[data-testid="legend-marker.drain-gate"]')!.textContent).toContain('Lunch break gate');
    expect(count('marker.round-badge')).toBe('2');
    expect(count('marker.round-warning')).toBe('1');
    expect(root.querySelector('[data-testid="legend-marker.round-badge"]')!.textContent).toContain('Round badge');
    expect(root.querySelector('[data-testid="legend-marker.round-warning"]')!.textContent).toContain('Round 3+ warning');
    expect(root.querySelector('[data-testid="legend-marker.flight-skipped"]')!.textContent).toContain('Skipped flight');
    expect(count('marker.flight-skipped')).toBe('1');
    panel.destroy();
    expect(root.children).toHaveLength(0);
  });

  it('highlights a type while its row is hovered or focused', () => {
    const root = document.createElement('div');
    const world = fakeWorld();
    mountLegendPanel(root, new WorldStore(), world);
    const row = root.querySelector('[data-testid="legend-car"]')!;
    row.dispatchEvent(new Event('pointerenter'));
    row.dispatchEvent(new Event('pointerleave'));
    row.dispatchEvent(new Event('focus'));
    row.dispatchEvent(new Event('blur'));
    expect(world.highlighted.slice(-4)).toEqual(['car', null, 'car', null]);
  });

  it('collapses and expands from its toggle', () => {
    const root = document.createElement('div');
    const world = fakeWorld();
    mountLegendPanel(root, new WorldStore(), world);
    const panel = root.querySelector<HTMLElement>('[data-testid="legend-panel"]')!;
    const toggle = root.querySelector<HTMLButtonElement>('[data-testid="legend-toggle"]')!;
    expect(panel.dataset.collapsed).toBe('true');
    toggle.click();
    expect(panel.dataset.collapsed).toBe('false');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    expect(panel.dataset.collapsed).toBe('true');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(world.highlighted.at(-1)).toBeNull();
  });

  it('re-reads the counts on a tick while open', () => {
    vi.useFakeTimers();
    const root = document.createElement('div');
    const world = fakeWorld();
    const panel = mountLegendPanel(root, new WorldStore(), world);
    const count = (): string | null | undefined =>
      root.querySelector('[data-testid="legend-count-car"]')?.textContent;
    world.legendInput = () => ({ ...fakeWorld().legendInput(), visits: [] });
    vi.advanceTimersByTime(1000);
    expect(count()).toBe('2');
    root.querySelector<HTMLButtonElement>('[data-testid="legend-toggle"]')!.click();
    expect(count()).toBe('0');
    world.legendInput = () => ({ ...fakeWorld().legendInput(), visits: [{ kind: 'chief' }] });
    vi.advanceTimersByTime(1000);
    expect(count()).toBe('1');
    panel.destroy();
    vi.useRealTimers();
  });
});
