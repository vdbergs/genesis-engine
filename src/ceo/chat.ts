/**
 * CEO chat: the owner asks the CEO what is going on, or asks it to plan something.
 *
 * `ChatStore` keeps the conversation in `.state/ceo/chat.json` (the last 50 messages).
 * `answerChat` asks `roles.ceo_chat` with the factory's state as context. The model itself
 * decides whether the owner wants work planned: it then answers with a `PLAN:` line, and the
 * CEO runs the real planner (`planProposals`, with its dedupe) with the owner's request added
 * to the planner's context, and replies with the new proposals' titles.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GenesisConfig } from '../config/types.js';
import type { ModelProvider } from '../providers/types.js';
import type { ReviewStore } from '../review/store.js';
import { fileChatDiagram, fileProposalDiagram } from '../review/ceo-request.js';
import { advanceSpec, parseSpec, pendingSpecPrompt, questionsReply, specInstructions, type Spec, type SpecDeps } from './spec.js';
import { parseDiagram, planProposals, type PlanContext, type ProposalDiagram, type ProposalStore } from './index.js';

/** The most messages the chat file keeps. */
export const MAX_CHAT_MESSAGES = 50;

/** The longest message the owner may send. */
export const MAX_CHAT_MESSAGE_LENGTH = 4000;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Epoch ms. */
  timestamp: number;
}

export interface ChatStoreOptions {
  /** The state directory; the file is `<stateDir>/ceo/chat.json`. */
  stateDir: string;
  /** Messages kept; defaults to MAX_CHAT_MESSAGES. */
  maxMessages?: number;
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  return (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && typeof m.timestamp === 'number';
}

/** Chat history persisted to `.state/ceo/chat.json`; reads go to disk, writes are atomic. */
export class ChatStore {
  private readonly filePath: string;
  private readonly maxMessages: number;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: ChatStoreOptions) {
    this.filePath = join(options.stateDir, 'ceo', 'chat.json');
    this.maxMessages = options.maxMessages ?? MAX_CHAT_MESSAGES;
  }

