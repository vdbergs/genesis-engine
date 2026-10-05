import { defineConfig } from 'vitest/config';
import { integrationTests } from './vitest.config';

export default defineConfig({
  test: {
    include: integrationTests,
    testTimeout: 30_000,
  },
});
