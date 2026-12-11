import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  // Every temporary folder lives in one per-run folder, deleted when the run ends.
  globalSetup: './tests/e2e/global-setup.ts',
  timeout: 30_000,
  workers: 1,
  reporter: [['list']],
});
