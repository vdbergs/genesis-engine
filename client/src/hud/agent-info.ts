import { issueRef } from './format';
import type { Agent, AgentActivity, Factory, VisibleRole } from '@world/types';

export const NO_SUMMARY = 'No summary available';

const ROLE_LABEL: Record<VisibleRole, string> = {
  worker: 'Worker',
  reviewer: 'Reviewer',
  critic: 'Critic',
  'rescue-senior': 'Senior rescuer',
  'rescue-chief': 'Chief rescuer',
  'cleaning-crew': 'Cleaning crew',
};

const ACTIVITY_LABEL: Record<AgentActivity, string> = {
  idle: 'Idle',
  working: 'Working',
  reviewing: 'Reviewing',
  walking: 'Walking',
  compacting: 'Compacting context',
};

export function roleLabel(role: VisibleRole): string {
  return ROLE_LABEL[role];
}

export function activityLabel(activity: AgentActivity): string {
  return ACTIVITY_LABEL[activity];
}

/** Every agent in a factory, across zones, in display order. */
export function factoryAgents(factory: Factory): Agent[] {
  return factory.zones.flatMap((z) => z.agents);
}

/** The agent the panel opens on: the first one that is not idle, else the first. */
export function defaultAgent(agents: readonly Agent[]): Agent | undefined {
  return agents.find((a) => a.activity !== 'idle') ?? agents[0];
}

export function summaryText(agent: Agent): string {
  return agent.summary?.text.trim() || NO_SUMMARY;
}

export function issueLabel(agent: Agent, titles?: Readonly<Record<string, string>>): string {
  return agent.currentIssue === null ? 'No issue' : `Issue ${issueRef(agent.currentIssue, titles)}`;
}
