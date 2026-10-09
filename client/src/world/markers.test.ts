import { describe, it, expect } from 'vitest';
import type { Agent, Factory, Usage, WorldEvent } from '@world/types';
import type { BoardData, BoardColumnId } from '../data/board-api';
import { applyEvent, initialState } from '../data/store';
import { activeMarkers, NEEDS_YOU_REASONS, type MarkerInput } from './markers';

const A = 'o/a';
const B = 'o/b';

function factory(id: string, agents: Agent[] = [], needsYou?: number[]): Factory {
  return {
    id,
    name: id,
    repo: id,
    tier: 'bronze',
    isOpen: true,
    nameplate: 'normal',
    zones: [{ id: 'main', agents }],
    dockQueue: [],
    ...(needsYou ? { needsYou } : {}),
  };
}

function agent(role: Agent['role'], currentIssue: number | null): Agent {
  return { id: `${role}-1`, role, model: 'm', activity: 'working', currentIssue, contextFill: 0 };
}

function board(counts: Partial<Record<BoardColumnId, number>>): BoardData {
  return {
    columns: Object.entries(counts).map(([id, n]) => ({
      id: id as BoardColumnId,
      title: id,
      items: Array.from({ length: n }, (_, i) => ({
        number: i + 1,
        title: 't',
        labels: [],
        column: id as BoardColumnId,
        updatedAt: 0,
        source: 'owner',
      })),
    })),
    warehouse: 0,
    nextDeparture: null,
    flightMinutes: null,
    flights: [],
  };
}

const usage = (awaitingCEO: boolean): Usage => ({ awaitingCEO }) as Usage;

const input = (over: Partial<MarkerInput> = {}): MarkerInput => ({
  events: [],
  factories: [factory(A), factory(B)],
  board: null,
  usage: null,
  ...over,
});

const ev = {
  escalation: { kind: 'escalation', factory: A, issue: 1, rung: 2, reason: 'r', timestamp: 1 },
  finished: { kind: 'issue_finished', factory: A, issue: 1, timestamp: 2 },
  compact: { kind: 'compact', factory: A, issue: 1, reason: 'r', timestamp: 1 },
  clear: { kind: 'clear', factory: A, issue: 1, timestamp: 2 },
  limit: { kind: 'limit_reached', factory: A, timestamp: 1 },
  opened: { kind: 'factory_opened', factory: A, timestamp: 2 },
} satisfies Record<string, WorldEvent>;

