import { describe, it, expect } from 'vitest';
import type { BoardData, BoardColumnId, StaffMember } from '../data';
import type { Factory } from '@world/types';
import { IDLE_LINE, lineStage, lineStates, stageForColumn } from './line-stage';
import { lineSignState } from './sign-state';
import { GE } from './palette';

const board = (column: BoardColumnId, number = 248): BoardData => ({
  columns: [{ id: column, title: column, items: [{ number, title: 't', labels: [], column, updatedAt: 0, source: 'owner' }] }],
  warehouse: 0,
  nextDeparture: null,
  flightMinutes: null,
  flights: [],
});

const session = (role: StaffMember['role'], lastLine: string | null = null, issue = 248): StaffMember => ({
  id: 's-1', role, model: 'sonnet', issue, title: 't', round: 1, status: 'working', startedAt: 0, endedAt: null,
  lastActivityAt: 0, turns: 0, tokens: { input: 0, output: 0 }, lastLine, outcome: null,
});

describe('stage words', () => {
  const table: [BoardColumnId, string | null][] = [
    ['planning', 'Planning'],
    ['plan-review', 'Plan review'],
    ['in-progress', 'Building'],
    ['review', 'Review'],
    ['critic-review', 'Critic review'],
    ['backlog', null],
    ['ideas', null],
    ['needs-you', null],
    ['parked', null],
    ['shipped', null],
    ['warehouse', null],
    ['github-sync', null],
  ];
  it.each(table)('a ticket in %s reads %s', (column, stage) => {
    expect(stageForColumn(column)).toBe(stage);
    expect(lineStage(248, board(column), [])).toBe(stage);
  });

  it('an idle line reads Idle, dimmed', () => {
    for (const line of [null, IDLE_LINE]) {
      expect(lineSignState(line)).toEqual({ kind: 'idle', text: 'Idle', stateColor: GE.dim });
    }
  });

  it('a busy line reads "#248 Building"', () => {
    expect(lineSignState({ issue: 248, stage: 'Building' })).toMatchObject({ kind: 'working', text: '#248 Building' });
  });
});

describe('Tests and Merging', () => {
  it('a checks session is Tests', () => {
    expect(lineStage(248, board('in-progress'), [session('checks')])).toBe('Tests');
  });
  it('the worker running the full tests is Tests', () => {
    expect(lineStage(248, board('in-progress'), [session('worker', 'Running the full tests (npm run verify)')])).toBe('Tests');
  });
  it("another ticket's session does not count", () => {
    expect(lineStage(248, board('in-progress'), [session('checks', null, 249)])).toBe('Building');
  });
  it('a merge status line is Merging', () => {
    expect(lineStage(248, board('review'), [session('worker', 'Merging into main')])).toBe('Merging');
  });
});

describe('a line follows its ticket', () => {
  const factory = (issue: number | null): Factory =>
    ({
      id: 'acme/app',
      zones: [{ id: 'main', agents: [{ id: 'worker-1', role: 'worker', currentIssue: issue }, { id: 'worker-2', role: 'worker', currentIssue: null }] }],
    }) as unknown as Factory;

  it('Planning, Building, Tests, Review as the board moves it', () => {
    const steps: [BoardData, StaffMember[], string][] = [
      [board('planning'), [], '#248 Planning'],
      [board('in-progress'), [], '#248 Building'],
      [board('in-progress'), [session('checks')], '#248 Tests'],
      [board('review'), [], '#248 Review'],
    ];
    for (const [b, staff, text] of steps) {
      const line = lineStates([factory(248)], b, staff).get('acme/app');
      expect(lineSignState(line ?? null).text).toBe(text);
    }
  });

  it('keys the first worker by the factory and further ones by slot, idle when empty', () => {
    const states = lineStates([factory(248)], board('planning'), []);
    expect([...states.keys()]).toEqual(['acme/app', 'acme/app#worker-2']);
    expect(states.get('acme/app#worker-2')).toBe(IDLE_LINE);
  });
});
