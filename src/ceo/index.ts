/**
 * CEO planner: proposes the next small issues from the roadmap, the open
 * backlog and recent work, so the factory never runs dry.
 *
 * `planProposals` asks `roles.ceo_plan` for strict JSON, validates every
 * proposal and returns the good ones. `ProposalStore` keeps them on disk until
 * the owner approves or rejects them.
 */

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CeoConfig, GenesisConfig } from '../config/types.js';
import type { ModelProvider } from '../providers/types.js';
import type { GitHubClient } from '../github/types.js';
import { isGated } from '../greybox/index.js';
import type { IssueClassifier } from '../dispatcher/classify.js';
import { REVIEW_MAX_FILE_BYTES, reviewFileType, safeReviewFileName } from '../review/store.js';
import { PROPOSAL_CATEGORIES, type ProposalCategory } from './categories.js';

export const DEFAULT_CEO_CONFIG: CeoConfig = {
  max_proposals: 5,
  min_queue: 3,
  plan_minutes: 60,
  max_pending: 8,
  auto_approve: false,
  auto_approve_max_per_day: 10,
};

/** The most build bullets a proposal may carry. */
export const MAX_BUILD_BULLETS = 6;

/** The CEO settings from config, or the built-in defaults. */
export function ceoConfig(config: GenesisConfig): CeoConfig {
  return config.ceo ?? DEFAULT_CEO_CONFIG;
}

/** What the CEO reads before it plans; the caller builds it. */
export interface PlanContext {
  /** Text of docs/roadmap.md. */
  roadmap: string;
  openIssueTitles: string[];
  /** Open tickets with their board column (`#241 Title [In progress]`); the prompt shows these when given. */
  openTickets?: string[];
  /** Titles of the last 20 merged PRs. */
  mergedPrTitles: string[];
  /** Current needs-you summaries. */
  needsYou: string[];
  /** Titles the owner rejected; the CEO must not propose them again. */
  rejectedTitles?: string[];
  /** Titles already proposed and waiting for the owner (or being filed); not proposed again. */
  pendingTitles?: string[];
  /** Titles of tickets closed in the last 60 days; not proposed again. */
  doneTitles?: string[];
  /** What the owner asked the CEO to plan (from the chat); the proposals focus on it. */
  request?: string;
  /** The "Factory health" section lines (see factory-stats.ts); left out when empty or missing. */
  factoryHealth?: string[];
  /** The "Changes waiting to go live" section lines (see pending/index.ts); left out when empty or missing. */
  pendingChanges?: string[];
}

export { PROPOSAL_CATEGORIES, type ProposalCategory };

export interface Proposal {
  title: string;
  /** What kind of work it is; an unknown or missing value is `other`. */
  category?: ProposalCategory;
  why: string;
  build: string[];
  acceptance: string[];
  ownerChecks: string[];
  /** Proposal indexes or existing issue numbers. */
  dependsOn: Array<number | string>;
  labels: string[];
  /** An SVG or HTML picture for the owner, filed as a review request linked to the proposal. */
  diagram?: ProposalDiagram;
}

export interface ProposalDiagram {
  /** A safe file name ending in .svg or .html. */
  name: string;
  data: string;
}

/** A diagram from raw model output, or undefined when the name, type or size is not allowed. */
export function parseDiagram(raw: unknown): ProposalDiagram | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { name, content } = raw as Record<string, unknown>;
  if (typeof name !== 'string' || typeof content !== 'string' || !content.trim()) return undefined;
  const safe = safeReviewFileName(name.trim());
  if (!safe || safe !== name.trim() || !/\.(svg|html)$/i.test(safe) || !reviewFileType(safe)) return undefined;
  if (Buffer.byteLength(content) > REVIEW_MAX_FILE_BYTES) return undefined;
  return { name: safe, data: content };
}

