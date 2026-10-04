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
