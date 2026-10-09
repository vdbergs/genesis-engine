import { describe, it, expect } from 'vitest';
import { AUDITOR_OFFICE_NODE, AuditRound, REVIEW_OFFICE_NODE } from './audit-round';
import { HQ_NODE, roadGraph } from './commuters';
import { placeFactories } from './layout';
import { planTown } from './town';

const FACTORIES = ['o/f0', 'o/f1', 'o/f2'];
const graph = roadGraph(planTown(placeFactories(FACTORIES)));

function round(): AuditRound {
  const r = new AuditRound();
  r.graph = graph;
  return r;
}

/** Step in 100 ms frames until `done`, at most 5 minutes. */
function run(r: AuditRound, done: () => boolean): void {
  for (let i = 0; i < 3000 && !done(); i++) r.step(100);
}

describe('AuditRound', () => {
  it('goes lines -> auditor office -> review office -> HQ, busy lines only', () => {
    const r = round();
    r.apply({ phase: 'started', timestamp: 1 }, ['o/f0', 'o/f2']);
    expect(r.view().auditorOfficeBusy).toBe(true);
    run(r, () => r.view().stops.includes(AUDITOR_OFFICE_NODE));
    r.apply({ phase: 'report_written', timestamp: 2 }, []);
    expect(r.view().auditorOfficeBusy).toBe(false);
    expect(r.view().reviewOfficeBusy).toBe(true);
    run(r, () => r.view().stops.includes(REVIEW_OFFICE_NODE));
    r.apply({ phase: 'handed_to_ceo', timestamp: 3 }, []);
    expect(r.view().reviewOfficeBusy).toBe(false);
    run(r, () => r.view().stops.includes(HQ_NODE));
    expect(r.view().stops).toEqual(['yard:o/f0', 'yard:o/f2', AUDITOR_OFFICE_NODE, REVIEW_OFFICE_NODE, HQ_NODE]);
    expect(r.view().car).toBeNull();
    expect(r.view().reviewer).toBeNull();
  });

  it('goes straight to the auditor office when no line is busy', () => {
    const r = round();
    r.apply({ phase: 'started', timestamp: 1 }, []);
    expect(r.view().stops).toEqual([AUDITOR_OFFICE_NODE]);
  });

  it('holds the auditor until the car has reached the office', () => {
    const r = round();
    r.apply({ phase: 'started', timestamp: 1 }, ['o/f0', 'o/f1']);
    r.apply({ phase: 'report_written', timestamp: 2 }, []);
    r.apply({ phase: 'handed_to_ceo', timestamp: 3 }, []);
    expect(r.view().auditor).toBeNull();
    run(r, () => r.view().stops.includes(HQ_NODE));
    expect(r.view().stops).toEqual(['yard:o/f0', 'yard:o/f1', AUDITOR_OFFICE_NODE, REVIEW_OFFICE_NODE, HQ_NODE]);
  });

  it('ignores a repeated event and does not animate history', () => {
    const r = round();
    r.apply({ phase: 'started', timestamp: 1 }, ['o/f0'], false);
    expect(r.view().car).toBeNull();
    expect(r.view().stops).toEqual([]);
    r.apply({ phase: 'started', timestamp: 2 }, ['o/f0']);
    const before = r.view();
    r.apply({ phase: 'started', timestamp: 2 }, ['o/f1']);
    expect(r.view()).toEqual(before);
  });

  it('skips a line the roads do not reach', () => {
    const r = round();
    r.apply({ phase: 'started', timestamp: 1 }, ['o/f0', 'nowhere']);
    run(r, () => r.view().stops.includes(AUDITOR_OFFICE_NODE));
    expect(r.view().stops).toEqual(['yard:o/f0', AUDITOR_OFFICE_NODE]);
  });
});
