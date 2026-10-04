import { describe, it, expect } from 'vitest';
import { ClaudeSessionSemaphore } from './claude-session-semaphore.js';

describe('ClaudeSessionSemaphore', () => {
  describe('acquire and release', () => {
    it('acquires a session below the cap', () => {
      const sem = new ClaudeSessionSemaphore(2);
      const result = sem.acquire();
      expect(result.success).toBe(true);
      expect(result.success && result.token).toBeDefined();
    });

    it('acquires multiple sessions up to the cap', () => {
      const sem = new ClaudeSessionSemaphore(3);
      const r1 = sem.acquire();
      const r2 = sem.acquire();
      const r3 = sem.acquire();

      expect(r1.success).toBe(true);
      expect(r2.success).toBe(true);
      expect(r3.success).toBe(true);
      expect(sem.getActiveSessions()).toBe(3);
    });

    it('denies acquire when at the cap', () => {
      const sem = new ClaudeSessionSemaphore(2);
      sem.acquire();
      sem.acquire();

      const result = sem.acquire();
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.reason).toBe('claude_sessions_full');
      }
    });

    it('releases a session and allows new acquisition', () => {
      const sem = new ClaudeSessionSemaphore(2);
      const r1 = sem.acquire();
      sem.acquire(); // acquire second slot

      if (r1.success) {
        sem.release(r1.token);
      }

      expect(sem.getActiveSessions()).toBe(1);
      const r3 = sem.acquire();
      expect(r3.success).toBe(true);
      expect(sem.getActiveSessions()).toBe(2);
    });

    it('tracks active sessions correctly', () => {
      const sem = new ClaudeSessionSemaphore(4);
      const tokens = [];

      for (let i = 0; i < 3; i++) {
        const r = sem.acquire();
        if (r.success) {
          tokens.push(r.token);
        }
      }

      expect(sem.getActiveSessions()).toBe(3);

      // Release two
      sem.release(tokens[0]);
      expect(sem.getActiveSessions()).toBe(2);

      sem.release(tokens[1]);
      expect(sem.getActiveSessions()).toBe(1);
    });

    it('allows new acquisitions after releases', () => {
      const sem = new ClaudeSessionSemaphore(2);

      for (let cycle = 0; cycle < 3; cycle++) {
        const r1 = sem.acquire();
        const r2 = sem.acquire();
        expect(r1.success).toBe(true);
        expect(r2.success).toBe(true);

        if (r1.success) sem.release(r1.token);
        if (r2.success) sem.release(r2.token);

        expect(sem.getActiveSessions()).toBe(0);
      }
    });
  });

  describe('boundary conditions', () => {
    it('handles cap of 1', () => {
      const sem = new ClaudeSessionSemaphore(1);
      const r1 = sem.acquire();
      expect(r1.success).toBe(true);
      expect(sem.getActiveSessions()).toBe(1);

      const r2 = sem.acquire();
      expect(r2.success).toBe(false);
    });

    it('handles large caps', () => {
      const sem = new ClaudeSessionSemaphore(1000);
      for (let i = 0; i < 500; i++) {
        const r = sem.acquire();
        expect(r.success).toBe(true);
      }
      expect(sem.getActiveSessions()).toBe(500);

      for (let i = 0; i < 500; i++) {
        expect(sem.canAcquire()).toBe(true);
        const r = sem.acquire();
        if (r.success) {
          expect(sem.getActiveSessions()).toBe(501 + i);
        }
      }
      expect(sem.getActiveSessions()).toBe(1000);
      expect(sem.canAcquire()).toBe(false);
    });

    it('rejects invalid cap values', () => {
      expect(() => new ClaudeSessionSemaphore(0)).toThrow();
      expect(() => new ClaudeSessionSemaphore(-5)).toThrow();
      expect(() => new ClaudeSessionSemaphore(NaN)).toThrow();
      expect(() => new ClaudeSessionSemaphore(Infinity)).toThrow();
    });
  });

  describe('error paths and cleanup', () => {
    it('release is idempotent', () => {
      const sem = new ClaudeSessionSemaphore(2);
      const r = sem.acquire();
      if (r.success) {
        sem.release(r.token);
        sem.release(r.token); // Release again
        expect(sem.getActiveSessions()).toBe(0);
      }
    });

    it('can release a token that was never acquired', () => {
      const sem = new ClaudeSessionSemaphore(2);
      // No error should be thrown
      expect(() => {
        sem.release('fake-token');
      }).not.toThrow();
      expect(sem.getActiveSessions()).toBe(0);
    });

    it('simulates error recovery: acquire, fail, release, retry', () => {
      const sem = new ClaudeSessionSemaphore(1);
      const r1 = sem.acquire();
      expect(r1.success).toBe(true);

      // Simulate an error path: we acquired but failed to complete
      if (r1.success) {
        // Even on error, we must release
        sem.release(r1.token);
      }

      // Now we can acquire again
      const r2 = sem.acquire();
      expect(r2.success).toBe(true);
    });

    it('handles interleaved acquire/release/acquire sequences', () => {
      const sem = new ClaudeSessionSemaphore(2);

      // Acquire 2 sessions
      const r1 = sem.acquire();
      const r2 = sem.acquire();
      expect(sem.getActiveSessions()).toBe(2);

      // Try to acquire a 3rd (should fail)
      const r3 = sem.acquire();
      expect(r3.success).toBe(false);

      // Release one
      if (r1.success) {
        sem.release(r1.token);
      }
      expect(sem.getActiveSessions()).toBe(1);

      // Now acquire again (should succeed)
      const r4 = sem.acquire();
      expect(r4.success).toBe(true);
      expect(sem.getActiveSessions()).toBe(2);

      // Release both
      if (r2.success) {
        sem.release(r2.token);
      }
      if (r4.success) {
        sem.release(r4.token);
      }
      expect(sem.getActiveSessions()).toBe(0);
    });
  });

  describe('query and diagnostics', () => {
    it('reports max sessions', () => {
      const sem = new ClaudeSessionSemaphore(5);
      expect(sem.getMaxSessions()).toBe(5);
    });

    it('reports active sessions', () => {
      const sem = new ClaudeSessionSemaphore(3);
      expect(sem.getActiveSessions()).toBe(0);

      const r1 = sem.acquire();
      sem.acquire(); // acquire second slot
      expect(sem.getActiveSessions()).toBe(2);

      if (r1.success) {
        sem.release(r1.token);
      }
      expect(sem.getActiveSessions()).toBe(1);
    });

    it('reports canAcquire status', () => {
      const sem = new ClaudeSessionSemaphore(2);
      expect(sem.canAcquire()).toBe(true);

      const r1 = sem.acquire();
      expect(sem.canAcquire()).toBe(true);

      sem.acquire(); // acquire second slot
      expect(sem.canAcquire()).toBe(false);

      if (r1.success) {
        sem.release(r1.token);
      }
      expect(sem.canAcquire()).toBe(true);
    });

    it('generates unique tokens', () => {
      const sem = new ClaudeSessionSemaphore(5);
      const tokens = [];

      for (let i = 0; i < 5; i++) {
        const r = sem.acquire();
        if (r.success) {
          tokens.push(r.token);
        }
      }

      // All tokens should be unique
      const unique = new Set(tokens);
      expect(unique.size).toBe(5);
    });
  });

  describe('stress and concurrent patterns', () => {
    it('handles rapid acquire/release cycles', () => {
      const sem = new ClaudeSessionSemaphore(10);

      for (let cycle = 0; cycle < 100; cycle++) {
        const results = [];
        for (let i = 0; i < 10; i++) {
          const r = sem.acquire();
          results.push(r);
        }

        expect(sem.getActiveSessions()).toBe(10);

        results.forEach((r) => {
          if (r.success) {
            sem.release(r.token);
          }
        });

        expect(sem.getActiveSessions()).toBe(0);
      }
    });

    it('maintains cap after many operations', () => {
      const sem = new ClaudeSessionSemaphore(5);

      // Acquire up to cap
      const tokens = [];
      for (let i = 0; i < 5; i++) {
        const r = sem.acquire();
        if (r.success) {
          tokens.push(r.token);
        }
      }
      expect(sem.getActiveSessions()).toBe(5);

      // Try to exceed cap multiple times
      for (let i = 0; i < 20; i++) {
        const r = sem.acquire();
        expect(r.success).toBe(false);
      }
      expect(sem.getActiveSessions()).toBe(5);

      // Release and verify still at cap
      sem.release(tokens[0]);
      expect(sem.getActiveSessions()).toBe(4);
      const r = sem.acquire();
      expect(r.success).toBe(true);
      expect(sem.getActiveSessions()).toBe(5);
    });
  });
});