describe('activeMarkers', () => {
  it('shows a reviewer figure at HQ while a reviewer works', () => {
    const factories = [factory(A, [agent('reviewer', 1)])];
    expect(activeMarkers(input({ factories }))).toEqual([{ kind: 'review', anchor: 'hq' }]);
  });

  it('clears review when no reviewer is left', () => {
    expect(activeMarkers(input({ factories: [factory(A, [agent('worker', 1)])] }))).toEqual([]);
  });

  it('clears review on a verdict even while the press agent is still reported', () => {
    const factories = [factory(A, [agent('reviewer', 1)])];
    const verdict = { kind: 'verdict', factory: A, issue: 1, timestamp: 2 } as WorldEvent;
    expect(activeMarkers(input({ factories, events: [verdict] }))).toEqual([]);
  });

  it('shows a tow truck at the factory of an escalation, until the issue finishes', () => {
    expect(activeMarkers(input({ events: [ev.escalation] }))).toEqual([{ kind: 'rescue', anchor: A }]);
    expect(activeMarkers(input({ events: [ev.escalation, ev.finished] }))).toEqual([]);
  });

  it('clears a rescue when the ticket goes to the owner', () => {
    const needsYou: WorldEvent = { kind: 'needs_you', factory: A, issue: 1, timestamp: 2 };
    expect(activeMarkers(input({ events: [ev.escalation, needsYou] }))).toEqual([]);
  });

  it('shows a sweeper at the factory from compact until clear', () => {
    expect(activeMarkers(input({ events: [ev.compact] }))).toEqual([{ kind: 'cleaning', anchor: A }]);
    expect(activeMarkers(input({ events: [ev.compact, ev.clear] }))).toEqual([]);
  });

  describe('needs-you reason', () => {
    const ny = (reason?: string, issue = 1, timestamp = 2): WorldEvent => ({
      kind: 'needs_you',
      factory: A,
      issue,
      timestamp,
      ...(reason === undefined ? {} : { reason }),
    });
    const needsYouMarker = (events: WorldEvent[]) =>
      activeMarkers(input({ events, board: board({ 'needs-you': 1 }) })).find((m) => m.kind === 'needs-you');

    it('carries the code of the needs-you event', () => {
      expect(needsYouMarker([ny('drift')])?.reason).toBe('drift');
    });

    it('reads unknown without a reason or with an undefined code, and does not throw', () => {
      expect(needsYouMarker([ny()])?.reason).toBe('unknown');
      expect(needsYouMarker([ny('no-such-code')])?.reason).toBe('unknown');
      expect(needsYouMarker([])?.reason).toBe('unknown');
    });

    it('takes the latest reason, and forgets a ticket that finished', () => {
      expect(needsYouMarker([ny('drift', 1, 1), ny('approval', 2, 2)])?.reason).toBe('approval');
      const done = [ny('drift', 1, 1), ny('approval', 2, 2), { ...ev.finished, issue: 2 } as WorldEvent];
      expect(needsYouMarker(done)?.reason).toBe('drift');
    });

    it('takes the newest event even when it repeats an older ticket', () => {
      expect(needsYouMarker([ny('drift', 1, 1), ny('approval', 2, 2), ny('conflict', 1, 3)])?.reason).toBe('conflict');
    });

    it('gives the same reason replaying the recorded events as applying them live', () => {
      const recorded = [ny('conflict', 1, 1), ny('approval', 2, 2)];
      let state = initialState();
      for (const e of recorded) state = applyEvent(state, e);
      const live = needsYouMarker([...state.events].reverse());
      expect(live?.reason).toBe('approval');
      expect(live).toEqual(needsYouMarker(recorded));
    });

    it('defines distinct codes that include unknown', () => {
      expect(new Set(NEEDS_YOU_REASONS).size).toBe(NEEDS_YOU_REASONS.length);
      expect(NEEDS_YOU_REASONS).toContain('unknown');
    });
  });

  it('shows a barrier on the limited factory only, until the limit lifts', () => {
    const limited = activeMarkers(input({ events: [ev.limit], usage: usage(true) }));
    expect(limited).toEqual([{ kind: 'limit', anchor: A }]);
    expect(limited.some((m) => m.anchor === B || m.anchor === 'hq')).toBe(false);
    expect(activeMarkers(input({ events: [ev.limit, ev.opened], usage: usage(true) }))).toEqual([]);
    expect(activeMarkers(input({ events: [ev.limit], usage: usage(false) }))).toEqual([]);
  });

  it('puts barriers only on limited known factories', () => {
    const other: WorldEvent = { kind: 'limit_reached', factory: 'o/unknown', timestamp: 1 };
    expect(activeMarkers(input({ events: [ev.limit, other], usage: usage(true) }))).toEqual([
      { kind: 'limit', anchor: A },
    ]);
  });

  it('flags HQ with the number of tickets in the needs-you column', () => {
    const b = board({ 'needs-you': 3, backlog: 5, parked: 2 });
    expect(activeMarkers(input({ board: b }))).toEqual([{ kind: 'needs-you', anchor: 'hq', count: 3, reason: 'unknown' }]);
  });

  it('prefers the board column over the factory lists when they disagree', () => {
    const factories = [factory(A, [], [1, 2, 3])];
    expect(activeMarkers(input({ factories, board: board({ 'needs-you': 1 }) }))).toEqual([
      { kind: 'needs-you', anchor: 'hq', count: 1, reason: 'unknown' },
    ]);
  });

  it('has no flag when nothing waits on the owner', () => {
    expect(activeMarkers(input({ board: board({ 'needs-you': 0, backlog: 4 }) }))).toEqual([]);
  });

  it('falls back to the factories needs-you lists without a board', () => {
    const factories = [factory(A, [], [1, 2]), factory(B, [], [3])];
    expect(activeMarkers(input({ factories }))).toEqual([{ kind: 'needs-you', anchor: 'hq', count: 3, reason: 'unknown' }]);
  });

  it('keeps one marker per kind and factory however many tickets are in play', () => {
    const more: WorldEvent = { ...ev.escalation, issue: 2 };
    expect(activeMarkers(input({ events: [ev.escalation, more] }))).toHaveLength(1);
  });
});
