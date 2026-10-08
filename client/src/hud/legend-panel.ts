import type { WorldStore } from '../data';
import { ENTITY_REGISTRY, ENTITY_TYPES, type EntityType } from '../world/entities';
import { legendCounts, type LegendInput } from '../world/legend-counts';
import { el } from './dom';

/** The part of the world the legend reads and highlights. */
export interface LegendWorld {
  legendInput(): LegendInput;
  highlight(type: EntityType | null): void;
}

export interface LegendPanel {
  refresh(): void;
  destroy(): void;
}

/** Workers and cars move without store events, so the counts are also re-read on this tick while open. */
const REFRESH_MS = 1000;

/** A collapsible legend of every greybox entity type, with a live count; hovering a row highlights it in the town. */
export function mountLegendPanel(root: HTMLElement, store: WorldStore, world: LegendWorld): LegendPanel {
  const panel = el('section', { cls: 'ge-panel ge-legend-panel', testid: 'legend-panel' });
  panel.setAttribute('aria-label', 'Legend');
  const toggle = el('button', { cls: 'ge-legend-toggle', testid: 'legend-toggle', text: 'Legend' });
  const list = el('ul', { cls: 'ge-legend-list', testid: 'legend-list' });
  const counts = new Map<EntityType, HTMLElement>();
  const rows: HTMLElement[] = [];

  for (const type of ENTITY_TYPES) {
    const { name, meaning } = ENTITY_REGISTRY[type];
    const row = el('button', { cls: 'ge-legend-row', testid: `legend-${type}` });
    row.title = meaning;
    const count = el('span', { cls: 'ge-legend-count', testid: `legend-count-${type}` });
    const text = el('span', { cls: 'ge-legend-text' });
    text.append(el('strong', { text: name }), el('span', { cls: 'ge-legend-meaning', text: meaning }));
    row.append(text, count);
    const on = (): void => world.highlight(type);
    const off = (): void => world.highlight(null);
    row.addEventListener('pointerenter', on);
    row.addEventListener('pointerleave', off);
    row.addEventListener('focus', on);
    row.addEventListener('blur', off);
    counts.set(type, count);
    // The list is one tab stop; arrow keys move between rows.
    row.tabIndex = rows.length === 0 ? 0 : -1;
    row.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (step === 0) return;
      event.preventDefault();
      const next = rows[rows.indexOf(row) + step];
      if (!next) return;
      for (const r of rows) r.tabIndex = r === next ? 0 : -1;
      next.focus();
    });
    rows.push(row);
    const li = el('li');
    li.append(row);
    list.append(li);
  }

  const refresh = (): void => {
    const values = legendCounts(world.legendInput());
    for (const [type, node] of counts) node.textContent = String(values[type]);
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const setCollapsed = (collapsed: boolean): void => {
    panel.dataset.collapsed = String(collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    clearInterval(timer);
    timer = undefined;
    if (collapsed) {
      world.highlight(null);
    } else {
      refresh();
      timer = setInterval(refresh, REFRESH_MS);
    }
  };
  // Starts as a single button, so it covers neither the town nor other panels until asked for.
  setCollapsed(true);
  toggle.addEventListener('click', () => setCollapsed(panel.dataset.collapsed !== 'true'));
  panel.append(toggle, list);
  root.append(panel);

  refresh();
  const unsubscribes = [store.subscribe('factories', refresh), store.subscribe('usage', refresh)];

  return {
    refresh,
    destroy() {
      clearInterval(timer);
      for (const unsubscribe of unsubscribes) unsubscribe();
      world.highlight(null);
      panel.remove();
    },
  };
}
