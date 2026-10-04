/**
 * Typed reason an acquire attempt failed (concurrent session limit reached).
 */
export type SessionLimitReason = 'claude_sessions_full';

/**
 * Result of an acquire attempt: a token on success, or a typed reason on failure.
 */
export type AcquireResult = { success: true; token: string } | { success: false; reason: SessionLimitReason };

/**
 * ClaudeSessionSemaphore manages the global limit on concurrent Claude sessions.
 *
 * Clients call acquire() to claim a session slot. On success, they get a token
 * and must call release(token) when done, even if an error occurs. acquire()
 * returns "busy" (success: false) when at the cap, never blocks or throws.
 */
export class ClaudeSessionSemaphore {
  private max: number;
  private active: Set<string>;
  private nextTokenId: number;

  constructor(maxConcurrent: number) {
    if (!Number.isFinite(maxConcurrent) || maxConcurrent < 1) {
      throw new Error('maxConcurrent must be a positive integer');
    }
    this.max = maxConcurrent;
    this.active = new Set();
    this.nextTokenId = 0;
  }

  /**
   * Acquire a session slot. On success, returns a token that must be released later.
   * On failure (at cap), returns a typed reason.
   */
  acquire(): AcquireResult {
    if (this.active.size >= this.max) {
      return { success: false, reason: 'claude_sessions_full' };
    }

    const token = `claude-session-${this.nextTokenId++}`;
    this.active.add(token);
    return { success: true, token };
  }

  /**
   * Release a previously-acquired session slot.
   * Safe to call even if the token is not in the active set (idempotent).
   */
  release(token: string): void {
    this.active.delete(token);
  }

  /**
   * Get the current number of active sessions (for testing and diagnostics).
   */
  getActiveSessions(): number {
    return this.active.size;
  }

  /**
   * Get the maximum allowed concurrent sessions.
   */
  getMaxSessions(): number {
    return this.max;
  }

  /**
   * Check if a session can be acquired (true if below cap).
   */
  canAcquire(): boolean {
    return this.active.size < this.max;
  }
}
