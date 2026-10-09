import { describe, expect, it } from 'vitest';
import { LineAssigner } from './lines.js';
import { buildSnapshot, type SnapshotDeps } from './snapshot.js';
import { buildTownLayout, townReachability, workerSlotIds } from './town-layout.js';
import { footprintsOverlap } from './town.js';
import type { FactoryStoreState } from '../factory/types.js';
import type { UsageLimitsState } from '../usage/limits.js';

const F = 'owner/repo';
const running = (...issues: number[]) => issues.map((issue) => ({ factory: F, issue }));

describe('LineAssigner', () => {
  it('keeps a ticket on its line while others start and end, and reuses freed lines', () => {
    const lines = new LineAssigner();
    lines.assign(running(10, 11, 12), 6);
    expect([10, 11, 12].map((i) => lines.lineOf(F, i))).toEqual([0, 1, 2]);

    lines.assign(running(10, 12, 13), 6);
    expect(lines.lineOf(F, 10)).toBe(0);
    expect(lines.lineOf(F, 12)).toBe(2);
    expect(lines.lineOf(F, 13)).toBe(1);
    expect(lines.lineOf(F, 11)).toBeUndefined();
  });

  it('gives no line to a ticket beyond the line count', () => {
    const lines = new LineAssigner();
    lines.assign(running(1, 2, 3), 2);
    expect(lines.lineOf(F, 3)).toBeUndefined();
  });

  it('keeps each factory on its own row of lines', () => {
    const lines = new LineAssigner();
    lines.assign([{ factory: 'a', issue: 1 }, { factory: 'b', issue: 2 }], 3);
    expect(lines.lineOf('a', 1)).toBe(0);
    expect(lines.lineOf('b', 2)).toBe(0);
  });
});

function deps(over: Partial<SnapshotDeps>): SnapshotDeps {
  return {
    raiseOptions: [],
    factoryStore: { factories: { [F]: { id: F, isOpen: true } } } as unknown as FactoryStoreState,
    usageLimits: {
      weeklyLimit: 0.5,
      weeklyAlertsSentThisWeek: [],
      pendingAlertBeforeRaisedLimit: false,
      factoryOpen: true,
      closedReason: null,
      lastWeeklyResetsAtMs: 0,
    } as UsageLimitsState,
    escalation: [],
    queuedIssues: [],
    activeIssues: [],
    eventLog: [],
    factoryTiers: {},
    headroomTokensSavedToday: 0,
    proxyHealthy: true,
    nowMs: 0,
    ...over,
  };
}

const workers = (snapshot: ReturnType<typeof buildSnapshot>) =>
  snapshot.factories[0]!.zones[0]!.agents.filter((a) => a.role === 'worker');

describe('snapshot lines', () => {
  it('shows one line per ticket slot: busy ones with their ticket, the rest idle', () => {
    const snapshot = buildSnapshot(deps({ lineCount: 6, activeIssues: running(7, 8, 9, 10) }));
    const lines = workers(snapshot);
    expect(lines.map((a) => a.name)).toEqual(['Line 1', 'Line 2', 'Line 3', 'Line 4', 'Line 5', 'Line 6']);
    expect(lines.map((a) => a.currentIssue)).toEqual([7, 8, 9, 10, null, null]);
    expect(lines.map((a) => a.activity)).toEqual(['working', 'working', 'working', 'working', 'idle', 'idle']);
  });

  it('has a single line by default', () => {
    expect(workers(buildSnapshot(deps({ activeIssues: running(7, 8) })))).toHaveLength(1);
  });

  it('keeps a ticket on its agent across snapshots, including through review', () => {
    const assigner = new LineAssigner();
    const build = (active: SnapshotDeps['activeIssues']) =>
      workers(buildSnapshot(deps({ lineCount: 3, lines: assigner, activeIssues: active })));
    const lineOf = (agents: ReturnType<typeof workers>, issue: number) =>
      agents.find((a) => a.currentIssue === issue)?.id;

    const first = build(running(1, 2, 3));
    const id2 = lineOf(first, 2);
    const id3 = lineOf(first, 3);

    const second = build([{ factory: F, issue: 2, stage: 'review' }, ...running(3, 4)]);
    expect(lineOf(second, 3)).toBe(id3);
    expect(second.find((a) => a.id === id2)?.currentIssue).toBeNull();
    // The freed line of ticket 1 goes to ticket 4; ticket 2 in review keeps its line.
    expect(lineOf(second, 4)).toBe(first[0]!.id);

    const third = build(running(2, 3, 4));
    expect(lineOf(third, 2)).toBe(id2);
  });

  it('lays out six lines as six factories, no overlaps, all reachable by road', () => {
    const snapshot = buildSnapshot(deps({ lineCount: 6 }));
    const slots = workerSlotIds(snapshot.factories);
    expect(slots).toHaveLength(6);
    const layout = buildTownLayout(slots);
    const factories = layout.buildings.filter((b) => b.type === 'factory');
    expect(factories).toHaveLength(6);
    const fp = layout.buildings.map((b) => ({
      centre: b.position,
      halfWidth: b.size.width / 2,
      halfDepth: b.size.depth / 2,
      yaw: b.yaw,
    }));
    for (let i = 0; i < fp.length; i++) {
      for (let j = i + 1; j < fp.length; j++) expect(footprintsOverlap(fp[i]!, fp[j]!)).toBe(false);
    }
    expect([...townReachability(layout)].sort()).toEqual(layout.buildings.map((b) => b.id).sort());
  });
});