/** Most acceptance criteria the prompt asks for. */
export const MAX_ACCEPTANCE_PER_PROPOSAL = 5;
/** A proposal with more acceptance criteria than this is too big for one round and is dropped. */
export const MAX_ACCEPTANCE = 6;

export const HOUSE_RULES = [
  `Keep each issue small: at most ${MAX_BUILD_BULLETS} build bullets.`,
  `One change per proposal, with at most ${MAX_ACCEPTANCE_PER_PROPOSAL} acceptance criteria.`,
  'When the work is bigger, split it into "Part 1 / Part 2" proposals, each later part listing the earlier one in dependsOn.',
  'Write acceptance criteria an agent can check with tests.',
  'Anything visual, or performance judged by eye, goes under ownerChecks, not acceptance.',
  'Do not duplicate an open issue, finished work, or a proposal already waiting for the owner, even with different wording.',
];

const VISUAL = /screenshot|\bfps\b|frame ?rate|\blooks?\b|\bfeels?\b/i;

function list(items: string[]): string {
  return items.length ? items.map((i) => `- ${i}`).join('\n') : '(none)';
}

export function buildPrompt(context: PlanContext, max: number): string {
  const request = context.request?.trim();
  return [
    `You are the CEO of a software factory. Propose up to ${max} next issues.`,
    '',
    ...(request
      ? ['## The owner asked you to plan this (focus the proposals on it)', request, '']
      : []),
    'House rules:',
    list(HOUSE_RULES),
    '',
    'Reply with strict JSON only: an array of objects with keys',
    'title (string), category (string), why (string), build (string[]), acceptance (string[]), ownerChecks (string[]),',
    'dependsOn (array of proposal indexes or existing issue numbers), labels (string[]).',
    'A proposal may also have a diagram: { "name": "<file>.svg" or "<file>.html", "content": "<the whole SVG or HTML>" }, a picture that helps the owner decide.',
    `category is exactly one of: ${PROPOSAL_CATEGORIES.join(', ')} (tests = only adds tests, docs = only documentation,`,
    'greybox = placeholder visuals, small-fix = a small bug fix, other = anything else).',
    '',
    '## Roadmap (owner goals)',
    context.roadmap.trim() || '(empty)',
    '',
    '## Open tickets, with their board column',
    list(context.openTickets ?? context.openIssueTitles),
    '',
    '## Recently merged PRs',
    list(context.mergedPrTitles),
    '',
    '## Needs you',
    list(context.needsYou),
    '',
    ...(context.factoryHealth?.length ? [...context.factoryHealth, ''] : []), ...(context.pendingChanges?.length ? [...context.pendingChanges, ''] : []),
    '## Already proposed, waiting for the owner (do not propose these again)',
    list(context.pendingTitles ?? []),
    '',
    '## Rejected by the owner (never propose these again)',
    list(context.rejectedTitles ?? []),
    '',
    '## Already done (do not propose again)',
    list(context.doneTitles ?? []),
  ].join('\n');
}

function strings(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) return null;
  return value.map((v) => v.trim()).filter(Boolean);
}

/** A valid proposal from raw model output, or null when it is malformed. */
function normalise(raw: unknown): Proposal | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.title !== 'string' || !r.title.trim()) return null;
  if (typeof r.why !== 'string' || !r.why.trim()) return null;
  const build = strings(r.build);
  const acceptance = strings(r.acceptance);
  const ownerChecks = strings(r.ownerChecks);
  const labels = strings(r.labels);
  if (!build || !acceptance || !ownerChecks || !labels) return null;
  if (build.length === 0 || build.length > MAX_BUILD_BULLETS) return null;
  if (acceptance.length === 0 && ownerChecks.length === 0) return null;
  if (acceptance.length > MAX_ACCEPTANCE) {
    console.warn(`CEO proposal "${r.title.trim()}" dropped: ${acceptance.length} acceptance criteria (max ${MAX_ACCEPTANCE}); it should be split`);
    return null;
  }
  const dependsOn = r.dependsOn ?? [];
  if (!Array.isArray(dependsOn) || !dependsOn.every((d) => typeof d === 'number' || typeof d === 'string')) return null;
  const category = typeof r.category === 'string' ? r.category.trim().toLowerCase() : '';
  const diagram = parseDiagram(r.diagram);
  return {
    title: r.title.trim(),
    category: (PROPOSAL_CATEGORIES as readonly string[]).includes(category) ? (category as ProposalCategory) : 'other',
    why: r.why.trim(),
    build,
    acceptance: acceptance.filter((a) => !VISUAL.test(a)),
    ownerChecks: [...ownerChecks, ...acceptance.filter((a) => VISUAL.test(a))],
    dependsOn: dependsOn as Array<number | string>,
    labels,
    ...(diagram ? { diagram } : {}),
  };
}

