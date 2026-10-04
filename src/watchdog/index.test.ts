import { describe, expect, it, vi, afterEach } from 'vitest';
import { FakeProvider, createFakeResponse } from '../providers/index.js';
import {
  checkStuck,
  WATCHDOG_CONFIG_DEFAULTS,
  type SessionSummary,
  type WatchdogConfig,
} from './index.js';

describe('watchdog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('checkStuck', () => {
    describe('cheap checks: repeated command', () => {
      it('detects same failing command 3+ times in a row', async () => {
        const summary: SessionSummary = {
          turnNumber: 5,
          turns: [
            { failedCommand: 'npm test', errorLine: 'Error: test failed' },
            { failedCommand: 'npm test', errorLine: 'Error: test failed' },
            { failedCommand: 'npm test', errorLine: 'Error: test failed' },
          ],
        };

        const result = await checkStuck(summary);

        expect(result.stuck).toBe(true);
        expect(result.reason).toBe('same_command_repeated');
        expect(result.confidence).toBe(1.0);
        expect(result.recommendation).toBe('escalate');
      });

      it('ignores command repeated less than 3 times', async () => {
        const summary: SessionSummary = {
          turnNumber: 5,
          turns: [
            { failedCommand: 'npm test', errorLine: 'Error: test failed' },
            { failedCommand: 'npm test', errorLine: 'Error: test failed' },
          ],
        };

        const result = await checkStuck(summary);

        expect(result.stuck).toBe(false);
      });

      it('resets count when command changes', async () => {
        const summary: SessionSummary = {
          turnNumber: 6,
          turns: [
            { failedCommand: 'npm test', errorLine: 'Error A', filesChanged: ['src/index.ts'] },
            { failedCommand: 'npm test', errorLine: 'Error B', filesChanged: ['src/index.ts'] },
            { failedCommand: 'git push', errorLine: 'Error C', filesChanged: ['src/index.ts'] },
            { failedCommand: 'git push', errorLine: 'Error D', filesChanged: ['src/index.ts'] },
            { failedCommand: 'npm test', errorLine: 'Error E', filesChanged: ['src/index.ts'] },
            { failedCommand: 'npm test', errorLine: 'Error F', filesChanged: ['src/index.ts'] },
          ],
        };

        const result = await checkStuck(summary);

        expect(result.stuck).toBe(false);
      });

      it('breaks on first successful turn (no failedCommand)', async () => {
        const summary: SessionSummary = {
          turnNumber: 5,
          turns: [
            { failedCommand: 'npm test', errorLine: 'Error A', filesChanged: ['src/index.ts'] },
            { failedCommand: 'npm test', errorLine: 'Error B', filesChanged: ['src/index.ts'] },
            { failedCommand: 'npm test', errorLine: 'Error C', filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { failedCommand: 'npm test', errorLine: 'Error D', filesChanged: ['src/index.ts'] },
          ],
        };

        const result = await checkStuck(summary);

        expect(result.stuck).toBe(false);
      });
    });

    describe('cheap checks: no file changes', () => {
      it('detects no file changes over K turns', async () => {
        const config: WatchdogConfig = { no_change_threshold: 3 };
        const summary: SessionSummary = {
          turnNumber: 10,
          turns: [
            { errorLine: 'Something went wrong' },
            { errorLine: 'Still wrong' },
            { errorLine: 'Still wrong' },
          ],
        };

        const result = await checkStuck(summary, undefined, config);

        expect(result.stuck).toBe(true);
        expect(result.reason).toBe('no_file_changes');
        expect(result.confidence).toBe(1.0);
      });

      it('ignores when files were changed recently', async () => {
        const config: WatchdogConfig = { no_change_threshold: 3 };
        const summary: SessionSummary = {
          turnNumber: 10,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { errorLine: 'Error' },
            { errorLine: 'Error' },
          ],
        };

        const result = await checkStuck(summary, undefined, config);

        expect(result.stuck).toBe(false);
      });

      it('uses default threshold if not specified', async () => {
        const defaultThreshold = WATCHDOG_CONFIG_DEFAULTS.no_change_threshold;
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: Array(defaultThreshold)
            .fill(null)
            .map((_, i) => ({ errorLine: `Error ${i}` })),
        };

        const result = await checkStuck(summary);

        expect(result.stuck).toBe(true);
        expect(result.reason).toBe('no_file_changes');
      });

      it('requires full threshold before flagging', async () => {
        const config: WatchdogConfig = { no_change_threshold: 3 };
        const summary: SessionSummary = {
          turnNumber: 10,
          turns: [{ errorLine: 'Error A' }, { errorLine: 'Error B' }],
        };

        const result = await checkStuck(summary, undefined, config);

        expect(result.stuck).toBe(false);
      });
    });

    describe('cheap checks: repeated error', () => {
      it('detects same error repeated N+ times', async () => {
        const config: WatchdogConfig = { error_repeat_threshold: 3, no_change_threshold: 10 };
        const summary: SessionSummary = {
          turnNumber: 10,
          turns: [
            { errorLine: 'ENOENT: no such file or directory' },
            { errorLine: 'Other error' },
            { errorLine: 'ENOENT: no such file or directory' },
            { errorLine: 'Another error' },
            { errorLine: 'ENOENT: no such file or directory' },
          ],
        };

        const result = await checkStuck(summary, undefined, config);

        expect(result.stuck).toBe(true);
        expect(result.reason).toBe('same_error_repeated');
        expect(result.confidence).toBe(1.0);
      });

      it('ignores when errors appear less than threshold times', async () => {
        const config: WatchdogConfig = { error_repeat_threshold: 3 };
        const summary: SessionSummary = {
          turnNumber: 10,
          turns: [
            { errorLine: 'Error A' },
            { errorLine: 'Error B' },
            { errorLine: 'Error A' },
          ],
        };

        const result = await checkStuck(summary, undefined, config);

        expect(result.stuck).toBe(false);
      });

      it('ignores when there are no error lines', async () => {
        const summary: SessionSummary = {
          turnNumber: 10,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
          ],
        };

        const result = await checkStuck(summary);

        expect(result.stuck).toBe(false);
      });
    });

    describe('rule priority: first match wins', () => {
      it('returns repeated command before no_file_changes', async () => {
        const config: WatchdogConfig = {
          no_change_threshold: 2,
          error_repeat_threshold: 10,
        };
        const summary: SessionSummary = {
          turnNumber: 5,
          turns: [
            { failedCommand: 'npm test', errorLine: 'Error' },
            { failedCommand: 'npm test', errorLine: 'Error' },
            { failedCommand: 'npm test', errorLine: 'Error' },
          ],
        };

        const result = await checkStuck(summary, undefined, config);

        expect(result.reason).toBe('same_command_repeated');
      });

      it('returns no_file_changes before repeated_error', async () => {
        const config: WatchdogConfig = {
          no_change_threshold: 2,
          error_repeat_threshold: 10,
        };
        const summary: SessionSummary = {
          turnNumber: 5,
          turns: [
            { errorLine: 'Same error' },
            { errorLine: 'Same error' },
          ],
        };

        const result = await checkStuck(summary, undefined, config);

        expect(result.reason).toBe('no_file_changes');
      });
    });

    describe('model call when no rule fires', () => {
      it('calls model when cheap checks pass and provider is given', async () => {
        const fake = new FakeProvider([createFakeResponse({ text: 'stuck' })]);
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
          ],
        };

        await checkStuck(summary, fake);

        expect(fake.requests).toHaveLength(1);
        expect(fake.requests[0].model).toBe('chores');
        expect(fake.requests[0].prompt).toContain('stuck');
      });

      it('returns model_assessment reason when model says stuck', async () => {
        const fake = new FakeProvider([createFakeResponse({ text: 'stuck' })]);
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
          ],
        };

        const result = await checkStuck(summary, fake);

        expect(result.stuck).toBe(true);
        expect(result.reason).toBe('model_assessment');
        expect(result.confidence).toBe(0.6);
        expect(result.recommendation).toBe('nudge');
      });

      it('returns not stuck when model says not stuck', async () => {
        const fake = new FakeProvider([createFakeResponse({ text: 'not stuck' })]);
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
          ],
        };

        const result = await checkStuck(summary, fake);

        expect(result.stuck).toBe(false);
        expect(result.recommendation).toBe('continue');
      });

      it('handles unparseable model output gracefully', async () => {
        const fake = new FakeProvider([createFakeResponse({ text: 'maybe stuck?' })]);
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
          ],
        };

        const result = await checkStuck(summary, fake);

        expect(result.stuck).toBe(false);
        expect(result.recommendation).toBe('continue');
      });

      it('logs unparseable model output', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fake = new FakeProvider([createFakeResponse({ text: 'maybe stuck?' })]);
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
          ],
        };

        await checkStuck(summary, fake);

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('watchdog: unparseable model response'),
        );
      });

      it('handles model provider errors gracefully', async () => {
        const fake = new FakeProvider([new Error('Provider unavailable')]);
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
          ],
        };

        const result = await checkStuck(summary, fake);

        expect(result.stuck).toBe(false);
        expect(result.recommendation).toBe('continue');
      });

      it('logs model provider errors', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fake = new FakeProvider([new Error('Provider unavailable')]);
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: [
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
            { filesChanged: ['src/index.ts'] },
          ],
        };

        await checkStuck(summary, fake);

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('watchdog: model provider error'),
        );
      });
    });

    describe('no model call when no provider', () => {
      it('returns not stuck and does not call model', async () => {
        const summary: SessionSummary = {
          turnNumber: 20,
          turns: [{ filesChanged: ['src/index.ts'] }, { filesChanged: ['src/index.ts'] }],
        };

        const result = await checkStuck(summary, undefined);

        expect(result.stuck).toBe(false);
        expect(result.recommendation).toBe('continue');
        expect(result.confidence).toBe(1.0);
      });
    });

    describe('empty session summary', () => {
      it('returns not stuck for empty turns', async () => {
        const summary: SessionSummary = {
          turnNumber: 0,
          turns: [],
        };

        const result = await checkStuck(summary);

        expect(result.stuck).toBe(false);
        expect(result.recommendation).toBe('continue');
      });
    });

    describe('config defaults', () => {
      it('has sensible defaults', () => {
        expect(WATCHDOG_CONFIG_DEFAULTS).toEqual({
          summary_window: 10,
          no_change_threshold: 5,
          error_repeat_threshold: 3,
          check_after_turn: 5,
          check_interval: 10,
        });
      });

      it('merges custom config with defaults', async () => {
        const config: WatchdogConfig = { no_change_threshold: 2 };
        const summary: SessionSummary = {
          turnNumber: 10,
          turns: [{ errorLine: 'Error' }, { errorLine: 'Error' }],
        };

        const result = await checkStuck(summary, undefined, config);

        expect(result.stuck).toBe(true);
      });
    });

    describe('model request content', () => {
      it('includes recent turns in the model prompt', async () => {
        const fake = new FakeProvider([createFakeResponse({ text: 'not stuck' })]);
        const summary: SessionSummary = {
          turnNumber: 10,
          turns: [
            { failedCommand: 'git push', errorLine: 'Network error' },
            { filesChanged: ['src/file1.ts', 'src/file2.ts'] },
            { errorLine: 'Compilation error' },
          ],
        };

        await checkStuck(summary, fake);

        const request = fake.requests[0];
        expect(request.prompt).toContain('git push');
        expect(request.prompt).toContain('src/file1.ts');
        expect(request.prompt).toContain('Compilation error');
        expect(request.prompt).toContain('stuck');
      });

      it('limits model assessment to last 5 turns', async () => {
        const fake = new FakeProvider([createFakeResponse({ text: 'not stuck' })]);
        const turns = Array.from({ length: 20 }, (_, i) => ({
          errorLine: `Error in turn ${i}`,
          filesChanged: ['src/file.ts'],
        }));
        const summary: SessionSummary = {
          turnNumber: 20,
          turns,
        };

        await checkStuck(summary, fake);

        const request = fake.requests[0];
        expect(request.prompt).toContain('Error in turn 15');
        expect(request.prompt).not.toContain('Error in turn 0');
      });
    });
  });
});
