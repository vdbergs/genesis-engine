import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    // Git and process integration tests spawn real processes; 5s is too tight on a busy Windows machine.
    testTimeout: 30_000,
  },
});
