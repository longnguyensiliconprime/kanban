import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:5191', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'tablet', use: { ...devices['iPad (gen 7)'], browserName: 'chromium' }, testMatch: /responsive/ },
  ],
  webServer: [
    {
      command: 'npm run build -w apps/api && npm run start -w apps/api',
      url: 'http://localhost:3101/api/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    { command: 'npm run dev -w apps/web', url: 'http://localhost:5191', reuseExistingServer: !process.env.CI },
  ],
});
