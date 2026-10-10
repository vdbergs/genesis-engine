/**
 * World snapshot tests: shape validation, event mapping, usage thresholds.
 */

import { describe, it, expect } from 'vitest';
import { buildSnapshot, mapEventToWorldEvent, mapUsageToAlertLevel } from './index.js';
import type {
  SnapshotDeps,
} from './snapshot.js';
import type {
  WorldSnapshot,
  Factory,
  Usage,
  WorldEvent,
} from './types.js';
import type { Event } from '../events/types.js';
import type { UsageLimitsState } from '../usage/limits.js';
import type { FactoryStoreState } from '../factory/types.js';

describe('World snapshot', () => {
  describe('buildSnapshot', () => {
    it('returns a snapshot with correct shape', () => {
      const deps: SnapshotDeps = {
        raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
        factoryStore: {
          factories: {
            'owner/test-repo': {
              id: 'owner/test-repo',
              isOpen: true,
            },
          },
        } as unknown as FactoryStoreState,
        usageLimits: {
          weeklyLimit: 0.5,
          weeklyAlertsSentThisWeek: [],
          pendingAlertBeforeRaisedLimit: false,
          factoryOpen: true,
          closedReason: null,
          lastWeeklyResetsAtMs: Date.now(),
        } as UsageLimitsState,
        escalation: [],
        queuedIssues: [],
        activeIssues: [],
        eventLog: [],
        factoryTiers: { 'owner/test-repo': 'silver' },
        headroomTokensSavedToday: 1000,
        proxyHealthy: true,
        nowMs: Date.now(),
      };

      const snapshot = buildSnapshot(deps);

      expect(snapshot.schemaVersion).toBe('1.0');
      expect(snapshot.generatedAt).toBe(deps.nowMs);
      expect(snapshot.hq).toBeDefined();
      expect(snapshot.hq.usage).toBeDefined();
      expect(snapshot.hq.proxyHealthy).toBe(true);
      expect(snapshot.factories).toBeInstanceOf(Array);
      expect(snapshot.events).toBeInstanceOf(Array);
      expect(snapshot.hq.recyclingBin).toBeUndefined();
    });

    it('sends how many rejected proposals sit in the recycling bin: the total modulo 5', () => {
      const base = { raiseOptions: [], factoryStore: { factories: {} } as unknown as FactoryStoreState, usageLimits: { weeklyLimit: 0.5, weeklyAlertsSentThisWeek: [], pendingAlertBeforeRaisedLimit: false, factoryOpen: true, closedReason: null, lastWeeklyResetsAtMs: 1 } as UsageLimitsState, escalation: [], queuedIssues: [], activeIssues: [], eventLog: [], factoryTiers: {}, headroomTokensSavedToday: 0, proxyHealthy: true, nowMs: 1 };
      expect(buildSnapshot({ ...base, rejectedProposals: 7 }).hq.recyclingBin).toBe(2);
      expect(buildSnapshot({ ...base, rejectedProposals: 5 }).hq.recyclingBin).toBe(0);
    });

    it('puts summaries from the summariser on the matching agents', () => {
      const summary = { text: 'Running the tests.', updatedAt: 5 };
      const snapshot = buildSnapshot({
        raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
        factoryStore: {
          factories: { 'owner/test-repo': { id: 'owner/test-repo', isOpen: true } },
        } as unknown as FactoryStoreState,
        usageLimits: {
          weeklyLimit: 0.5,
          weeklyAlertsSentThisWeek: [],
          pendingAlertBeforeRaisedLimit: false,
          factoryOpen: true,
          closedReason: null,
          lastWeeklyResetsAtMs: Date.now(),
        } as UsageLimitsState,
        escalation: [],
        queuedIssues: [],
        activeIssues: [],
        eventLog: [],
        factoryTiers: {},
        headroomTokensSavedToday: 0,
        proxyHealthy: true,
        summaries: { get: (id) => (id === 'worker-1' ? summary : undefined) },
        nowMs: Date.now(),
      });
      const agents = snapshot.factories[0]!.zones.flatMap((z) => z.agents);
      expect(agents.find((a) => a.id === 'worker-1')?.summary).toEqual(summary);
      expect(agents.find((a) => a.id === 'reviewer-1')).not.toHaveProperty('summary');
    });

    it('builds factories from factory store', () => {
      const deps: SnapshotDeps = {
        raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
        factoryStore: {
          factories: {
            'owner/repo-1': {
              id: 'owner/repo-1',
              isOpen: true,
            },
            'owner/repo-2': {
              id: 'owner/repo-2',
              isOpen: false,
              reason: 'weekly-limit',
            },
          },
        } as unknown as FactoryStoreState,
        usageLimits: {
          weeklyLimit: 0.5,
          weeklyAlertsSentThisWeek: [],
          pendingAlertBeforeRaisedLimit: false,
          factoryOpen: true,
          closedReason: null,
          lastWeeklyResetsAtMs: Date.now(),
        } as UsageLimitsState,
        escalation: [],
        queuedIssues: [],
        activeIssues: [],
        eventLog: [],
        factoryTiers: { 'owner/repo-1': 'bronze', 'owner/repo-2': 'gold' },
        headroomTokensSavedToday: 1000,
        proxyHealthy: true,
        nowMs: Date.now(),
      };

      const snapshot = buildSnapshot(deps);

      expect(snapshot.factories).toHaveLength(2);
      expect(snapshot.factories[0].id).toBe('owner/repo-1');
      expect(snapshot.factories[0].isOpen).toBe(true);
      expect(snapshot.factories[0].nameplate).toBe('normal');
      expect(snapshot.factories[0].tier).toBe('bronze');

      expect(snapshot.factories[1].id).toBe('owner/repo-2');
      expect(snapshot.factories[1].isOpen).toBe(false);
      expect(snapshot.factories[1].nameplate).toBe('paused-awaiting-CEO');
      expect(snapshot.factories[1].tier).toBe('gold');
    });

    it('includes zones and agents for each factory', () => {
      const deps: SnapshotDeps = {
        raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
        factoryStore: {
          factories: {
            'owner/test': {
              id: 'owner/test',
              isOpen: true,
            },
          },
        } as unknown as FactoryStoreState,
        usageLimits: {
          weeklyLimit: 0.5,
          weeklyAlertsSentThisWeek: [],
          pendingAlertBeforeRaisedLimit: false,
          factoryOpen: true,
          closedReason: null,
          lastWeeklyResetsAtMs: Date.now(),
        } as UsageLimitsState,
        escalation: [],
        queuedIssues: [],
        activeIssues: [],
        eventLog: [],
        factoryTiers: { 'owner/test': 'silver' },
        headroomTokensSavedToday: 1000,
        proxyHealthy: true,
        nowMs: Date.now(),
      };

      const snapshot = buildSnapshot(deps);

      expect(snapshot.factories[0].zones).toBeInstanceOf(Array);
      expect(snapshot.factories[0].zones.length).toBeGreaterThan(0);
      expect(snapshot.factories[0].zones[0].agents).toBeInstanceOf(Array);
      expect(snapshot.factories[0].zones[0].agents.length).toBeGreaterThan(0);

      const agent = snapshot.factories[0].zones[0].agents[0];
      expect(agent.id).toBeDefined();
      expect(['worker', 'reviewer', 'critic', 'rescue-senior', 'rescue-chief', 'cleaning-crew']).toContain(agent.role);
      expect(agent.model).toBeDefined();
      expect(['idle', 'working', 'reviewing', 'walking', 'compacting']).toContain(agent.activity);
      expect(typeof agent.contextFill).toBe('number');
      expect(agent.contextFill).toBeGreaterThanOrEqual(0);
      expect(agent.contextFill).toBeLessThanOrEqual(1);
    });

    it('maps events from event log', () => {
      const nowMs = Date.now();
      const deps: SnapshotDeps = {
        raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
        factoryStore: { factories: {} } as unknown as FactoryStoreState,
        usageLimits: {
          weeklyLimit: 0.5,
          weeklyAlertsSentThisWeek: [],
          pendingAlertBeforeRaisedLimit: false,
          factoryOpen: true,
          closedReason: null,
          lastWeeklyResetsAtMs: nowMs,
        } as UsageLimitsState,
        escalation: [],
        queuedIssues: [],
        activeIssues: [],
        eventLog: [
          {
            kind: 'escalation',
            factory: 'owner/test',
            issue: 42,
            fromRung: 0,
            toRung: 1,
            reason: 'max_rounds_exceeded',
            timestamp: nowMs - 1000,
          } as Event,
          {
            kind: 'factory_open_close',
            factory: 'owner/test',
            event: 'open',
            timestamp: nowMs - 2000,
          } as Event,
        ],
        factoryTiers: {},
        headroomTokensSavedToday: 1000,
        proxyHealthy: true,
        nowMs,
      };

      const snapshot = buildSnapshot(deps);

      expect(snapshot.events).toHaveLength(2);
      expect(snapshot.events[0].kind).toBe('factory_opened');
      expect(snapshot.events[1].kind).toBe('escalation');
    });

    it('includes usage metrics', () => {
      const deps: SnapshotDeps = {
        raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
        factoryStore: { factories: {} } as unknown as FactoryStoreState,
        usageLimits: {
          weeklyLimit: 0.75,
          weeklyAlertsSentThisWeek: [0.3],
          pendingAlertBeforeRaisedLimit: false,
          factoryOpen: true,
          closedReason: null,
          lastWeeklyResetsAtMs: Date.now(),
        } as UsageLimitsState,
        escalation: [],
        queuedIssues: [],
        activeIssues: [],
        eventLog: [],
        factoryTiers: {},
        headroomTokensSavedToday: 5000,
        proxyHealthy: true,
        nowMs: Date.now(),
      };

      const snapshot = buildSnapshot(deps);

      expect(snapshot.hq.usage.currentLimit).toBe(0.75);
      expect(snapshot.hq.usage.headroomTokensSavedToday).toBe(5000);
      expect(typeof snapshot.hq.usage.weeklyFraction).toBe('number');
      expect(typeof snapshot.hq.usage.fiveHourFraction).toBe('number');
      expect(['green', 'amber', 'red']).toContain(snapshot.hq.usage.alertLevel);
    });
  });

  describe('rescueIssues', () => {
    it('adds a rescue-senior agent working the named issue, only when given', () => {
      const base: SnapshotDeps = {
        raiseOptions: [],
        factoryStore: { factories: { 'owner/test-repo': { id: 'owner/test-repo', isOpen: true } } } as unknown as FactoryStoreState,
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
        nowMs: 1,
      };
      const agents = (deps: SnapshotDeps) => buildSnapshot(deps).factories[0].zones[0].agents;

      expect(agents(base).map((a) => a.role)).toEqual(['worker', 'reviewer']);
      const rescued = agents({ ...base, rescueIssues: { 'owner/test-repo': 9 } });
      expect(rescued.find((a) => a.role === 'rescue-senior')).toMatchObject({ activity: 'working', currentIssue: 9 });
    });
  });

  describe('mapEventToWorldEvent', () => {
    it('shows a filed worker review request in the feed', () => {
      expect(
        mapEventToWorldEvent({ kind: 'run_progress', factory: 'f1', issue: 5, stage: 'review_filed', detail: 'Header', timestamp: 9 }),
      ).toMatchObject({ kind: 'summary', issue: 5, text: 'Sent a visual for review: Header' });
    });

    it('shows design requests and deliveries in the feed', () => {
      expect(
        mapEventToWorldEvent({ kind: 'run_progress', factory: 'f1', issue: 5, stage: 'design_requested', detail: 'Login', timestamp: 9 }),
      ).toMatchObject({ kind: 'summary', issue: 5, text: 'Asked the artist for a design: Login', design: { phase: 'requested' } });
      const done = mapEventToWorldEvent({ kind: 'run_progress', factory: 'f1', issue: 5, stage: 'design_done', detail: 'Login', timestamp: 10 });
      expect(done).toMatchObject({ kind: 'summary', issue: 5, text: 'The artist delivered a design: Login', design: { phase: 'done' } });
      expect(done).not.toHaveProperty('design.askOwner');
      expect(
        mapEventToWorldEvent({ kind: 'run_progress', factory: 'f1', issue: 5, stage: 'design_done', detail: 'Login', askOwner: true, timestamp: 10 }),
      ).toMatchObject({ design: { phase: 'done', askOwner: true } });
    });

    it('maps a check-slot event, keeping the ticket only when it has one', () => {
      expect(mapEventToWorldEvent({ kind: 'check_slot', phase: 'queued', id: 3, ticket: 12, timestamp: 5 })).toEqual({
        kind: 'check_slot',
        phase: 'queued',
        id: 3,
        ticket: 12,
        timestamp: 5,
      });
      expect(mapEventToWorldEvent({ kind: 'check_slot', phase: 'ended', id: 4, timestamp: 6 })).toEqual({
        kind: 'check_slot',
        phase: 'ended',
        id: 4,
        timestamp: 6,
      });
    });

    it('maps a rejected proposal', () => {
      expect(mapEventToWorldEvent({ kind: 'proposal_rejected', proposalId: 'p1', title: 'T', timestamp: 4 })).toEqual({
        kind: 'proposal_rejected',
        proposalId: 'p1',
        title: 'T',
        timestamp: 4,
      });
    });

    it('maps a Laya decision, dropping the detail', () => {
      expect(
        mapEventToWorldEvent({ kind: 'laya_decision', factory: 'f', issue: 7, role: 'pass_fail', fallback: true, detail: 'x', timestamp: 8 }),
      ).toEqual({ kind: 'laya_decision', factory: 'f', issue: 7, role: 'pass_fail', fallback: true, timestamp: 8 });
    });

    it('maps an audit event with its phase and extras', () => {
      expect(mapEventToWorldEvent({ kind: 'audit', factory: 'f', phase: 'handed_to_ceo', proposals: 2, timestamp: 9 })).toEqual({
        kind: 'audit',
        factory: 'f',
        phase: 'handed_to_ceo',
        proposals: 2,
        timestamp: 9,
      });
    });

    it('maps poller alerts: weekly_limit to limit_reached, alert to usage_alert, the rest to nothing', () => {
      const alert = (eventType: 'alert' | 'weekly_limit' | 'five_hour_pause'): Event => ({
        kind: 'poller_alert',
        factory: 'owner/test',
        eventType,
        message: 'm',
        timestamp: 7,
      });
      expect(mapEventToWorldEvent(alert('weekly_limit'))).toEqual({ kind: 'limit_reached', factory: 'owner/test', timestamp: 7 });
      expect(mapEventToWorldEvent(alert('alert'))).toEqual({ kind: 'usage_alert', level: 'amber', message: 'm', timestamp: 7 });
      expect(mapEventToWorldEvent(alert('five_hour_pause'))).toBeNull();
    });

    it('maps escalation events', () => {
      const event: Event = {
        kind: 'escalation',
        factory: 'owner/test',
        issue: 42,
        fromRung: 0,
        toRung: 1,
        reason: 'max_rounds_exceeded',
        timestamp: Date.now(),
      };

      const worldEvent = mapEventToWorldEvent(event);

      expect(worldEvent?.kind).toBe('escalation');
      if (worldEvent?.kind === 'escalation') {
        expect(worldEvent.issue).toBe(42);
        expect(worldEvent.rung).toBe(1);
      }
    });

    it('maps review verdict events', () => {
      const event: Event = {
        kind: 'review_verdict',
        factory: 'owner/test',
        issue: 42,
        role: 'reviewer',
        rung: 1,
        pass: false,
        timestamp: Date.now(),
      };

      const worldEvent = mapEventToWorldEvent(event);

      expect(worldEvent?.kind).toBe('verdict');
      if (worldEvent?.kind === 'verdict') {
        expect(worldEvent.pass).toBe(false);
        expect(worldEvent.role).toBe('reviewer');
      }
    });

    it('maps factory open/close events', () => {
      const openEvent: Event = {
        kind: 'factory_open_close',
        factory: 'owner/test',
        event: 'open',
        timestamp: Date.now(),
      };

      const worldEvent = mapEventToWorldEvent(openEvent);
      expect(worldEvent?.kind).toBe('factory_opened');

      const closeEvent: Event = {
        kind: 'factory_open_close',
        factory: 'owner/test',
        event: 'close',
        timestamp: Date.now(),
      };

      const worldEvent2 = mapEventToWorldEvent(closeEvent);
      expect(worldEvent2?.kind).toBe('factory_closed');
    });

    it('maps compaction events', () => {
      const event: Event = {
        kind: 'compaction',
        factory: 'owner/test',
        issue: 42,
        model: 'qwen',
        reason: 'context_70_percent',
        timestamp: Date.now(),
      };

      const worldEvent = mapEventToWorldEvent(event);

      expect(worldEvent?.kind).toBe('compact');
      if (worldEvent?.kind === 'compact') {
        expect(worldEvent.reason).toBe('context_70_percent');
      }
    });

    it('ignores model_call events', () => {
      const event: Event = {
        kind: 'model_call',
        factory: 'owner/test',
        issue: 42,
        role: 'worker',
        model: 'muse',
        effort: 'medium',
        inputTokens: 1000,
        outputTokens: 500,
        durationMs: 5000,
        viaProxy: true,
        timestamp: Date.now(),
      };

      const worldEvent = mapEventToWorldEvent(event);
      expect(worldEvent).toBeNull();
    });

    it('ignores usage_event events', () => {
      const event: Event = {
        kind: 'usage_event',
        factory: 'owner/test',
        provider: 'claude',
        tokens: 1000,
        timestamp: Date.now(),
      };

      const worldEvent = mapEventToWorldEvent(event);
      expect(worldEvent).toBeNull();
    });
  });

  describe('mapUsageToAlertLevel', () => {
    it('returns green below 30%', () => {
      const state: UsageLimitsState = {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      };

      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.15, fiveHourFraction: 0.2 })).toBe('green');
      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.29, fiveHourFraction: 0.1 })).toBe('green');
    });

    it('returns amber at 30%, 40%, 45%', () => {
      const state: UsageLimitsState = {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      };

      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.3, fiveHourFraction: 0.1 })).toBe('amber');
      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.4, fiveHourFraction: 0.1 })).toBe('amber');
      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.45, fiveHourFraction: 0.1 })).toBe('amber');
    });

    it('returns red at the limit', () => {
      const state: UsageLimitsState = {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      };

      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.5, fiveHourFraction: 0.1 })).toBe('red');
      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.51, fiveHourFraction: 0.1 })).toBe('red');
    });

    it('returns red when 5-hour limit is reached', () => {
      const state: UsageLimitsState = {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      };

      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.1, fiveHourFraction: 0.8 })).toBe('red');
      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.1, fiveHourFraction: 0.85 })).toBe('red');
    });

    it('returns amber when approaching 90% of limit', () => {
      const state: UsageLimitsState = {
        weeklyLimit: 0.5,
        weeklyAlertsSentThisWeek: [],
        pendingAlertBeforeRaisedLimit: false,
        factoryOpen: true,
        closedReason: null,
        lastWeeklyResetsAtMs: Date.now(),
      };

      expect(mapUsageToAlertLevel(state, { weeklyFraction: 0.45, fiveHourFraction: 0.1 })).toBe('amber');
    });
  });

  describe('types', () => {
    it('snapshot has all required fields', () => {
      const snapshot: WorldSnapshot = {
        schemaVersion: '1.0',
        generatedAt: Date.now(),
        hq: {
          usage: {
            weeklyFraction: 0.5,
            weeklyResetsAtMs: Date.now(),
            fiveHourFraction: 0.4,
            fiveHourResetsAtMs: Date.now(),
            currentLimit: 0.5,
            alertLevel: 'green',
            awaitingCEO: false,
            headroomTokensSavedToday: 1000,
            raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
          },
          proxyHealthy: true,
        },
        proposals: [],
        factories: [],
        events: [],
      };

      expect(snapshot.schemaVersion).toBe('1.0');
      expect(typeof snapshot.generatedAt).toBe('number');
      expect(snapshot.hq.proxyHealthy).toBeDefined();
      expect(Array.isArray(snapshot.factories)).toBe(true);
      expect(Array.isArray(snapshot.events)).toBe(true);
    });

    it('factory has all required fields', () => {
      const factory: Factory = {
        id: 'owner/repo',
        name: 'repo',
        repo: 'https://github.com/owner/repo',
        tier: 'silver',
        isOpen: true,
        nameplate: 'normal',
        zones: [],
        dockQueue: [],
      };

      expect(factory.id).toBe('owner/repo');
      expect(['bronze', 'silver', 'gold']).toContain(factory.tier);
      expect(['normal', 'paused-awaiting-CEO', 'needs-you']).toContain(factory.nameplate);
    });

    it('usage has all required fields', () => {
      const usage: Usage = {
        weeklyFraction: 0.5,
        weeklyResetsAtMs: Date.now(),
        fiveHourFraction: 0.4,
        fiveHourResetsAtMs: Date.now(),
        currentLimit: 0.5,
        alertLevel: 'amber',
        awaitingCEO: false,
        headroomTokensSavedToday: 1000,
        raiseOptions: [0.6, 0.7, 0.8, 0.9, 0.99],
      };

      expect(['green', 'amber', 'red']).toContain(usage.alertLevel);
      expect(typeof usage.weeklyFraction).toBe('number');
      expect(typeof usage.fiveHourFraction).toBe('number');
    });

    it('maps the Headroom outage events', () => {
      expect(mapEventToWorldEvent({ kind: 'headroom_outage_start', factory: 'f', timestamp: 5 })).toEqual({
        kind: 'headroom_outage_start',
        factory: 'f',
        timestamp: 5,
      });
      expect(mapEventToWorldEvent({ kind: 'headroom_outage_end', factory: 'f', durationMs: 9, timestamp: 14 })).toEqual({
        kind: 'headroom_outage_end',
        factory: 'f',
        durationMs: 9,
        timestamp: 14,
      });
    });

    it('maps the drain events', () => {
      expect(mapEventToWorldEvent({ kind: 'drain_started', factory: 'f', tickets: 2, timestamp: 5 })).toEqual({
        kind: 'drain_started',
        factory: 'f',
        tickets: 2,
        timestamp: 5,
      });
      expect(mapEventToWorldEvent({ kind: 'drain_finished', factory: 'f', timestamp: 6 })).toEqual({
        kind: 'drain_finished',
        factory: 'f',
        timestamp: 6,
      });
    });

    it('maps the held-ticket events', () => {
      expect(mapEventToWorldEvent({ kind: 'ticket_held', factory: 'f', ticket: 2, blocker: 1, timestamp: 5 })).toEqual({
        kind: 'ticket_held',
        factory: 'f',
        ticket: 2,
        blocker: 1,
        timestamp: 5,
      });
      expect(mapEventToWorldEvent({ kind: 'ticket_released', factory: 'f', ticket: 2, timestamp: 6 })).toEqual({
        kind: 'ticket_released',
        factory: 'f',
        ticket: 2,
        timestamp: 6,
      });
    });

    it('maps the line stalled and resumed events to the line\'s worker', () => {
      expect(mapEventToWorldEvent({ kind: 'line_stalled', factory: 'f', line: 1, ticket: 4, timestamp: 5 })).toEqual({
        kind: 'line_stalled',
        factory: 'f',
        agentId: 'worker-2',
        ticket: 4,
        timestamp: 5,
      });
      expect(mapEventToWorldEvent({ kind: 'line_resumed', factory: 'f', ticket: 4, timestamp: 6 }, () => 'worker-3')).toMatchObject({
        kind: 'line_resumed',
        agentId: 'worker-3',
      });
    });

    it('world event union covers all event types', () => {
      const events: WorldEvent[] = [
        { kind: 'issue_started', factory: 'f', issue: 1, timestamp: Date.now() },
        { kind: 'issue_finished', factory: 'f', issue: 1, timestamp: Date.now() },
        { kind: 'escalation', factory: 'f', issue: 1, rung: 2, reason: 'test', timestamp: Date.now() },
        { kind: 'verdict', factory: 'f', issue: 1, role: 'worker', pass: true, timestamp: Date.now() },
        { kind: 'compact', factory: 'f', issue: 1, reason: 'test', timestamp: Date.now() },
        { kind: 'clear', factory: 'f', issue: 1, timestamp: Date.now() },
        { kind: 'usage_alert', level: 'amber', message: 'test', timestamp: Date.now() },
        { kind: 'limit_reached', factory: 'f', timestamp: Date.now() },
        { kind: 'factory_opened', factory: 'f', timestamp: Date.now() },
        { kind: 'factory_closed', factory: 'f', reason: 'test', timestamp: Date.now() },
        { kind: 'needs_you', factory: 'f', issue: 1, timestamp: Date.now() },
        { kind: 'proxy_down', message: 'test', timestamp: Date.now() },
      ];

      expect(events.length).toBe(12);
    });
  });
});