  /** The stored messages, oldest first; a missing or malformed file reads as empty. */
  list(): ChatMessage[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(parsed)) return parsed.filter(isChatMessage);
      console.warn(`Chat file ${this.filePath} is malformed, treating it as empty`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`Failed to read chat from ${this.filePath}: ${String(error)}`);
      }
    }
    return [];
  }

  /** Add messages at the end, keeping only the newest `maxMessages`. */
  append(messages: ChatMessage[]): void {
    const all = [...this.list(), ...messages].slice(-this.maxMessages);
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2));
    renameSync(tmp, this.filePath);
  }

  /** Run chat turns one at a time, so overlapping requests see each other's messages. */
  exclusive<T>(turn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(turn, turn);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

/** What the CEO knows when it answers; the server builds it. */
export interface ChatContext {
  /** The world snapshot, as text: factories, usage, needs-you. */
  snapshot: string;
  /** Recent events, newest first, one per line. */
  recentEvents: string[];
  /** Open tickets, ideally with their board column (`#241 Title [In progress]`). */
  openIssueTitles: string[];
  /** Proposals waiting for the owner. */
  pendingProposalTitles: string[];
}

/** The model starts its answer with this when the owner asked for work to be planned. */
export const PLAN_PREFIX = 'PLAN:';

/** Ends a `DIAGRAM:` block at the start of a chat reply. */
export const DIAGRAM_END = 'END DIAGRAM';

/**
 * Splits a reply that starts with a `DIAGRAM: <name>` block into the diagram (undefined when its
 * name, type or size is not allowed) and the text after it, so raw markup never reaches the chat.
 */
export function splitDiagram(reply: string): { diagram?: ProposalDiagram; text: string } {
  const match = /^\s*DIAGRAM:[ \t]*(\S+)[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*END DIAGRAM[ \t]*(?:\r?\n|$)([\s\S]*)$/i.exec(reply);
  if (!match) return { text: reply };
  return { diagram: parseDiagram({ name: match[1], content: match[2] }), text: match[3]!.trim() };
}

function list(items: string[]): string {
  return items.length ? items.map((i) => `- ${i}`).join('\n') : '(none)';
}

export function buildChatPrompt(context: ChatContext, history: ChatMessage[], message: string, specs?: { pending?: Spec }): string {
  const past = history.map((m) => `${m.role === 'user' ? 'Owner' : 'CEO'}: ${m.content}`);
  return [
    'You are the CEO of Genesis Engine, an AI software factory. The owner is talking to you.',
    'Answer questions about what is going on from the state below, briefly and plainly. Say so when the state does not tell you.',
    'Write plain text only: the chat shows text as it is, so no markdown (no **bold**, no # headings, no - or * bullets, no tables). '
      + 'Use short sentences; put each item on its own line, starting with the issue number and its title.',
    'A picture may help (a flow, a layout, a comparison). Then start the reply with a block "DIAGRAM: <file>.svg" (or .html), the whole SVG or HTML on the next lines, '
      + `then a line "${DIAGRAM_END}", then your plain text answer. The picture goes to the owner's review inbox; do not put markup anywhere else.`,
    `If, and only if, the owner asks you to plan, propose or file new work, do not answer: reply with one line "${PLAN_PREFIX} <what to plan, in the owner's words>".`,
    'Questions about existing work, progress or what comes next are questions, not planning requests.',
    ...(specs ? [specInstructions()] : []),
    '',
    '## Factory state (snapshot)',
    context.snapshot,
    '',
    '## Recent events (newest first)',
    list(context.recentEvents),
    '',
    '## Open tickets, with their board column',
    list(context.openIssueTitles),
    '',
    '## Proposals waiting for the owner',
    list(context.pendingProposalTitles),
    '',
    ...(specs ? pendingSpecPrompt(specs.pending) : []),
    ...(past.length ? ['## Conversation so far', ...past, ''] : []),
    `Owner: ${message}`,
  ].join('\n');
}

/** The owner's planning request when the reply is a `PLAN:` line, else null. */
export function planningRequest(reply: string): string | null {
  const match = /^\s*PLAN:\s*([\s\S]*)$/i.exec(reply);
  if (!match) return null;
  return match[1].trim().split('\n')[0]!.trim();
}

/**
 * The `SPEC:` or `ANSWERS:` reply of the model, acted on: a new spec is stored and its questions
 * asked; answers update the pending spec, and once no question is left the spec moves on (tickets
 * for non-visual work, the artist's plan for visual work). Undefined when the reply is neither.
 */
async function specTurn(deps: SpecDeps, reply: string, message: string, at: number): Promise<string | undefined> {
  const match = /^\s*(SPEC|ANSWERS):\s*([\s\S]*)$/i.exec(reply);
  if (!match) return undefined;
  const fields = parseSpec(match[2]!);
  if (!fields) return undefined;
  const pending = match[1]!.toUpperCase() === 'ANSWERS' ? deps.store.pending() : undefined;
  const spec = pending
    ? deps.store.update(pending.id, fields)!
    : deps.store.add({ ...fields, id: `spec-${at.toString(36)}`, request: message, status: 'questions', issues: [], createdAt: at });
  if (spec.openQuestions.length) return questionsReply(spec);
  try {
    return await advanceSpec(deps, spec.id);
  } catch (error) {
    return `I could not move the spec for "${spec.summary}" on: ${error instanceof Error ? error.message : String(error)}. Tell me to try again.`;
  }
}

export interface AnswerChatOptions {
  provider: ModelProvider;
  config: GenesisConfig;
  store: ChatStore;
  context: ChatContext;
  message: string;
  /** Where new proposals go; without it a planning request is answered with an explanation. */
  proposals?: ProposalStore;
  /** The planner's context (roadmap, issues, recent work); built only for a planning request. */
  planContext?: () => Promise<PlanContext>;
  /** The greybox sign-off; while it is missing, painterly and final-art proposals are dropped. */
  greybox?: { signedOff: () => boolean };
  /** Where a diagram is filed as a review request; without it diagrams are dropped. */
  reviews?: ReviewStore;
  /** Turns owner requests for new work into specs; without it `SPEC:` is not offered to the model. */
  specs?: SpecDeps;
  now?: () => number;
}

export interface ChatAnswer {
  reply: string;
  /** Titles of proposals this turn created (empty unless it was a planning request). */
  proposals: string[];
  /** The two messages stored: the owner's and the CEO's. */
  messages: ChatMessage[];
}

/**
 * Answer one owner message and store both messages. A model failure throws and stores
 * nothing, so the history never holds a question without its answer.
 */
export async function answerChat(options: AnswerChatOptions): Promise<ChatAnswer> {
  const { provider, config, store, context, message, proposals, planContext } = options;
  const now = options.now ?? Date.now;
  const asked = now();
  const role = config.roles.ceo_chat;
  const response = await provider.complete({
    caller: 'ceo',
    model: role.model,
    effort: role.effort ?? 'low',
    prompt: buildChatPrompt(context, store.list(), message, options.specs && { pending: options.specs.store.pending() }),
  });

  const split = splitDiagram(response.text.trim());
  let reply = split.text;
  if (split.diagram) fileChatDiagram(options.reviews, message.length > 80 ? `${message.slice(0, 77)}...` : message, split.diagram);
  let titles: string[] = [];
  const request = planningRequest(reply);
  const specReply = options.specs ? await specTurn(options.specs, reply, message, now()) : undefined;
  if (specReply !== undefined) {
    reply = specReply;
  } else if (request !== null) {
    if (!proposals || !planContext) {
      reply = 'I cannot plan from here: this server has no proposal store.';
    } else {
      const base = await planContext();
      const planned = await planProposals({
        provider,
        config,
        context: { ...base, request: request || message },
        store: proposals,
        greybox: options.greybox,
      });
      const added = planned.length ? proposals.add(planned) : [];
      for (const proposal of added) fileProposalDiagram(options.reviews, proposal);
      titles = added.map((p) => p.proposal.title);
      reply = titles.length
        ? `I proposed ${titles.length} issue${titles.length === 1 ? '' : 's'} for "${request || message}":\n${titles
            .map((t) => `- ${t}`)
            .join('\n')}\nThey are in the proposals panel, waiting for you.`
        : `I planned "${request || message}" but nothing new came out of it: the open issues and pending proposals already cover it.`;
    }
  }
  if (!reply) reply = '(no answer)';

  const messages: ChatMessage[] = [
    { role: 'user', content: message, timestamp: asked },
    { role: 'assistant', content: reply, timestamp: now() },
  ];
  store.append(messages);
  return { reply, proposals: titles, messages };
}
