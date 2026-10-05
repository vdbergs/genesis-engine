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

export const DEFAULT_CEO_CONFIG: CeoConfig = { max_proposals: 5 };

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
  /** Titles of the last 20 merged PRs. */
  mergedPrTitles: string[];
  /** Current needs-you summaries. */
  needsYou: string[];
  /** Titles the owner rejected; the CEO must not propose them again. */
  rejectedTitles?: string[];
}

export interface Proposal {
  title: string;
  why: string;
  build: string[];
  acceptance: string[];
  ownerChecks: string[];
  /** Proposal indexes or existing issue numbers. */
  dependsOn: Array<number | string>;
  labels: string[];
}

export const HOUSE_RULES = [
  `Keep each issue small: at most ${MAX_BUILD_BULLETS} build bullets.`,
  'Write acceptance criteria an agent can check with tests.',
  'Anything visual, or performance judged by eye, goes under ownerChecks, not acceptance.',
  'Do not duplicate an open issue.',
];

const VISUAL = /screenshot|\bfps\b|frame ?rate|\blooks?\b|\bfeels?\b/i;

function list(items: string[]): string {
  return items.length ? items.map((i) => `- ${i}`).join('\n') : '(none)';
}

export function buildPrompt(context: PlanContext, max: number): string {
  return [
    `You are the CEO of a software factory. Propose up to ${max} next issues.`,
    '',
    'House rules:',
    list(HOUSE_RULES),
    '',
    'Reply with strict JSON only: an array of objects with keys',
    'title (string), why (string), build (string[]), acceptance (string[]), ownerChecks (string[]),',
    'dependsOn (array of proposal indexes or existing issue numbers), labels (string[]).',
    '',
    '## Roadmap (owner goals)',
    context.roadmap.trim() || '(empty)',
    '',
    '## Open issues',
    list(context.openIssueTitles),
    '',
    '## Recently merged PRs',
    list(context.mergedPrTitles),
    '',
    '## Needs you',
    list(context.needsYou),
    '',
    '## Rejected by the owner (never propose these again)',
    list(context.rejectedTitles ?? []),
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
  const dependsOn = r.dependsOn ?? [];
  if (!Array.isArray(dependsOn) || !dependsOn.every((d) => typeof d === 'number' || typeof d === 'string')) return null;
  return {
    title: r.title.trim(),
    why: r.why.trim(),
    build,
    acceptance: acceptance.filter((a) => !VISUAL.test(a)),
    ownerChecks: [...ownerChecks, ...acceptance.filter((a) => VISUAL.test(a))],
    dependsOn: dependsOn as Array<number | string>,
    labels,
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

/** Validate raw model output against the house rules and the open issues. */
export function validateProposals(text: string, openIssueTitles: string[], max: number): Proposal[] {
  const open = new Set(openIssueTitles.map((t) => t.trim().toLowerCase()));
  const out: Proposal[] = [];
  for (const raw of parseArray(text)) {
    const proposal = normalise(raw);
    if (!proposal || open.has(proposal.title.toLowerCase())) continue;
    out.push(proposal);
    if (out.length >= max) break;
  }
  return out;
}

export interface PlanOptions {
  provider: ModelProvider;
  config: GenesisConfig;
  context: PlanContext;
}

/** Ask the CEO for the next issue proposals; returns only the valid ones. */
export async function planProposals({ provider, config, context }: PlanOptions): Promise<Proposal[]> {
  const role = config.roles.ceo_plan;
  const max = ceoConfig(config).max_proposals;
  const response = await provider.complete({
    model: role.model,
    effort: role.effort ?? 'medium',
    prompt: buildPrompt(context, max),
  });
  return validateProposals(response.text, [...context.openIssueTitles, ...(context.rejectedTitles ?? [])], max);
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
}

export interface ProposalStoreOptions {
  /** The state directory; the file is `<stateDir>/ceo/proposals.json`. */
  stateDir: string;
}

/** Proposals persisted to `.state/ceo/proposals.json`; reads go to disk, writes are atomic. */
export class ProposalStore {
  private readonly filePath: string;

  constructor(options: ProposalStoreOptions) {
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

  /** Titles of rejected proposals, for the planner's context. */
  rejectedTitles(): string[] {
    return this.list().filter((p) => p.status === 'rejected').map((p) => p.proposal.title);
  }

  setStatus(id: string, status: ProposalStatus, issue?: number, rejectReason?: string): StoredProposal | undefined {
    const all = this.list();
    const found = all.find((p) => p.id === id);
    if (!found) return undefined;
    found.status = status;
    if (issue !== undefined) found.issue = issue;
    if (rejectReason) found.rejectReason = rejectReason;
    this.save(all);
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

/**
 * File a proposal as a GitHub issue and mark it filed. Idempotent: an already filed
 * proposal is returned untouched. Dependencies that are indexes into the same batch
 * resolve to that proposal's issue number (filing it first when needed); anything
 * else is taken as an existing issue number. Returns undefined for an unknown id.
 */
export async function approveProposal(
  store: ProposalStore,
  github: GitHubClient,
  id: string,
  seen: Set<string> = new Set(),
): Promise<StoredProposal | undefined> {
  const stored = store.get(id);
  if (!stored) return undefined;
  if (stored.status === 'filed' || seen.has(id)) return stored;
  seen.add(id);

  const dependsOn: number[] = [];
  for (const dep of stored.proposal.dependsOn) {
    const n = typeof dep === 'number' ? dep : Number(String(dep).replace(/^#/, ''));
    if (!Number.isInteger(n)) continue;
    const sibling =
      stored.batch !== undefined
        ? store.list().find((p) => p.batch === stored.batch && p.index === n && p.id !== id)
        : undefined;
    if (sibling) {
      const filed = await approveProposal(store, github, sibling.id, seen);
      if (filed?.issue !== undefined) dependsOn.push(filed.issue);
    } else {
      dependsOn.push(n);
    }
  }

  const issue = await github.createIssue({
    title: stored.proposal.title,
    body: formatIssueBody(stored.proposal, dependsOn),
    labels: [...stored.proposal.labels, 'ceo:proposed'],
  });
  return store.setStatus(id, 'filed', issue.number);
}

/** Mark a proposal rejected; its title is not proposed again. Returns undefined for an unknown id. */
export function rejectProposal(store: ProposalStore, id: string, reason?: string): StoredProposal | undefined {
  return store.setStatus(id, 'rejected', undefined, reason);
}
