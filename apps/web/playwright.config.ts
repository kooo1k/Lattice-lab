// End-to-end tests of the two demo flows (QA-02) against the API in fixture mode.
// `pnpm e2e` starts both servers when they are not already up: the fixture API on 8000 (from the repo root, with the
// repo's .venv) and `next dev` on 3000. Set E2E_BASE_URL to test a running deployment instead, and PW_CHANNEL=chrome
// to use the installed Chrome rather than Playwright's own Chromium.
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const root = path.join(__dirname, '../..');
const python = process.platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe') : path.join(root, '.venv', 'bin', 'python');
const external = !!process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './e2e',
  outputDir: './.qa/e2e-results',
  timeout: 180_000,
  expect: { timeout: 60_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    viewport: { width: 1440, height: 960 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    channel: process.env.PW_CHANNEL || undefined,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 960 } } }],
  webServer: external
    ? undefined
    : [
        {
          command: `"${python}" -m uvicorn app.main:app --app-dir services/api --port 8000`,
          cwd: root,
          env: {
            LATTICE_FIXTURES: '1',
            PYTHONPATH: ['contracts/python', 'services/quant', 'services/data', 'services/api'].join(path.delimiter),
          },
          url: 'http://127.0.0.1:8000/studies',
          reuseExistingServer: true,
          timeout: 120_000,
        },
        {
          command: 'pnpm dev',
          url: 'http://localhost:3000',
          reuseExistingServer: true,
          timeout: 180_000,
        },
      ],
});
