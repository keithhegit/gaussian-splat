import { defineConfig } from '@playwright/test';

// Pure unit tests (no browser, no dev server): catalog, query params, device profile, XR detection.
export default defineConfig({
  testDir: './tests/unit',
  outputDir: './test-results/unit',
  reporter: [['list']],
  fullyParallel: true,
});
