/**
 * CEO chat: the owner asks the CEO questions or requests planning.
 *
 * `ChatStore` persists the conversation to `.state/ceo/chat.json` (last 50 messages).
 * `completeChat` answers a message using context from the snapshot, recent issues, and proposals.
 * When the owner asks for work to be planned, the CEO calls the planner and replies with
 * the new proposals' titles.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GenesisConfig } from '../config/types.js';
import type { ModelProvider } from '../providers/types.js';
import type { PlanContext, ProposalStore } from './index.js';

export interface ChatMessage {
  /** 'user' or 'assistant'. */
  role: 'user' | 'assistant';
  /** The message content. */
  content: string;
  /** Epoch ms. */
  timestamp: number;
}

export interface ChatStoreOptions {
  /** The state directory; the file is `<stateDir>/ceo/chat.json`. */
  stateDir: string;
  /** Maximum number of messages to keep. */
  maxMessages?: number;
}

/** Chat history persisted to `.state/ceo/chat.json`; reads go to disk, writes are atomic. */
export class ChatStore {
  private readonly filePath: string;
  private readonly maxMessages: number;

  constructor(options: ChatStoreOptions) {
    this.filePath = join(options.stateDir, 'ceo', 'chat.json');
    this.maxMessages = options.maxMessages ?? 50;
  }

  list(): ChatMessage[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(parsed)) {
        const messages = parsed as ChatMessage[];
        // Validate all messages have required fields
        if (messages.every((m) => typeof m.role === 'string' && typeof m.content === 'string' && typeof m.timestamp === 'number')) {
          return messages;
        }
      }
      console.warn(`Chat file ${this.filePath} is malformed, treating it as empty`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`Failed to read chat from ${this.filePath}: ${String(error)}`);
      }
    }
    return [];
  }

  add(message: Omit<ChatMessage, 'timestamp'>, now: number = Date.now()): ChatMessage {
    const all = this.list();
    const full: ChatMessage = { ...message, timestamp: now };
    all.push(full);
    // Keep only the last maxMessages
    const trimmed = all.slice(-this.maxMessages);
    this.save(trimmed);
    return full;
  }

  private save(messages: ChatMessage[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(messages, null, 2));
    renameSync(tmp, this.filePath);
  }
}

export interface ChatContext {
  /** Text of the snapshot (system state). */
  snapshot: string;
  /** Titles of open issues. */
  openIssueTitles: string[];
  /** Titles of the last 20 merged PRs. */
  mergedPrTitles: string[];
  /** Current pending proposals' titles. */
  pendingProposalTitles: string[];
}

function buildChatPrompt(context: ChatContext, history: ChatMessage[], userMessage: string): string {
  // Build the system message with context
  const systemParts = [
    'You are the CEO of a software factory. Answer questions about what is going on, or plan new work when asked.',
    'Keep answers concise and conversational. Avoid lists unless asked for details.',
    '',
    '## Factory status (snapshot)',
    context.snapshot,
    '',
    '## Open issues',
    context.openIssueTitles.length ? context.openIssueTitles.map((t) => `- ${t}`).join('\n') : '(none)',
    '',
    '## Recent PRs',
    context.mergedPrTitles.length ? context.mergedPrTitles.map((t) => `- ${t}`).join('\n') : '(none)',
    '',
    '## Pending proposals',
    context.pendingProposalTitles.length ? context.pendingProposalTitles.map((t) => `- ${t}`).join('\n') : '(none)',
  ].join('\n');

  // The owner's message is already stored, so it is the last entry in history.
  const past = history.slice(0, -1).map((m) => `${m.role === 'user' ? 'Owner' : 'CEO'}: ${m.content}`);
  const conversation = past.length ? ['## Conversation so far', ...past, ''] : [];
  return [systemParts, '', ...conversation, `Owner: ${userMessage}`].join('\n');
}

export interface CompleteChatOptions {
  provider: ModelProvider;
  config: GenesisConfig;
  store: ChatStore;
  context: ChatContext;
  userMessage: string;
  /** When given, a planning request calls the planner and returns the new proposal titles. */
  proposalStore?: ProposalStore;
  planContext?: PlanContext;
}

/** Answer a user message, store both in history, and handle planning requests if applicable. */
export async function completeChat(options: CompleteChatOptions): Promise<string> {
  const { provider, config, store, context, userMessage, proposalStore, planContext } = options;

  // Store the user message
  store.add({ role: 'user', content: userMessage });

  // Check if this looks like a planning request
  const isPlanningRequest = /\bplan\b|\bwork\b|\bnext\b|\bpick\b|\bswitch\b|\bchoose\b|\bfocus\b/i.test(userMessage);

  let reply: string;

  if (isPlanningRequest && proposalStore && planContext) {
    // Call the planner with the user request in the context
    const role = config.roles.ceo_plan;
    const planPrompt = [
      `The owner asked to plan: "${userMessage}"`,
      '',
      'Propose up to 5 next issues based on the roadmap, open issues, recent work and this request.',
      'Reply with strict JSON only: an array of proposal objects.',
      '',
      '## Roadmap',
      planContext.roadmap.trim() || '(none)',
      '',
      '## Open issues',
      planContext.openIssueTitles.map((t) => `- ${t}`).join('\n'),
      '',
      '## Recently merged PRs',
      planContext.mergedPrTitles.map((t) => `- ${t}`).join('\n'),
    ].join('\n');

    const planResponse = await provider.complete({
      model: role.model,
      effort: role.effort ?? 'medium',
      prompt: planPrompt,
    });

    // Parse proposals from the response and add them
    const { validateProposals } = await import('./index.js');
    const proposals = validateProposals(planResponse.text, planContext.openIssueTitles, 5);
    const added = proposalStore.add(proposals);
    const proposalTitles = added.map((p) => p.proposal.title);

    // Build a response about the proposals
    reply =
      proposalTitles.length > 0
        ? `I've planned ${proposalTitles.length} issue${proposalTitles.length === 1 ? '' : 's'}: ${proposalTitles.join(', ')}. Check the proposals panel to approve them.`
        : 'I analyzed the request but could not propose any new issues right now. The backlog might already cover it.';
  } else {
    // Regular chat: ask the CEO
    const role = config.roles.ceo_chat;
    const response = await provider.complete({
      model: role.model,
      effort: role.effort ?? 'low',
      prompt: buildChatPrompt(context, store.list(), userMessage),
    });
    reply = response.text;
  }

  // Store the assistant reply
  store.add({ role: 'assistant', content: reply });

  return reply;
}
