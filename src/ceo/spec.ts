/**
 * Owner requests become specs. When the owner asks the CEO for new work, the CEO writes a spec
 * (what it does, what the owner will see, acceptance criteria, open questions) and asks the open
 * questions in the chat. Nothing is filed until they are answered. A visual request then gets a
 * greybox plan from the artist, filed as a blocking review request; only when the owner approves
 * it are the tickets filed, carrying the owner's words, the picture and the exact values.
 *
 * `SpecStore` keeps specs in `.state/ceo/specs.json`.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import type { GitHubClient } from '../github/types.js';
import type { ReviewRequest, ReviewStore } from '../review/store.js';
import { fileSpecPlan } from '../review/ceo-request.js';

/** Label on tickets whose result the owner signs off on a screenshot. */
export const OWNER_SIGNOFF_LABEL = 'owner-signoff';

/** Where approved pictures are committed. */
export const SPEC_PICTURE_DIR = 'docs/visual';

export type SpecStatus = 'questions' | 'awaiting_approval' | 'filed' | 'dismissed';

export interface SpecValue {
  item: string;
  value: string;
}

export interface Spec {
  id: string;
  /** The owner's message, verbatim. */
  request: string;
  summary: string;
  ownerSees: string;
  acceptance: string[];
  openQuestions: string[];
  /** The owner will look at it in the web view: needs a drawn, approved plan. */
  visual: boolean;
  /** Exact positions and sizes. */
  values: SpecValue[];
  status: SpecStatus;
  /** The artist's notes on the latest plan. */
  planNotes?: string;
  /** Latest blocking review request holding the plan. */
  reviewId?: number;
  /** Tickets filed once approved. */
  issues: number[];
  createdAt: number;
}

export interface SpecPicture {
  name: string;
  data: Buffer;
}

export interface SpecDeps {
  store: SpecStore;
  github: Pick<GitHubClient, 'createIssue'>;
  reviews?: ReviewStore;
  /** Asks the artist for a plan (or a changed plan, given the owner's note). */
  drawPlan: (spec: Spec, note?: string) => Promise<{ summary: string; file: SpecPicture }>;
  /** Commits the approved picture at the repo-relative path. */
  commitPicture: (path: string, data: Buffer) => Promise<void>;
  now?: () => number;
}

export class SpecStore {
  private readonly filePath: string;

  constructor(options: { stateDir: string }) {
    this.filePath = join(options.stateDir, 'ceo', 'specs.json');
  }

  list(): Spec[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(parsed)) return parsed as Spec[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`Failed to read specs from ${this.filePath}: ${String(error)}`);
    }
    return [];
  }

  get(id: string): Spec | undefined {
    return this.list().find((s) => s.id === id);
  }

  /** The newest spec still waiting for answers to its questions. */
  pending(): Spec | undefined {
    return this.list().filter((s) => s.status === 'questions').pop();
  }

  add(spec: Spec): Spec {
    this.write([...this.list(), spec]);
    return spec;
  }

  update(id: string, patch: Partial<Spec>): Spec | undefined {
    const all = this.list();
    const index = all.findIndex((s) => s.id === id);
    if (index < 0) return undefined;
    const next = { ...all[index]!, ...patch, id };
    all[index] = next;
    this.write(all);
    return next;
  }

  private write(all: Spec[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2));
    renameSync(tmp, this.filePath);
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()) : [];
}

/** The spec's fields from a model's JSON (after `SPEC:` or `ANSWERS:`), or undefined when unusable. */
export function parseSpec(text: string): Omit<Spec, 'id' | 'request' | 'status' | 'issues' | 'createdAt'> | undefined {
  const json = /\{[\s\S]*\}/.exec(text);
  if (!json) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json[0]);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const f = parsed as Record<string, unknown>;
  if (typeof f.summary !== 'string' || !f.summary.trim()) return undefined;
  const values = Array.isArray(f.values)
    ? f.values.flatMap((v): SpecValue[] => {
        const row = v as Record<string, unknown> | null;
        return row && typeof row.item === 'string' && row.value !== undefined ? [{ item: row.item, value: String(row.value) }] : [];
      })
    : [];
  return {
    summary: f.summary.trim(),
    ownerSees: typeof f.ownerSees === 'string' ? f.ownerSees.trim() : '',
    acceptance: strings(f.acceptance),
    openQuestions: strings(f.openQuestions),
    visual: f.visual === true,
    values,
  };
}

/** Prompt part describing the spec format the CEO replies with. */
export function specInstructions(): string {
  return [
    'If, and only if, the owner asks for new work to be built or changed ("build X", "I want Y"), do not use PLAN:. Write a spec: reply with one line "SPEC: <json>" and nothing else.',
    'json: {"summary":"what it does","ownerSees":"what the owner will see","acceptance":["..."],"openQuestions":["..."],"visual":true|false,"values":[{"item":"...","value":"x=.. y=.. w=.. h=.."}]}.',
    'visual is true for anything the owner will look at in the web view (layouts, screens, the town). values holds exact positions and sizes for layouts. Ask in openQuestions whatever you would otherwise guess; use an empty list when nothing is unclear. Never file work yourself.',
    'PLAN: stays for your own ideas when the owner asks you to plan or propose.',
  ].join('\n');
}

