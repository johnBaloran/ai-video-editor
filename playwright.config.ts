import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  // Every temporary folder lives in one per-run folder, deleted when the run ends.
  globalSetup: './tests/e2e/global-setup.ts',
  // Each test normally takes 2–6 s; the margin absorbs a busy machine without hiding a hang.
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
});
