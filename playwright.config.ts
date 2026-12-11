import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:5192', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'tablet', use: { ...devices['iPad (gen 7)'], browserName: 'chromium' }, testMatch: /responsive/ },
  ],
  // E2E chạy trên cổng riêng (API 3102, web 5192), không đụng server dev đang chạy, và nới rate limit
  // đăng nhập/đăng ký vì các kịch bản tạo nhiều tài khoản trong vài giây.
  webServer: [
    {
      command: 'npm run build -w apps/api && npm run start -w apps/api',
      url: 'http://localhost:3102/api/health',
      env: { PORT: '3102', WEB_ORIGIN: 'http://localhost:5192', THROTTLE_AUTH_LIMIT: '1000', THROTTLE_DEFAULT_LIMIT: '10000' },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run dev -w apps/web',
      url: 'http://localhost:5192',
      env: { WEB_PORT: '5192', API_URL: 'http://localhost:3102' },
      reuseExistingServer: false,
    },
  ],
});
