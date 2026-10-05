import { defineConfig } from 'vitest/config';

export const integrationTests = [
  'src/git/worktrees.test.ts',
  'src/references/pr.test.ts',
  'src/references/pr-race.test.ts',
];

export default defineConfig({
  test: {
    // The client suite runs in the same process so `npm test` is one parallel run.
    projects: [
      {
        test: {
          name: 'root',
          include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
          // Real-git suites take 15-20s each; `npm run test:integration` runs them.
          exclude: ['**/node_modules/**', ...integrationTests],
          // Git and process integration tests spawn real processes; 5s is too tight on a busy Windows machine.
          testTimeout: 30_000,
        },
      },
      'client',
    ],
  },
});
