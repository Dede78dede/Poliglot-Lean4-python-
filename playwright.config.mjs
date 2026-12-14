// Playwright configuration for External W4 Two-Browser Collaboration E2E
export default {
  testDir: './e2e',
  testMatch: /.*\.spec\.mjs/,
  timeout: 60_000,
  retries: 0,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: process.env.POLYGLOT_E2E_URL || 'http://127.0.0.1:3000',
    headless: true,
    trace: 'retain-on-failure',
  },
};