function parseArray(text: string): unknown[] {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  try {
    const parsed: unknown = JSON.parse(fenced ? fenced[1] : trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { proposals?: unknown }).proposals)) {
      return (parsed as { proposals: unknown[] }).proposals;
    }
  } catch {
    // not JSON: no proposals
  }
  return [];
}

const TITLE_STOPWORDS = new Set(['a', 'an', 'the', 'and', 'or', 'to', 'of', 'for', 'in', 'on', 'it', 'its', 'as', 'with', 'so', 'is', 'are', 'be', 'by', 'from', 'that', 'this']);

/** The meaningful words of a title, lower-cased, without punctuation or filler words. */
function titleWords(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9#]+/)
      .filter((w) => w.length > 0 && !TITLE_STOPWORDS.has(w)),
  );
}

/**
 * Two titles name the same work when they share most of their words (Jaccard
 * at least 0.6): "Headroom: every model call goes through the proxy" and
 * "Headroom: guarantee every model call goes through the proxy" match.
 */
export function similarTitles(a: string, b: string): boolean {
  const x = titleWords(a);
  const y = titleWords(b);
  if (x.size === 0 || y.size === 0) return false;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared) >= 0.6;
}

/**
 * Validate raw model output against the house rules. `takenTitles` are titles
 * already covered (open issues, proposals waiting for the owner, rejected ones);
 * a proposal that matches one of them, or an earlier one in the same reply, is dropped.
 */
export function validateProposals(text: string, takenTitles: string[], max: number): Proposal[] {
  const taken = [...takenTitles];
  const out: Proposal[] = [];
  for (const raw of parseArray(text)) {
    const proposal = normalise(raw);
    if (!proposal || taken.some((t) => similarTitles(t, proposal.title))) continue;
    out.push(proposal);
    taken.push(proposal.title);
    if (out.length >= max) break;
  }
  return out;
}

export interface PlanOptions {
  provider: ModelProvider;
  config: GenesisConfig;
  context: PlanContext;
  /** When given, its rejected titles are added to the context. */
  store?: ProposalStore;
  /**
   * The greybox gate, read on every plan: while it is not signed off, painterly and
   * final-art proposals are dropped and logged.
   */
  greybox?: { signedOff: () => boolean; log?: (line: string) => void };
}

/** Drop the proposals the greybox gate holds back, logging each one. */
export function greyboxFilter(proposals: Proposal[], signedOff: boolean, log: (line: string) => void = console.log): Proposal[] {
  if (signedOff) return proposals;
  return proposals.filter((p) => {
    if (!isGated(p.labels)) return true;
    log(`CEO: dropped "${p.title}": painterly/final-art waits for greybox sign-off`);
    return false;
  });
}

