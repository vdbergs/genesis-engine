import { defineConfig, devices } from '@playwright/test';

/**
 * One port per checkout: Genesis runs several issues at once, each in its own worktree,
 * and a shared port let one worktree's tests run against another's dev server.
 */
function portFor(dir: string): number {
  let hash = 0;
  for (const ch of dir.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return 5300 + (hash % 600);
}

/**
 * Chromium draws on the graphics card. Headless Chromium falls back to software drawing
 * (SwiftShader), which took 5-7 CPU cores per browser test run on 2026-10-09 and slowed every check.
 */
const GPU_ARGS = ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'];

const port = Number(process.env.E2E_PORT) || portFor(process.cwd());
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: { baseURL },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { args: GPU_ARGS } }, testIgnore: /phone\.spec\.ts/ },
    // The owner's iPhone: touch, 390x844, Safari's engine. Runs the phone flows.
    { name: 'webkit-iphone', use: { ...devices['iPhone 14'] }, testMatch: /phone\.spec\.ts/ },
  ],
  webServer: {
    command: 'npm run dev',
    url: baseURL,
    env: { PORT: String(port) },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
