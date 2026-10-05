/**
 * Context management for local models (plan: "Context: compacting and clearing").
 *
 * Local models (Gemma, Qwen) have explicit, small context windows that don't
 * auto-compact. The harness monitors token usage from each response and asks
 * for a handoff note when fullness reaches 70%, writes it to a notes file in
 * the worktree, and starts a fresh session with the system prompt, issue,
 * note and a diff summary. Emits `compacting` and `cleared` events for the
 * future visuals.
 */

import type { ModelProvider, ProviderMessage } from './types.js';

/**
 * Event emitted when a local model's context is becoming full and compaction
 * is beginning.
 */
export interface CompactingEvent {
  type: 'compacting';
  modelKey: string;
  fullness: number;
  totalTokens: number;
}

/**
 * Event emitted when a local model's session is cleared for a new issue.
 */
export interface ClearedEvent {
  type: 'cleared';
  modelKey: string;
  reason: 'issue_done';
}

/**
 * Context event union for listeners.
 */
export type ContextEvent = CompactingEvent | ClearedEvent;

/**
 * Listener for context events.
 */
export type ContextEventListener = (event: ContextEvent) => void;

/**
 * Handoff note structure written to disk when compaction occurs.
 *
 * Provides continuity across session boundaries: the next session reads this
 * note and includes it in the initial context so the model can pick up where
 * it left off.
 */
export interface HandoffNote {
  /** ISO 8601 timestamp of when compaction occurred. */
  timestamp: string;
  /** The original issue or task being worked on. */
  goal: string;
  /** Files touched so far in this issue. */
  filesChanged: string[];
  /** What is working well and should not be changed. */
  whatWorks: string;
  /** Attempts that failed and why they failed; guidance on what to try next. */
  whatFailed: string;
  /** Explicit next step for the model to take immediately. */
  nextStep: string;
}

/**
 * Manager for context compaction and clearing.
 *
 * Tracks fullness of one local model's session. When it reaches
 * `compact_at`, emits a `compacting` event and calls the caller's handler
 * to generate and write a handoff note. When an issue is done, emits
 * `cleared` to signal that the next issue starts fresh.
 */
export class ContextManager {
  private listeners: ContextEventListener[] = [];

  constructor(
    private readonly modelKey: string,
    private readonly compactAt: number = 0.70,
  ) {
    if (compactAt <= 0 || compactAt > 1) {
      throw new Error(`compact_at must be in (0, 1], got ${compactAt}`);
    }
  }

  /** Register a listener for context events. */
  on(listener: ContextEventListener): void {
    this.listeners.push(listener);
  }

  /** Remove a listener. */
  off(listener: ContextEventListener): void {
    const idx = this.listeners.indexOf(listener);
    if (idx !== -1) {
      this.listeners.splice(idx, 1);
    }
  }

  /**
   * Check if fullness has reached the compaction threshold.
   * Emits `compacting` if so.
   */
  checkCompaction(fullness: number, totalTokens: number): boolean {
    if (fullness >= this.compactAt) {
      this.emit({
        type: 'compacting',
        modelKey: this.modelKey,
        fullness,
        totalTokens,
      });
      return true;
    }
    return false;
  }

  /**
   * Signal that an issue is done and the next one starts fresh.
   * Emits `cleared`.
   */
  clearForNewIssue(): void {
    this.emit({
      type: 'cleared',
      modelKey: this.modelKey,
      reason: 'issue_done',
    });
  }

  private emit(event: ContextEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Listeners that throw are silently ignored so one failure doesn't
        // break the handler chain.
      }
    }
  }
}

/**
 * Generate a handoff note by asking the model to summarize the current session.
 *
 * Called when context reaches the compaction threshold. Returns a note structure
 * with goal, files changed, what works, what failed, and next step.
 */
export async function generateHandoffNote(
  modelProvider: ModelProvider,
  modelKey: string,
  context: {
    issueGoal: string;
    currentDiff: string;
    filesChanged: string[];
  },
): Promise<HandoffNote> {
  const prompt = `You are helping an AI assistant manage context in a long-running session. The context window is now full and the session will restart with a handoff note.

Issue goal: ${context.issueGoal}

Files changed so far: ${context.filesChanged.length === 0 ? '(none yet)' : context.filesChanged.join(', ')}

Current diff summary: ${context.currentDiff}

Write a concise handoff note for the next session (JSON format with these exact fields):
{
  "timestamp": "ISO 8601 timestamp",
  "goal": "Restate the goal in one sentence",
  "filesChanged": ["list of changed files"],
  "whatWorks": "What progress has been made and what should not be changed",
  "whatFailed": "What approaches failed and why; guidance for what to try next",
  "nextStep": "The immediate next action to take, one sentence"
}

Return ONLY the JSON object, no other text.`;

  const response = await modelProvider.complete({
    caller: 'context',
    model: modelKey,
    messages: [{ role: 'user', content: prompt }],
  });

  const text = response.text.trim();
  // Extract JSON if wrapped in markdown code blocks
  const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/) || [null, text];
  const jsonText = jsonMatch[1] || text;

  const note = JSON.parse(jsonText) as HandoffNote;
  if (!note.timestamp || !note.goal || !note.filesChanged || !note.whatWorks || !note.whatFailed || !note.nextStep) {
    throw new Error('Model response missing required handoff note fields');
  }
  return note;
}

/**
 * Fresh session object returned when context compacts.
 *
 * Contains the system prompt and initial messages for a new session that
 * continues from the previous one via a handoff note.
 */
export interface FreshSession {
  systemPrompt: string;
  initialMessages: ProviderMessage[];
}

/**
 * Handle context compaction: ask model for note, write it, return fresh session.
 *
 * Called when a local model's context reaches the compaction threshold. Calls
 * the model for a handoff note, writes it to the worktree, and returns a fresh
 * session object pre-populated with the note so work can continue.
 */
export async function handleCompaction(
  modelProvider: ModelProvider,
  modelKey: string,
  worktreePath: string,
  systemPrompt: string,
  issueGoal: string,
  currentDiff: string,
  filesChanged: string[],
): Promise<FreshSession> {
  // Import here to avoid circular dependencies
  const { writeHandoffNote } = await import('./handoff.js');
  const { buildSessionPromptWithNote } = await import('./handoff.js');

  // Ask the model for a handoff note
  const note = await generateHandoffNote(modelProvider, modelKey, {
    issueGoal,
    currentDiff,
    filesChanged,
  });

  // Write the note to the worktree
  await writeHandoffNote(worktreePath, note);

  // Build the fresh session prompt with the note embedded
  const sessionPrompt = buildSessionPromptWithNote(systemPrompt, note);

  return {
    systemPrompt: sessionPrompt,
    initialMessages: [
      { role: 'user', content: `Issue: ${issueGoal}\n\nCurrent diff:\n${currentDiff}` },
    ],
  };
}
