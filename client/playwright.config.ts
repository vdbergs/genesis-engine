import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT) || 5199;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: { baseURL },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /phone\.spec\.ts/ },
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
