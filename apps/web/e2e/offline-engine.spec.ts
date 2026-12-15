import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { canReplayRequest, recordingKey, type RecordingIndex } from '../src/lib/recordings';

const API = process.env.E2E_API_URL ?? 'http://localhost:8000';

test('replays a local snapshot as one source, then recovers to the live engine', async ({ context, page }) => {
  test.setTimeout(180_000);
  const index: RecordingIndex = { snapshotAt: '', entries: {} };
  const recordings = new Map<string, Buffer>();
  let down = false;
  let healthChecks = 0;
  let offlineLiveCalls = 0;
  let indexReads = 0;
  const errors: string[] = [];
  const folder = process.env.E2E_RECORDINGS_DIR;
  const watchErrors = (view: Page) => {
    view.on('pageerror', (error) => errors.push(error.message));
    view.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
  };
  watchErrors(page);
  await context.route(`${API}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/health') healthChecks += 1;
    if (down) {
      offlineLiveCalls += 1;
      await route.abort('aborted');
      return;
    }
    const res = await route.fetch({ timeout: 30_000 });
    const init = { method: req.method(), body: req.postData() };
    if (res.ok() && req.method() !== 'OPTIONS' && canReplayRequest(req.url(), init)) {
      const body = await res.body();
      const key = await recordingKey(req.url(), init);
      index.entries[key] = { method: req.method(), path: url.pathname, status: res.status() };
      recordings.set(key, body);
      if (url.pathname === '/health') index.snapshotAt = JSON.parse(body.toString('utf8')).snapshotAt;
    }
    await route.fulfill({ response: res });
  });
  await context.route('**/recorded/*.json', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    if (name === 'index.json') {
      indexReads += 1;
      await route.fulfill({ json: index });
      return;
    }
    const body = recordings.get(name.slice(0, -5));
    await route.fulfill({ status: body ? 200 : 404, contentType: 'application/json', body });
  });

  await test.step('capture exact local API responses', async () => {
    await page.goto('/app/macro');
    await expect(page.getByRole('group', { name: 'Volatility regimes' })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole('region', { name: 'Cross-asset links to real yields' }).locator('tbody tr').first()).toBeVisible();
    await expect(page.getByText('Live engine offline', { exact: false })).toHaveCount(0);
    expect(index.snapshotAt).toBeTruthy();
    if (folder) {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'index.json'), JSON.stringify(index));
      await Promise.all(Array.from(recordings, ([key, body]) => writeFile(join(folder, `${key}.json`), body)));
    }
  });

  const recorded = await page.locator('.macro-page .mr-table tbody').innerText();
  await page.close();
  const offlinePage = await context.newPage();
  watchErrors(offlinePage);
  await offlinePage.emulateMedia({ colorScheme: 'dark' });
  expect(indexReads).toBe(0);
  await test.step('use recordings with no outgoing requests once offline', async () => {
    down = true;
    await offlinePage.clock.install({ time: new Date('2026-12-22T12:00:00Z') });
    await offlinePage.goto('/app/macro');
    await expect(offlinePage.getByText('Live engine offline — showing results recorded', { exact: false })).toBeVisible();
    await expect(offlinePage.locator('.macro-page .mr-table tbody')).toHaveText(recorded, { timeout: 30_000, useInnerText: true });
    await expect(offlinePage.getByRole('group', { name: 'Volatility regimes' })).toBeVisible();
    await expect(offlinePage.getByRole('button', { name: 'Connect wallet' })).toBeDisabled();
    await expect(offlinePage.getByRole('button', { name: 'Connect wallet' })).toHaveAttribute('title', 'Needs the live engine');
    expect(indexReads).toBe(1);
    if (folder) await offlinePage.screenshot({ path: join(folder, '..', 'F25-macro-offline.png'), fullPage: true });
    const requestsOnFailure = offlineLiveCalls;
    await offlinePage.clock.fastForward(30_000);
    expect(offlineLiveCalls).toBe(requestsOnFailure);
  });

  await test.step('health recheck restores the live page', async () => {
    down = false;
    const previous = healthChecks;
    await offlinePage.clock.fastForward(35_000);
    await expect(offlinePage.getByText('Live engine offline', { exact: false })).toHaveCount(0, { timeout: 60_000 });
    await expect(offlinePage.getByRole('group', { name: 'Volatility regimes' })).toBeVisible();
    await expect(offlinePage.getByRole('button', { name: 'Connect wallet' })).toBeEnabled();
    expect(healthChecks).toBeGreaterThan(previous);
    expect(indexReads).toBe(1);
  });
  expect(errors).toEqual([]);
});
