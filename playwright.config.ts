import { defineConfig, devices } from '@playwright/test';

// Uncommon port on purpose: a stale/foreign server on a popular port (4173 = vite preview) must not be mistaken for ours.
const PORT = 4399;

// Playwright's 'iPhone 13' descriptor still ships an iOS 15 user agent. gaussian-splats-3d keys iOS-specific
// behaviour (SIMD / shared-memory sorter builds) off the iOS version in the UA, and its legacy (< 16.4) sorter
// build does not work in Chromium (the splat never finishes building). Use a current iOS 17 UA so the emulation
// matches phones people actually have. Real Safari is NOT covered by these tests (see MOBILE.md).
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

// The iPhone/Pixel descriptors give us the right viewport, DPR, touch, mobile UA and `isMobile`.
// Only Chromium is installed in CI (`npx playwright install chromium`), so the iPhone descriptor
// (WebKit by default) is forced onto Chromium: this tests our touch/layout code, NOT Safari itself.
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    launchOptions: {
      // Software WebGL2 so the splat renderer works on machines/CI runners without a GPU.
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    },
  },
  projects: [
    {
      name: 'iphone-13',
      testMatch: /e2e\/.*\.spec\.ts/,
      use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium', userAgent: IPHONE_UA },
    },
    {
      name: 'pixel-7',
      testMatch: /e2e\/.*\.spec\.ts/,
      use: { ...devices['Pixel 7'] },
    },
  ],
  webServer: {
    // Build the production bundle, then serve dist/ (with _redirects emulation).
    command: `npm run build && node tests/serve-dist.mjs ${PORT}`,
    url: `http://127.0.0.1:${PORT}/mobile.html`,
    // Never silently reuse whatever is already listening: fail loudly if the port is taken.
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
