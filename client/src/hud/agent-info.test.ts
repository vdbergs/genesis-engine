import { describe, expect, it } from 'vitest';
import { busySnapshot, quietSnapshot } from '@world/fixtures';
import type { Agent } from '@world/types';
import {
  NO_SUMMARY,
  activityLabel,
  defaultAgent,
  factoryAgents,
  issueLabel,
  roleLabel,
  summaryText,
} from './agent-info';

const busyAgents = factoryAgents(busySnapshot.factories[0]!);

describe('agent info', () => {
  it('lists agents across zones and defaults to the first busy one', () => {
    expect(busyAgents.map((a) => a.id)).toEqual([
      'worker-1',
      'reviewer-1',
      'critic-1',
      'rescue-senior-1',
    ]);
    expect(defaultAgent(busyAgents)?.id).toBe('worker-1');
    const idleFirst = [{ ...busyAgents[2]! }, busyAgents[1]!];
    expect(defaultAgent(idleFirst)?.id).toBe('reviewer-1');
    expect(defaultAgent(factoryAgents(quietSnapshot.factories[0]!))?.id).toBe('worker-1');
    expect(defaultAgent([])).toBeUndefined();
  });

  it('every fixture agent carries a realistic summary', () => {
    for (const snap of [busySnapshot, quietSnapshot]) {
      for (const agent of snap.factories.flatMap(factoryAgents)) {
        expect(agent.summary?.text.length).toBeGreaterThan(20);
      }
    }
  });

  it('falls back to a plain message when there is no summary', () => {
    const bare: Agent = { ...busyAgents[0]!, summary: undefined };
    expect(summaryText(bare)).toBe(NO_SUMMARY);
    expect(summaryText({ ...bare, summary: { text: '  ', updatedAt: 1 } })).toBe(NO_SUMMARY);
    expect(summaryText(busyAgents[0]!)).toContain('issue #42');
  });

  it('labels roles, activity and issues', () => {
    expect(roleLabel('rescue-senior')).toBe('Senior rescuer');
    expect(activityLabel('compacting')).toBe('Compacting context');
    expect(issueLabel(busyAgents[0]!)).toBe('Issue #42');
    expect(issueLabel(busyAgents[2]!)).toBe('No issue');
  });
});
