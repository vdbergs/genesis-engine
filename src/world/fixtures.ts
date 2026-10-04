/**
 * World snapshot fixtures: realistic example states for testing and client use.
 *
 * Three scenarios: quiet factory, busy factory with escalation and compaction,
 * limit reached and awaiting CEO.
 */

import type { WorldSnapshot } from './types.js';

/** Quiet factory: one idle agent, no activity. */
export const quietSnapshot: WorldSnapshot = {
  schemaVersion: '1.0',
  generatedAt: Date.now(),
  hq: {
    usage: {
      weeklyFraction: 0.25,
      weeklyResetsAtMs: Date.now() + 3 * 24 * 60 * 60 * 1000,
      fiveHourFraction: 0.15,
      fiveHourResetsAtMs: Date.now() + 2 * 60 * 60 * 1000,
      currentLimit: 0.5,
      alertLevel: 'green',
      awaitingCEO: false,
      headroomTokensSavedToday: 15000,
    },
    proxyHealthy: true,
  },
  factories: [
    {
      id: 'owner/quiet-repo',
      name: 'quiet-repo',
      repo: 'https://github.com/owner/quiet-repo',
      tier: 'silver',
      isOpen: true,
      nameplate: 'normal',
      zones: [
        {
          id: 'main',
          agents: [
            {
              id: 'worker-1',
              role: 'worker',
              model: 'muse',
              activity: 'idle',
              currentIssue: null,
              contextFill: 0,
            },
            {
              id: 'reviewer-1',
              role: 'reviewer',
              model: 'sonnet',
              activity: 'idle',
              currentIssue: null,
              contextFill: 0,
            },
            {
              id: 'critic-1',
              role: 'critic',
              model: 'sonnet',
              activity: 'idle',
              currentIssue: null,
              contextFill: 0,
            },
          ],
        },
      ],
      dockQueue: [],
    },
  ],
  events: [],
};

/** Busy factory: worker on issue #42, escalation in progress, compaction happened. */
export const busySnapshot: WorldSnapshot = {
  schemaVersion: '1.0',
  generatedAt: Date.now(),
  hq: {
    usage: {
      weeklyFraction: 0.38,
      weeklyResetsAtMs: Date.now() + 2 * 24 * 60 * 60 * 1000,
      fiveHourFraction: 0.35,
      fiveHourResetsAtMs: Date.now() + 1.5 * 60 * 60 * 1000,
      currentLimit: 0.5,
      alertLevel: 'amber',
      awaitingCEO: false,
      headroomTokensSavedToday: 42000,
    },
    proxyHealthy: true,
  },
  factories: [
    {
      id: 'owner/busy-repo',
      name: 'busy-repo',
      repo: 'https://github.com/owner/busy-repo',
      tier: 'silver',
      isOpen: true,
      nameplate: 'normal',
      zones: [
        {
          id: 'main',
          agents: [
            {
              id: 'worker-1',
              role: 'worker',
              model: 'muse',
              activity: 'working',
              currentIssue: 42,
              contextFill: 0.62,
            },
            {
              id: 'reviewer-1',
              role: 'reviewer',
              model: 'sonnet',
              activity: 'reviewing',
              currentIssue: 41,
              contextFill: 0.45,
            },
            {
              id: 'critic-1',
              role: 'critic',
              model: 'sonnet',
              activity: 'idle',
              currentIssue: null,
              contextFill: 0,
            },
            {
              id: 'rescue-senior-1',
              role: 'rescue-senior',
              model: 'sonnet',
              activity: 'working',
              currentIssue: 39,
              contextFill: 0.35,
            },
          ],
        },
      ],
      dockQueue: [
        {
          number: 43,
          title: 'Add world state types',
          waitingMs: 5 * 60 * 1000,
        },
      ],
    },
  ],
  events: [
    {
      kind: 'issue_started',
      factory: 'owner/busy-repo',
      issue: 42,
      timestamp: Date.now() - 10 * 60 * 1000,
    },
    {
      kind: 'escalation',
      factory: 'owner/busy-repo',
      issue: 39,
      rung: 2,
      reason: 'max_rounds_exceeded',
      timestamp: Date.now() - 8 * 60 * 1000,
    },
    {
      kind: 'compact',
      factory: 'owner/busy-repo',
      issue: 42,
      reason: 'context_70_percent',
      timestamp: Date.now() - 5 * 60 * 1000,
    },
    {
      kind: 'verdict',
      factory: 'owner/busy-repo',
      issue: 41,
      role: 'reviewer',
      pass: false,
      timestamp: Date.now() - 3 * 60 * 1000,
    },
    {
      kind: 'usage_alert',
      level: 'amber',
      message: 'Weekly Claude usage at 30%',
      timestamp: Date.now() - 1 * 60 * 1000,
    },
  ],
};

/** Limit reached: factory paused, awaiting CEO decision. */
export const limitReachedSnapshot: WorldSnapshot = {
  schemaVersion: '1.0',
  generatedAt: Date.now(),
  hq: {
    usage: {
      weeklyFraction: 0.5,
      weeklyResetsAtMs: Date.now() + 1 * 24 * 60 * 60 * 1000,
      fiveHourFraction: 0.62,
      fiveHourResetsAtMs: Date.now() + 45 * 60 * 1000,
      currentLimit: 0.5,
      alertLevel: 'red',
      awaitingCEO: true,
      headroomTokensSavedToday: 68000,
    },
    proxyHealthy: true,
  },
  factories: [
    {
      id: 'owner/critical-repo',
      name: 'critical-repo',
      repo: 'https://github.com/owner/critical-repo',
      tier: 'gold',
      isOpen: false,
      nameplate: 'paused-awaiting-CEO',
      zones: [
        {
          id: 'main',
          agents: [
            {
              id: 'worker-1',
              role: 'worker',
              model: 'sonnet',
              activity: 'walking',
              currentIssue: null,
              contextFill: 0.3,
            },
            {
              id: 'reviewer-1',
              role: 'reviewer',
              model: 'opus',
              activity: 'idle',
              currentIssue: null,
              contextFill: 0,
            },
          ],
        },
      ],
      dockQueue: [
        {
          number: 150,
          title: 'Improve parsing performance',
          waitingMs: 15 * 60 * 1000,
        },
        {
          number: 148,
          title: 'Fix edge case in tokenizer',
          waitingMs: 12 * 60 * 1000,
        },
      ],
    },
  ],
  events: [
    {
      kind: 'limit_reached',
      factory: 'owner/critical-repo',
      timestamp: Date.now() - 2 * 60 * 1000,
    },
    {
      kind: 'factory_closed',
      factory: 'owner/critical-repo',
      reason: 'weekly-limit',
      timestamp: Date.now() - 2 * 60 * 1000,
    },
    {
      kind: 'usage_alert',
      level: 'red',
      message: 'Weekly Claude usage at 50%; factory paused. Awaiting CEO to raise limit.',
      timestamp: Date.now() - 2 * 60 * 1000,
    },
  ],
};
