import { describe, it, expect } from 'vitest';
import { AgentFigure } from './figures';

describe('AgentFigure activity animation', () => {
  const arms = (f: AgentFigure) => (f as unknown as { leftArm: { rotation: { z: number } } }).leftArm.rotation.z;

  it('idle and reviewing hold still arms regardless of time', () => {
    const f = new AgentFigure('worker', 0xffffff);
    f.update(100, 'idle');
    const a = arms(f);
    f.update(700, 'idle');
    expect(arms(f)).toBe(a);
    f.update(300, 'reviewing');
    expect(arms(f)).toBe(0);
  });

  it('working and walking animate over time, deterministically', () => {
    for (const activity of ['working', 'walking'] as const) {
      const f = new AgentFigure('worker', 0xffffff);
      f.update(100, activity);
      const a = arms(f);
      f.update(350, activity);
      expect(arms(f)).not.toBe(a);
      f.update(100, activity);
      expect(arms(f)).toBe(a);
    }
  });
});
