import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

const offlineApi = process.env.E2E_OFFLINE_API_URL;

const pages = [
  ['/', '.lp-hook-evidence .lp-shot-frame img'],
  ['/app/weekend', '.mw-answer'],
  ['/app/macro', '.mr-table tbody tr'],
  ['/app/onchain', '.tc-body'],
  ['/app/regime-map', '[data-testid="significance-note"]'],
  ['/backtest', '.bt-strip'],
  ['/lab', '.leadlag-plot svg'],
  ['/ledger', '.empty-v4'],
  ['/sources', '[aria-label="Sources"] tbody tr'],
] as const;

test.describe('shipped recordings', () => {
  test.skip(!offlineApi, 'Set E2E_OFFLINE_API_URL and use a web build pointing at that unreachable address.');

  for (const [path, result] of pages) {
    test(`first load of ${path}`, async ({ page, context }, info) => {
      const origin = new URL(offlineApi!).origin;
      const served = new Set<string>();
      let recordedResponses = 0;
      const failed = new Set<string>();
      const errors: string[] = [];
      const networkErrors: string[] = [];
      await context.addInitScript(() => {
        // Observe the canonical input even when a key is missing. Leave hashing and network requests untouched.
        const requests: string[] = [];
        Object.assign(window, { recordingAudit: requests });
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        crypto.subtle.digest = (algorithm, data) => {
          const text = new TextDecoder().decode(data);
          if (text.includes('"method":') && text.includes('"path":')) requests.push(text);
          return digest(algorithm, data);
        };
      });
      page.on('response', (response) => {
        const key = new URL(response.url()).pathname.match(/^\/recorded\/([0-9a-f]{64})\.json$/)?.[1];
        if (key && response.ok()) {
          served.add(key);
          recordedResponses++;
        }
      });
      page.on('requestfailed', (request) => {
        const url = new URL(request.url());
        if (url.origin === origin) failed.add(url.pathname);
      });
      page.on('console', (message) => {
        if (message.type() !== 'error') return;
        const location = message.location().url;
        if (location.startsWith(origin + '/') && /^Failed to load resource: net::ERR_/.test(message.text())) {
          networkErrors.push(message.text());
        } else {
          errors.push(message.text());
        }
      });
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page.getByText('Live engine offline — showing results recorded from the 14 Dec 2026 snapshot.')).toBeVisible();
      await expect(page.getByText('Snapshot · 14 Dec 2026, 10:49 UTC', { exact: true }).first()).toBeVisible();
      await expect(page.locator(result).first()).toBeVisible({ timeout: 90_000 });
      await page.waitForLoadState('networkidle');
      const readRequests = async () => {
        const requests = await page.evaluate(() => (window as unknown as { recordingAudit: string[] }).recordingAudit);
        return new Map(requests.map((request) => [createHash('sha256').update(request).digest('hex'), request]));
      };
      // SSR can render the verdict and the offline banner before the health replay finishes.
      await expect.poll(async () => {
        const requests = await readRequests();
        return requests.size ? [...requests.keys()].filter((key) => !served.has(key)) : ['Waiting for a recording request'];
      }).toEqual([]);
      const requests = await readRequests();
      const missing = [...requests].filter(([key]) => !served.has(key));
      const audit = { path, requested: requests.size, served: served.size, recordedResponses, keys: [...requests.keys()], missing, failed: [...failed], errors, networkErrors };
      await info.attach('recording-coverage', { body: JSON.stringify(audit, null, 2), contentType: 'application/json' });
      console.log(JSON.stringify({ path, requested: audit.requested, served: audit.served, recordedResponses, networkErrors: networkErrors.length, errors }));
      expect(failed.size).toBeGreaterThan(0);
      expect(requests.size).toBeGreaterThan(0);
      expect(missing).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
});
