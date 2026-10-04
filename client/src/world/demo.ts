import type { Factory } from '@world/types';

const DEMO_TIERS = ['bronze', 'silver', 'gold'] as const;
const MAX_DEMO = 20;

/**
 * Parse `?factories=N` (1-20). The fixtures hold one factory each, so this lets
 * QA and the perf check view a full town; it pads the real list, never replaces it.
 */
export function demoFactoryCount(search: string): number {
  const n = Number.parseInt(new URLSearchParams(search).get('factories') ?? '', 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), MAX_DEMO) : 0;
}

/**
 * Pad `factories` up to `total` with copies of the first factory under demo ids,
 * cycling through tiers and states so every look is on screen at once.
 */
export function withDemoFactories(factories: readonly Factory[], total: number): Factory[] {
  const template = factories[0];
  if (!template || factories.length >= total) return [...factories];
  const padded = [...factories];
  for (let i = 0; padded.length < total; i++) {
    const looks: Pick<Factory, 'isOpen' | 'nameplate'>[] = [
      { isOpen: true, nameplate: 'normal' },
      { isOpen: true, nameplate: 'normal' },
      { isOpen: false, nameplate: 'normal' },
      { isOpen: true, nameplate: 'needs-you' },
      { isOpen: false, nameplate: 'paused-awaiting-CEO' },
    ];
    padded.push({
      ...template,
      ...looks[i % looks.length],
      id: `demo/factory-${i + 1}`,
      name: `demo-${i + 1}`,
      tier: DEMO_TIERS[i % DEMO_TIERS.length],
    });
  }
  return padded;
}