/** Ask the CEO for the next issue proposals; returns only the valid ones. */
export async function planProposals({ provider, config, context: base, store, greybox }: PlanOptions): Promise<Proposal[]> {
  const context: PlanContext = store
    ? {
        ...base,
        rejectedTitles: [...(base.rejectedTitles ?? []), ...store.rejectedTitles()],
        pendingTitles: [...(base.pendingTitles ?? []), ...store.pendingTitles()],
      }
    : base;
  const role = config.roles.ceo_plan;
  const max = ceoConfig(config).max_proposals;
  const response = await provider.complete({
    caller: 'ceo',
    model: role.model,
    effort: role.effort ?? 'medium',
    prompt: buildPrompt(context, max),
  });
  const proposals = validateProposals(
    response.text,
    [
      ...context.openIssueTitles,
      ...(context.pendingTitles ?? []),
      ...(context.rejectedTitles ?? []),
      ...(context.doneTitles ?? []),
    ],
    max,
  );
  return greybox ? greyboxFilter(proposals, greybox.signedOff(), greybox.log) : proposals;
}

export type ProposalStatus = 'proposed' | 'approved' | 'rejected' | 'filed';

export interface StoredProposal {
  id: string;
  /** Epoch ms. */
  createdAt: number;
  status: ProposalStatus;
  proposal: Proposal;
  /** The GitHub issue number once filed. */
  issue?: number;
  /** Proposals added together share a batch; `dependsOn` indexes point into it. */
  batch?: string;
  /** Position in the batch. */
  index?: number;
  /** Why the owner rejected it. */
  rejectReason?: string;
  /** True when the CEO schedule filed it without the owner (`ceo.auto_approve`). */
  autoApproved?: boolean;
  /** Epoch ms it was filed automatically. */
  autoApprovedAt?: number;
}

export interface ProposalStoreOptions {
  /** The state directory; the file is `<stateDir>/ceo/proposals.json`. */
  stateDir: string;
  /** Called when a proposal is filed or rejected, e.g. to archive its review request. */
  onResolved?: (id: string) => void;
}

/** Proposals persisted to `.state/ceo/proposals.json`; reads go to disk, writes are atomic. */
export class ProposalStore {
  private readonly filePath: string;

  constructor(private readonly options: ProposalStoreOptions) {
    this.filePath = join(options.stateDir, 'ceo', 'proposals.json');
  }

