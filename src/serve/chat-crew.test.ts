import { describe, expect, it } from 'vitest';
import type { StaffMember, StaffView } from '../staff/index.js';
import { crewLines } from './server.js';

const member = (over: Partial<StaffMember>): StaffMember => ({
  id: 's-1',
  role: 'worker',
  model: 'sonnet',
  issue: 1,
  title: 'T',
  round: 1,
  status: 'working',
  startedAt: 0,
  endedAt: null,
  lastActivityAt: 0,
  turns: 0,
  tokens: { input: 0, output: 0 },
  lastLine: null,
  outcome: null,
  ...over,
});

describe('crewLines (the CEO chat sees every agent at work)', () => {
  it('lists each working agent and says they run in parallel', () => {
    const staff: StaffView = {
      working: [
        member({ id: 's-1', issue: 276 }),
        member({ id: 's-2', issue: 206 }),
        member({ id: 's-3', issue: 294, role: 'plan_reviewer', model: 'opus' }),
        member({ id: 's-4', issue: 247, round: 2 }),
      ],
      recent: [],
    };
    const lines = crewLines(staff, 10, (n) => `#${n}`);
    expect(lines[0]).toContain('4 on 4 tickets, all in parallel (up to 10 tickets at once)');
    expect(lines).toContain('- plan reviewer (opus) on #294, since ' + lines.find((l) => l.includes('#294'))!.split('since ')[1]);
    expect(lines.some((l) => l.startsWith('- worker (sonnet) on #247, round 2'))).toBe(true);
    expect(lines).toHaveLength(5);
  });

  it('says none when nobody works', () => {
    expect(crewLines({ working: [], recent: [] }, 10, (n) => `#${n}`)).toEqual(['Agents at work right now: none.']);
  });
});
