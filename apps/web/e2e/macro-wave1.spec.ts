// Wave 1 on the Macro workspace: the moves around releases (a card per type, linked from the markers), the
// stationarity table in Diagnostics, the assumption warning line on the model, and the volatility cards.
// The warning is the API's own structure, added to the model's response here because the recorded data raise none.
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('lattice.ledgerWorkspace', 'qa'));
});

test('macro workspace shows releases, stationarity, warnings and volatility', async ({ page }) => {
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/studies/run', async (route) => {
    const body = route.request().postDataJSON() as { studyId?: string };
    if (body?.studyId !== 'model_fit') return route.continue();
    const res = await route.fetch();
    const json = await res.json();
    json.params = {
      ...json.params,
      assumptionWarnings: JSON.stringify([
        { code: 'non_stationary_input', fit: 'Reported regression', series: 'reserves', n: 300, pAdf: 0.41, pKpss: 0.01, message: 'This series shows changes in its level or spread over time.' },
      ]),
    };
    await route.fulfill({ response: res, json });
  });

  await page.goto('/app/macro');
  const releases = page.getByRole('region', { name: 'Moves around releases' });
  await expect(releases.getByRole('article', { name: 'CPI releases' })).toBeVisible({ timeout: 240_000 });
  await expect(releases.getByRole('article', { name: 'FOMC releases' })).toBeVisible();
  await expect(releases.getByRole('article', { name: 'Payrolls releases' })).toBeVisible();

  await expect(page.getByRole('list', { name: 'Assumption warnings' }).first()).toContainText('Bank reserves at the Fed drifts');

  // A release marker scrolls to its type's card and highlights it.
  await page.locator('.mw-time .ev-mark.ev-cpi').first().dispatchEvent('click');
  await expect(releases.locator('.ev-card.ev-cpi.flash')).toBeVisible();

  const st = page.locator('.st-table');
  await st.scrollIntoViewIfNeeded();
  await expect(st.locator('tbody tr')).toHaveCount(8, { timeout: 120_000 });
  await expect(st).toContainText('daily change');

  await page.getByRole('tab', { name: 'Volatility' }).click();
  await expect(page.getByRole('region', { name: 'Realized volatility' }).getByText('Close to close')).toBeVisible({ timeout: 120_000 });
  const forecast = page.getByRole('region', { name: 'Volatility forecast' });
  await expect(forecast.locator('svg[role="img"]')).toBeVisible({ timeout: 120_000 });
  await forecast.getByRole('button', { name: 'GARCH', exact: true }).click();
  await expect(forecast.locator('svg[role="img"]')).toBeVisible({ timeout: 120_000 });

  expect(errors).toEqual([]);
});
