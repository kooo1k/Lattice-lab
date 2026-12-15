import { expect, test } from '@playwright/test';

const API = process.env.E2E_API_URL ?? 'http://localhost:8000';

test('open a saved study from the Blink preview, then rerun it through the API', async ({ page, context }) => {
  test.setTimeout(180_000);
  await context.addInitScript(() => {
    if (location.protocol.startsWith('http')) {
      localStorage.setItem('lattice.ledgerWorkspace', 'qa-f23');
      localStorage.setItem('lattice.theme', 'dark');
    }
  });
  await page.goto('/app/weekend');
  await expect(page.getByRole('region', { name: 'Answer' }).getByText(/^Tracks /)).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Share as Blink', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share as Blink' });
  const shared = page.waitForResponse((response) => new URL(response.url()).pathname === '/studies/share' && response.status() === 201);
  await dialog.getByRole('button', { name: 'Share this result' }).click();
  const shareResponse = await shared;
  const { id } = await shareResponse.json();
  const key = shareResponse.request().postDataJSON().params.reproducibilityKey as string;
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  await dialog.getByRole('link', { name: 'Open in Lattice' }).click();
  await expect(page).toHaveURL(new RegExp(`/study-results/${id}$`));

  const rerun = page.waitForResponse((response) => new URL(response.url()).pathname === '/studies/rerun' && response.status() === 200);
  await page.getByRole('button', { name: 'Re-run exactly' }).click();
  await expect(page).toHaveURL(new RegExp(`/rerun\\?key=${key}$`));
  const rerunResponse = await rerun;
  expect(rerunResponse.request().postDataJSON()).toEqual({ reproducibilityKey: key });
  const { rerunComparison } = await rerunResponse.json();
  expect(rerunComparison.outputs.length).toBeGreaterThan(0);
  const exact = rerunComparison.dataHashMatches && rerunComparison.codeVersionMatches &&
    rerunComparison.outputs.every((output: { matches: boolean }) => output.matches);
  const status = page.getByRole('status', { name: 'Reproduction status' });
  await expect(status.getByRole('heading', { name: exact ? 'Reproduced exactly' : 'Re-run differs' })).toBeVisible();
  if (!rerunComparison.dataHashMatches) await expect(status.getByText('Data hash changed.')).toBeVisible();
  if (!rerunComparison.codeVersionMatches) await expect(status.getByText('Code version changed.')).toBeVisible();
  await expect(page.locator('.result-card')).toBeVisible();
  if (process.env.E2E_RERUN_SCREENSHOT) {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: process.env.E2E_RERUN_SCREENSHOT, fullPage: true });
  }

  await page.close();
  await context.route(`${API}/**`, (route) => route.abort('aborted'));
  await context.route('**/recorded/index.json', (route) => route.fulfill({
    json: { snapshotAt: '2026-12-14T10:49:38Z', entries: {} },
  }));
  const offlinePage = await context.newPage();
  await offlinePage.goto(`/study-results/${id}`);
  await expect(offlinePage.getByText('Live engine offline', { exact: false })).toBeVisible();
  const button = offlinePage.getByRole('button', { name: 'Re-run exactly' });
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute('title', 'Needs the live engine');
  let replayFiles = 0;
  offlinePage.on('request', (request) => {
    if (/^\/recorded\/[0-9a-f]{64}\.json$/.test(new URL(request.url()).pathname)) replayFiles++;
  });
  await offlinePage.goto(`/rerun?key=${key}`);
  await expect(offlinePage.getByRole('heading', { name: 'Re-run exactly', exact: true })).toBeVisible();
  await expect(offlinePage.getByText('This needs the live engine, which is offline right now.', { exact: true }).last()).toBeVisible();
  await expect(offlinePage.locator('.result-card')).toHaveCount(0);
  expect(replayFiles).toBe(0);
});
