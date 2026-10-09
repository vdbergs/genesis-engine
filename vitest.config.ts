import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    // Git and process integration tests spawn real processes; 5s is too tight on a busy Windows machine.
    testTimeout: 120_000,
    // beforeEach/afterEach hooks of those tests run real git too.
    hookTimeout: 60_000,
    // CI runs sometimes hung after the tests (something left running); report what is
    // keeping the process alive, and give up on teardown instead of waiting forever.
    reporters: process.env.CI ? ['default', 'hanging-process'] : ['default'],
    teardownTimeout: 10_000,
    // One worker per core starves the machine when the real-git tests all run at once: they
    // time out, and vitest fails the run with "Timeout calling onTaskUpdate" even if every test passed.
    // 8 still hit it while other factory runs shared the machine, and so did 4 (#391).
    maxWorkers: 3,
  },
});
