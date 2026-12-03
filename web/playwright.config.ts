import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    channel: 'chromium',
    viewport: { width: 1440, height: 900 },
  },
  webServer: [
    {
      command: 'go run .',
      cwd: '../server',
      // One address runs every test, so the per-address limits are lifted here; the limiter has its own Go tests.
      env: { RATE_PER_MIN: '1000000', RATE_BURST: '1000000', SHARES_PER_HOUR: '100000' },
      url: 'http://127.0.0.1:8080/healthz',
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: 'npm run dev -- --port 5173 --host 127.0.0.1',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