/** Prompt part for the pending spec, so the model can fold the owner's answers in. */
export function pendingSpecPrompt(spec: Spec | undefined): string[] {
  if (!spec) return [];
  return [
    '',
    'A spec waits for the owner\'s answers. Its request was:',
    spec.request,
    `Current spec json: ${JSON.stringify({ summary: spec.summary, ownerSees: spec.ownerSees, acceptance: spec.acceptance, openQuestions: spec.openQuestions, visual: spec.visual, values: spec.values })}`,
    'If the owner\'s message answers its questions, reply with one line "ANSWERS: <json>" holding the updated spec, with the answered questions removed from openQuestions and their answers folded into the rest. Otherwise answer normally.',
  ];
}

export function questionsReply(spec: Spec): string {
  return `I wrote a spec for "${spec.summary}". Before I file anything I need answers:\n${spec.openQuestions.map((q) => `- ${q}`).join('\n')}`;
}

/** Markdown table of the exact values. */
export function valuesTable(values: SpecValue[]): string {
  if (!values.length) return '(none)';
  return ['| Item | Value |', '| --- | --- |', ...values.map((v) => `| ${v.item.replace(/\|/g, '\\|')} | ${v.value.replace(/\|/g, '\\|')} |`)].join('\n');
}

/** Ticket body: the owner's words first, then the picture, values and criteria. */
export function buildSpecBody(spec: Spec, picturePath?: string): string {
  const lines = [
    '## What the owner asked for',
    '',
    ...spec.request.split('\n').map((l) => `> ${l}`),
    '',
    '## What it does',
    '',
    spec.summary,
  ];
  if (spec.ownerSees) lines.push('', '## What the owner will see', '', spec.ownerSees);
  if (picturePath) lines.push('', '## Approved plan', '', `The owner approved this picture: \`${picturePath}\`. Build what it shows.`);
  if (spec.values.length || picturePath) lines.push('', '## Exact values', '', valuesTable(spec.values));
  if (picturePath && spec.planNotes) lines.push('', 'Artist notes on the plan:', '', spec.planNotes);
  lines.push('', '## Acceptance criteria', '', ...(spec.acceptance.length ? spec.acceptance.map((a) => `- [ ] ${a}`) : ['- [ ] It does what the owner asked for']));
  return lines.join('\n');
}

function planTitle(spec: Spec): string {
  return spec.summary.length > 80 ? `${spec.summary.slice(0, 77)}...` : spec.summary;
}

async function fileTickets(deps: SpecDeps, spec: Spec, picturePath?: string): Promise<Spec> {
  const issue = await deps.github.createIssue({
    title: planTitle(spec),
    body: buildSpecBody(spec, picturePath),
    labels: spec.visual ? [OWNER_SIGNOFF_LABEL] : [],
  });
  return deps.store.update(spec.id, { status: 'filed', issues: [...spec.issues, issue.number] })!;
}

/** Draws a plan and files it as a blocking review request for the owner. */
async function sendPlan(deps: SpecDeps, spec: Spec, note?: string): Promise<Spec> {
  if (!deps.reviews) throw new Error('There is no review inbox to send the plan to');
  const drawn = await deps.drawPlan(spec, note);
  const request = fileSpecPlan(deps.reviews, spec, drawn.file);
  return deps.store.update(spec.id, { status: 'awaiting_approval', reviewId: request.id, planNotes: drawn.summary })!;
}

/**
 * The spec has no open questions left: a non-visual one files its tickets, a visual one goes to the
 * artist and then to the owner. Returns the chat reply.
 */
export async function advanceSpec(deps: SpecDeps, id: string): Promise<string> {
  const spec = deps.store.get(id);
  if (!spec) return 'That spec is gone.';
  if (!spec.visual) {
    const filed = await fileTickets(deps, spec);
    return `Filed #${filed.issues[filed.issues.length - 1]} for "${spec.summary}".`;
  }
  await sendPlan(deps, spec);
  return `The artist drew a plan for "${spec.summary}". It is in your inbox: approve it or ask for changes, and I file the ticket after that.`;
}

/** Owner approved the plan: commit the picture and file the tickets. */
export async function fileSpecTickets(deps: SpecDeps, spec: Spec, request: ReviewRequest): Promise<Spec> {
  const name = request.files[0];
  let picturePath: string | undefined;
  if (name) {
    const file = deps.reviews?.readFile(request.id, name);
    if (!file) throw new Error(`The approved picture ${name} is missing`);
    picturePath = `${SPEC_PICTURE_DIR}/${spec.id}-plan${extname(name).toLowerCase()}`;
    await deps.commitPicture(picturePath, file.data);
  }
  return fileTickets(deps, spec, picturePath);
}

/** Owner asked for changes: the note goes back to the artist, who draws a new plan. */
export async function sendSpecChanges(deps: SpecDeps, spec: Spec, note: string): Promise<Spec> {
  return sendPlan(deps, spec, note);
}

/** Review-answer hook: acts on the owner's decision for a spec's plan. Never throws. */
export async function handleSpecAnswer(deps: SpecDeps, request: ReviewRequest): Promise<void> {
  try {
    const spec = request.spec ? deps.store.get(request.spec) : undefined;
    if (!spec || spec.status !== 'awaiting_approval' || spec.reviewId !== request.id) return;
    if (request.status === 'approved') await fileSpecTickets(deps, spec, request);
    else if (request.status === 'changes_requested') await sendSpecChanges(deps, spec, request.answer ?? '');
    else deps.store.update(spec.id, { status: 'dismissed' });
  } catch (error) {
    console.warn(`Could not act on the answer for spec ${request.spec}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
