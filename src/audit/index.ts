/**
 * Auditor and performance review: every few hours the auditor counts what the factory did
 * (no model) and a model writes a short factual report, kept under `<stateDir>/audits/`.
 * The performance reviewer then reads the report and suggests at most 3 improvements, which
 * go to the CEO's proposal store; the owner still approves them.
 *
 * `token_cap` is the most tokens one run may use. When the auditor alone reaches it, the run
 * stops cleanly: the report is kept, nothing goes to the CEO, and the line says why.
 */

import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AuditConfig, GenesisConfig } from '../config/types.js';
import { greyboxFilter, HOUSE_RULES, PROPOSAL_CATEGORIES, validateProposals, type ProposalStore } from '../ceo/index.js';
import type { Event } from '../events/types.js';
import type { ModelProvider } from '../providers/types.js';
import type { StaffMember, StaffRecorder, StaffStarter } from '../staff/index.js';
import { formatAuditFacts, formatFailedSessions, formatIdlePolls, formatTimeToMerge, formatTurnLimits, gatherAuditFacts } from './facts.js';

export const AUDIT_DEFAULTS: Required<AuditConfig> = { interval_minutes: 120, token_cap: 60_000 };

/** The most suggestions one audit hands to the CEO. */
export const MAX_AUDIT_SUGGESTIONS = 3;

/** Audit settings from config, or the built-in defaults. */
export function auditConfig(config: GenesisConfig): Required<AuditConfig> {
  return { ...AUDIT_DEFAULTS, ...config.audit };
}

export interface RunAuditOptions {
  config: GenesisConfig;
  provider: ModelProvider;
  store: ProposalStore;
  stateDir: string;
  factoryId: string;
  eventLog: { readSince(sinceMs: number, untilMs?: number): Event[]; record(event: Event): void };
  staff?: StaffStarter & { endedSince(since: number, until: number): StaffMember[] };
  /** Titles the reviewer must not repeat: open issues, and finished work. */
  openIssueTitles: () => Promise<string[]> | string[];
  doneTitles: () => string[];
  greybox?: { signedOff: () => boolean };
  /** Start of the period (the end of the last one). */
  since: number;
  now?: () => number;
  log?: (line: string) => void;
}

export interface AuditResult {
  /** Path of the report, once written. */
  report?: string;
  proposals: number;
  /** Why the run stopped before the performance review, when it did. */
  stoppedBy?: 'token_cap';
  tokens: number;
}

const NO_SESSION: StaffRecorder = { line: () => undefined, progress: () => undefined, end: () => undefined };

function reviewerPrompt(report: string, max: number): string {
  return [
    'You are the factory performance reviewer. Read the audit report below and find what slows the factory down.',
    `Reply with JSON only: {"findings": string[], "proposals": [...]} with at most ${max} proposals that improve the factory's own operations.`,
    'Each proposal: title (string), why (string), build (string[]), acceptance (string[]), ownerChecks (string[]),',
    'dependsOn (array of proposal indexes or existing issue numbers), labels (string[]),',
    `category exactly one of: ${PROPOSAL_CATEGORIES.join(', ')}.`,
    'Rules:',
    ...HOUSE_RULES.map((r) => `- ${r}`),
    '',
    '## Audit report',
    report.trim(),
  ].join('\n');
}

function auditorPrompt(factsText: string): string {
  return [
    'You are the factory auditor. Write a short factual report (under 250 words) from the facts below.',
    'State only what the numbers show: no advice, no guesses.',
    '',
    '## Facts',
    factsText,
  ].join('\n');
}

function findingsOf(text: string): string[] {
  try {
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text.trim());
    const parsed: unknown = JSON.parse(fenced ? fenced[1] : text.trim());
    const findings = (parsed as { findings?: unknown } | null)?.findings;
    if (Array.isArray(findings)) return findings.filter((f): f is string => typeof f === 'string' && f.trim() !== '');
  } catch {
    // not JSON: no findings
  }
  return [];
}

