import { defineConfig, devices } from '@playwright/test';
import { availableParallelism } from 'node:os';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  workers: process.env.CI ? 2 : Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))),
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:4173',
    trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
  },
  projects: [
    ...(process.env.TEST_WEBKIT ? [{
      name: 'desktop-webkit',
      grep: /React previews, binds|React backup|React Access diagnostics/,
      use: { ...devices['Desktop Safari'] },
    }] : []),
    {
      name: 'desktop-chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'mobile-chromium',
      use: { ...devices['Pixel 7'] },
    },
    {
      name: 'desktop-firefox',
      grep: /React profile editor aligns|React previews, binds|React backup|React Access diagnostics|React Access renewal|React entry persists language and color scheme|React resource tabs|React settings tabs|React filter modes|React shared card sorting|React navigation collapses|React cards support/,
      use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } },
    },
  ],
});
