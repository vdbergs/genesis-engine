import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // One run for the orchestrator and the client, so the two suites share the worker pool
    // instead of running one after the other.
    projects: [
      {
        test: {
          name: 'server',
          include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
          // Git and process integration tests spawn real processes; 5s is too tight on a busy Windows machine.
          testTimeout: 30_000,
        },
      },
      'client/vite.config.ts',
    ],
  },
});