  list(): StoredProposal[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(parsed)) return parsed as StoredProposal[];
      console.warn(`Proposals file ${this.filePath} is malformed, treating it as empty`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`Failed to read proposals from ${this.filePath}: ${String(error)}`);
      }
    }
    return [];
  }

  get(id: string): StoredProposal | undefined {
    return this.list().find((p) => p.id === id);
  }

  add(proposals: Proposal[], now: number = Date.now()): StoredProposal[] {
    const batch = randomUUID();
    const added = proposals.map(
      (proposal, index): StoredProposal => ({ id: randomUUID(), createdAt: now, status: 'proposed', proposal, batch, index }),
    );
    this.save([...this.list(), ...added]);
    return added;
  }

  /** Titles of proposals waiting for the owner or being filed, for the planner's context. */
  pendingTitles(): string[] {
    return this.list()
      .filter((p) => p.status === 'proposed' || p.status === 'approved')
      .map((p) => p.proposal.title);
  }

  /**
   * How many proposals the owner has rejected. The recycling yard bin empties at every
   * 5th, so this modulo 5 is what a restart puts back in the bin. Rejections from before
   * the bin existed count too.
   */
  rejectedCount(): number {
    return this.list().filter((p) => p.status === 'rejected').length;
  }

  /** Titles of rejected proposals, for the planner's context. */
  rejectedTitles(): string[] {
    return this.list().filter((p) => p.status === 'rejected').map((p) => p.proposal.title);
  }

  /** Proposals filed automatically at or after `since` (epoch ms). */
  autoFiledSince(since: number): StoredProposal[] {
    return this.list().filter((p) => p.autoApproved && (p.autoApprovedAt ?? 0) >= since);
  }

  /** Record that a proposal was filed automatically. */
  markAutoApproved(id: string, at: number): StoredProposal | undefined {
    const all = this.list();
    const found = all.find((p) => p.id === id);
    if (!found) return undefined;
    found.autoApproved = true;
    found.autoApprovedAt = at;
    this.save(all);
    return found;
  }

  setStatus(id: string, status: ProposalStatus, issue?: number, rejectReason?: string): StoredProposal | undefined {
    const all = this.list();
    const found = all.find((p) => p.id === id);
    if (!found) return undefined;
    found.status = status;
    if (issue !== undefined) found.issue = issue;
    if (rejectReason) found.rejectReason = rejectReason;
    this.save(all);
    if (status === 'filed' || status === 'rejected') {
      try {
        this.options.onResolved?.(id);
      } catch (error) {
        console.warn(`Could not archive the review request of proposal ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return found;
  }

  private save(all: StoredProposal[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2));
    renameSync(tmp, this.filePath);
  }
}

/** The issue body: Why / Build / Acceptance criteria / Owner checks, then any `Depends on` line. */
export function formatIssueBody(proposal: Proposal, dependsOn: number[] = []): string {
  const bullets = (items: string[]): string => (items.length ? items.map((i) => `- ${i}`).join('\n') : '- (none)');
  const lines = [
    '## Why',
    proposal.why,
    '',
    '## Build',
    bullets(proposal.build),
    '',
    '## Acceptance criteria',
    bullets(proposal.acceptance),
    '',
    '## Owner checks',
    bullets(proposal.ownerChecks),
  ];
  if (dependsOn.length > 0) lines.push('', `Depends on ${dependsOn.map((n) => `#${n}`).join(', ')}`);
  return lines.join('\n');
}

/** Thrown when a proposal is not in a state the requested action allows. */
export class ProposalStateError extends Error {}

/**
 * File a proposal as a GitHub issue and mark it filed. Idempotent: an already filed
 * proposal is returned untouched. The proposal is marked `approved` before any await,
 * so a concurrent approval fails instead of filing a duplicate; a failure puts it back
 * to `proposed`. A rejected proposal (or a rejected or in-flight dependency) throws a
 * ProposalStateError. Numeric dependencies are indexes into the same batch, filed first
 * and resolved to their issue numbers; an index with no sibling is dropped. A `#N`
 * string is an existing issue number. Returns undefined for an unknown id.
 */
export async function approveProposal(
  store: ProposalStore,
  github: GitHubClient,
  id: string,
  seen: Set<string> = new Set(),
): Promise<StoredProposal | undefined> {
  const stored = store.get(id);
  if (!stored) return undefined;
  if (stored.status === 'filed') return stored;
  if (stored.status === 'rejected') throw new ProposalStateError(`proposal ${id} was rejected`);
  if (seen.has(id)) return stored;
  if (stored.status === 'approved') throw new ProposalStateError(`proposal ${id} is already being approved`);
  store.setStatus(id, 'approved');
  seen.add(id);

  try {
    const dependsOn: number[] = [];
    for (const dep of stored.proposal.dependsOn) {
      if (typeof dep === 'string' && dep.trim().startsWith('#')) {
        const issue = Number(dep.trim().slice(1));
        if (Number.isInteger(issue)) dependsOn.push(issue);
        continue;
      }
      const index = Number(dep);
      if (!Number.isInteger(index)) continue;
      const sibling =
        stored.batch !== undefined
          ? store.list().find((p) => p.batch === stored.batch && p.index === index && p.id !== id)
          : undefined;
      if (!sibling) continue;
      const filed = await approveProposal(store, github, sibling.id, seen);
      if (filed?.issue !== undefined) dependsOn.push(filed.issue);
    }

    const issue = await github.createIssue({
      title: stored.proposal.title,
      body: formatIssueBody(stored.proposal, dependsOn),
      labels: [...stored.proposal.labels, 'ceo:proposed'],
    });
    // On the local board the category stays with the ticket, for the rounds check.
    const board = github as { setTicketMeta?: (number: number, meta: { category?: string }) => void };
    if (typeof board.setTicketMeta === 'function') {
      try {
        board.setTicketMeta(issue.number, { category: stored.proposal.category ?? 'other' });
      } catch {
        // The category is information only; the issue is filed either way.
      }
    }
    return store.setStatus(id, 'filed', issue.number);
  } catch (error) {
    store.setStatus(id, 'proposed');
    throw error;
  }
}

/**
 * Mark a pending proposal rejected; its title is not proposed again. Returns undefined
 * for an unknown id and throws a ProposalStateError for one that is no longer pending.
 */
export function rejectProposal(store: ProposalStore, id: string, reason?: string): StoredProposal | undefined {
  const stored = store.get(id);
  if (!stored) return undefined;
  if (stored.status !== 'proposed') throw new ProposalStateError(`proposal ${id} is ${stored.status}, not pending`);
  return store.setStatus(id, 'rejected', undefined, reason);
}

/**
 * True when the proposal may be filed without the owner: auto-approve is on, its category
 * is listed, and the dispatcher's risk rules (keywords and `risk:` labels) do not flag it.
 */
export function isAutoApprovable(proposal: Proposal, ceo: CeoConfig, classifier: IssueClassifier): boolean {
  const allowed = ceo.auto_approve;
  if (!allowed || !allowed.includes(proposal.category ?? 'other')) return false;
  const verdict = classifier.classify({
    title: proposal.title,
    body: formatIssueBody(proposal),
    labels: proposal.labels,
    number: 0,
    state: 'open',
  });
  return !verdict.risky;
}

/** Midnight (local time) of the day `now` falls in, epoch ms. */
export function startOfLocalDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Queue info for the CEO scheduler. */
export interface QueueInfo {
  /** Open, unblocked, non-needs-you issue count. */
  availableCount: number;
  /** Pending proposals count. */
  pendingProposalCount: number;
}

/** Auto-planning decision and its reason. */
export interface PlanDecision {
  shouldPlan: boolean;
  reason: string;
}

/**
 * Decides whether to plan now based on queue size, pending proposals,
 * pause state, and timing. Returns a decision and reason.
 */
export function shouldPlanNow(
  queue: QueueInfo,
  config: CeoConfig,
  isPaused: boolean,
  timeSinceLastPlan: number | null,
): PlanDecision {
  if (isPaused) return { shouldPlan: false, reason: 'Claude work paused by usage limits' };
  const maxPending = config.max_pending ?? DEFAULT_CEO_CONFIG.max_pending!;
  if (queue.pendingProposalCount >= maxPending) {
    return { shouldPlan: false, reason: `pending proposals at cap (${queue.pendingProposalCount}/${maxPending})` };
  }
  if (timeSinceLastPlan !== null && timeSinceLastPlan < (config.plan_minutes ?? DEFAULT_CEO_CONFIG.plan_minutes!) * 60_000) {
    const minutesRemaining = Math.ceil(
      ((config.plan_minutes ?? DEFAULT_CEO_CONFIG.plan_minutes!) * 60_000 - timeSinceLastPlan) / 60_000,
    );
    const minutesAgo = Math.floor(timeSinceLastPlan / 60_000);
    const plural = (n: number): string => `${n} minute${n !== 1 ? 's' : ''}`;
    return { shouldPlan: false, reason: `planned ${plural(minutesAgo)} ago, next planning in ${plural(minutesRemaining)}` };
  }
  const minQueue = config.min_queue ?? DEFAULT_CEO_CONFIG.min_queue!;
  const totalQueueSize = queue.availableCount + queue.pendingProposalCount;
  if (totalQueueSize >= minQueue) {
    return { shouldPlan: false, reason: `queue has ${totalQueueSize} issues (${queue.availableCount} available + ${queue.pendingProposalCount} pending), waiting for fewer than ${minQueue}` };
  }
  return { shouldPlan: true, reason: `queue at ${totalQueueSize}, planning` };
}
