/**
 * Writes the plan reviewer's verdict to the event log: exactly one `plan_verdict` event per
 * plan_reviewer session, and every reject carries a reason code from PLAN_REJECT_REASONS.
 */

import type { Event } from '../events/types.js';
import { isPlanRejectReason } from './plan.js';

export interface PlanVerdictRecord {
  issue: number;
  /** Plan revision the verdict is on (1 for the first plan). */
  revision: number;
  /** The plan_reviewer session that gave the verdict. */
  session: string;
  verdict: 'approve' | 'reject' | 'split';
  reason?: string;
}

export interface PlanVerdictRecorder {
  /** Throws on a reject without a valid reason code (nothing is written). A repeat for a session is ignored. */
  record(entry: PlanVerdictRecord): void;
}

export function createPlanVerdictRecorder(eventLog: { record(event: Event): void }, factory: string): PlanVerdictRecorder {
  const sessions = new Set<string>();
  return {
    record({ issue, revision, session, verdict, reason }) {
      if (verdict === 'reject' && !isPlanRejectReason(reason)) {
        throw new Error(`Plan reject for #${issue} needs a reason code, got ${reason === undefined ? 'none' : `"${reason}"`}`);
      }
      if (sessions.has(session)) return;
      sessions.add(session);
      eventLog.record({
        kind: 'plan_verdict',
        factory,
        issue,
        revision,
        session,
        verdict,
        ...(verdict === 'reject' && { reason }),
        timestamp: Date.now(),
      });
    },
  };
}