/** One audit run. Never throws: a failing model call ends the sessions as failed and is logged. */
export async function runAudit(options: RunAuditOptions): Promise<AuditResult> {
  const { config, provider, store, stateDir, factoryId, eventLog, staff, since, greybox } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? console.log;
  const { token_cap: cap } = auditConfig(config);
  const until = now();
  const result: AuditResult = { proposals: 0, tokens: 0 };
  const record = (phase: 'started' | 'report_written' | 'handed_to_ceo', extra: { report?: string; proposals?: number } = {}) =>
    eventLog.record({ kind: 'audit', factory: factoryId, phase, ...extra, timestamp: now() });

  const auditorRole = config.roles.auditor ?? { model: 'haiku', effort: 'low' as const };
  const reviewerRole = config.roles.performance_reviewer ?? { model: 'sonnet', effort: 'medium' as const };
  const startSession = (role: 'auditor' | 'performance_reviewer', model: string): StaffRecorder =>
    staff?.start({ issue: 0, title: `Audit ${new Date(until).toISOString()}`, role, model }) ?? NO_SESSION;

  record('started');
  log(`Audit: started (period since ${new Date(since).toISOString()})`);
  let session: StaffRecorder | undefined;
  try {
    // 1. The auditor: counts, then a short report.
    if (cap <= 0) throw new Error('token cap is not positive');
    const facts = gatherAuditFacts({ eventLog, staff, since, until });
    session = startSession('auditor', auditorRole.model);
    session.line('status', 'Counting the period');
    const audited = await provider.complete({
      caller: 'auditor',
      model: auditorRole.model,
      effort: auditorRole.effort ?? 'low',
      prompt: auditorPrompt(formatAuditFacts(facts)),
    });
    result.tokens += audited.usage.input + audited.usage.output;
    session.progress({ turns: 1, tokens: audited.usage });
    // The turn-limit section is written from the facts, so it is there whatever the model wrote.
    const report =
      `# Factory audit ${new Date(until).toISOString()}\n\n${audited.text.trim()}\n` +
      `\n## Turn-limit hits\n\n${formatTurnLimits(facts.turnLimits).join('\n')}\n` +
      `\n## Failed sessions\n\n${formatFailedSessions(facts.failedSessions).join('\n')}\n` +
      `\n## Idle polls and time to merge\n\n${[formatIdlePolls(facts.foreman), ...formatTimeToMerge(facts.timeToMerge)].join('\n')}\n`;
    const dir = join(stateDir, 'audits');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${new Date(until).toISOString().replace(/:/g, '-')}.md`);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, report);
    renameSync(tmp, path);
    result.report = path;
    session.line('output', audited.text);
    session.end('done', 'report written');
    session = undefined;
    record('report_written', { report: path });
    log(`Audit: report written to ${path}`);

    // 2. Token cap: stop here, the report is kept.
    if (result.tokens >= cap) {
      result.stoppedBy = 'token_cap';
      const stopped = startSession('performance_reviewer', reviewerRole.model);
      stopped.line('status', `Token cap reached (${result.tokens} of ${cap}); no performance review this run`);
      stopped.end('stopped', 'token cap');
      log(`Audit: token cap reached (${result.tokens} of ${cap}), report kept, nothing handed to the CEO`);
      return result;
    }

    // 3. The performance reviewer: findings and at most 3 suggestions.
    session = startSession('performance_reviewer', reviewerRole.model);
    const reviewed = await provider.complete({
      caller: 'performance_reviewer',
      model: reviewerRole.model,
      effort: reviewerRole.effort ?? 'medium',
      prompt: reviewerPrompt(report, MAX_AUDIT_SUGGESTIONS),
    });
    result.tokens += reviewed.usage.input + reviewed.usage.output;
    session.progress({ turns: 1, tokens: reviewed.usage });
    session.line('output', reviewed.text);
    const findings = findingsOf(reviewed.text);
    if (findings.length) appendFileSync(path, `\n## Findings\n\n${findings.map((f) => `- ${f}`).join('\n')}\n`);

    const taken = [
      ...(await options.openIssueTitles()),
      ...options.doneTitles(),
      ...store.pendingTitles(),
      ...store.rejectedTitles(),
    ];
    const valid = validateProposals(reviewed.text, taken, MAX_AUDIT_SUGGESTIONS);
    const proposals = greybox ? greyboxFilter(valid, greybox.signedOff(), log) : valid;
    if (proposals.length) store.add(proposals, now());
    result.proposals = proposals.length;
    session.end('done', `${proposals.length} suggestion${proposals.length === 1 ? '' : 's'}`);
    session = undefined;
    record('handed_to_ceo', { proposals: proposals.length });
    log(`Audit: handed ${proposals.length} suggestion${proposals.length === 1 ? '' : 's'} to the CEO`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    session?.line('status', `Audit failed: ${message}`);
    session?.end('failed', message);
    log(`Audit: failed: ${message}`);
  }
  return result;
}
