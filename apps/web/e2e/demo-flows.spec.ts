// QA-02: the two demo flows, end to end in the browser against the API in fixture mode.
import { expect, test, type Page } from '@playwright/test';

// Scripted runs go to a separate research ledger ("qa"), never the one the user reads.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('lattice.ledgerWorkspace', 'qa'));
});

/** Waits for the workstation model page: the headline strip, the scatter beside the time panes, and the details
 * tabs with the Diagnostics tab open. */
async function expectFittedModel(page: Page, kind: 'weekend' | 'macro' = 'weekend') {
  // Macro opens on "Charts and tests"; the "Model" tab returns to the model page.
  await expect(page.locator('.mw, .mf-tabs').first()).toBeVisible({ timeout: 150_000 });
  const back = page.getByRole('tab', { name: 'Model', exact: true });
  if (await back.isVisible()) await back.click();
  if (kind === 'weekend') {
    await expect(page.getByRole('region', { name: 'Answer' }).getByText(/^Tracks /)).toBeVisible({ timeout: 150_000 });
    await expect(page.getByRole('region', { name: 'Pass-through scatter' }).locator('svg')).toBeVisible();
  } else {
    // One line per driver: "<driver>: <sign>, <significance> · β …", and the coefficient plot beside the panes.
    await expect(page.getByRole('region', { name: 'Answer' }).locator('.mw-ans-lines li').first()).toHaveText(/: (positive|negative), (not )?significant · β /, { timeout: 150_000 });
    await expect(page.getByRole('region', { name: 'Coefficients' }).locator('svg').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Macro liquidity · /, level: 1 })).toBeVisible();
  }
  await expect(page.locator('.mw-time .mf-panes svg').first()).toBeVisible();
  const details = page.locator('details[aria-label="Model details"]');
  await expect(details.getByRole('tab', { name: 'Diagnostics', selected: true })).toBeVisible();
  await expect(page.getByText('Data by CoinGecko API').filter({ visible: true }).first()).toBeVisible();
  return details;
}

/** The Diagnostics tab: six diagnostic figures and the table of checks. */
async function expectDiagnostics(page: Page, details: ReturnType<Page['locator']>) {
  const cards = page.locator('.mf-diag figure');
  await expect(cards).toHaveCount(6);
  await expect(cards.first().getByRole('img')).toBeVisible();
  const checks = details.locator('table.mr-diag');
  await checks.scrollIntoViewIfNeeded();
  await expect(checks.locator('tbody tr').first()).toBeVisible();
}

test('Weekend gap: the workspace loads, the model fits, diagnostics show and Share as Blink returns a link', async ({ page }) => {
  await page.goto('/app/weekend');
  const details = await expectFittedModel(page);
  await expectDiagnostics(page, details);

  // A point in the scatter opens that weekend's values, provenance and cleaning steps.
  // By keyboard: focus a point and press Enter.
  const point = page.getByRole('region', { name: 'Pass-through scatter' }).getByRole('button').first();
  await point.focus();
  await page.keyboard.press('Enter');
  const drawer = page.getByRole('dialog', { name: /^weekend of / });
  await expect(drawer.getByRole('heading', { name: 'Provenance' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  // The top row: the asset selector lists the API's assets with weekend counts; the title names the selection.
  await expect(page.getByLabel('Asset').locator('option').first()).toContainText(/\d+ weekends/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Weekend gap · \S+$/);
  // "⋯" holds Model settings, Compare runs and Copy as Python; Model settings opens as a panel.
  await page.getByRole('button', { name: 'More actions' }).click();
  const menu = page.getByRole('menu', { name: 'More actions' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Model settings', 'Compare runs', 'Copy as Python']);
  await menu.getByRole('menuitem', { name: 'Model settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Model settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Model settings' })).toBeHidden();

  // Share the displayed weekend result through the study endpoint.
  const parserRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/hypothesis/parse') parserRequests.push(request.url());
  });
  await page.getByRole('button', { name: 'Share as Blink' }).click();
  const dialog = page.getByRole('dialog', { name: 'Share as Blink' });
  const saved = page.waitForResponse((response) => new URL(response.url()).pathname === '/studies/share' && response.status() === 201);
  await dialog.getByRole('button', { name: 'Share this result' }).click();
  expect((await saved).request().postDataJSON()).toMatchObject({ studyId: 'weekend_gap' });
  const link = dialog.getByRole('textbox');
  await expect(link).toHaveValue(/^https?:\/\/\S+/);
  expect(await link.inputValue()).toMatch(/action|blink|solana/i);
  await expect(dialog.getByLabel('Blink preview')).toBeVisible();
  expect(parserRequests).toEqual([]);
});

test('Macro liquidity: the workspace loads, the model fits, and the Regime map renders with its significance note', async ({ page }) => {
  await page.goto('/app/macro');
  const details = await expectFittedModel(page, 'macro');
  await expectDiagnostics(page, details);

  await page.getByRole('link', { name: 'Regime map' }).first().click();
  await expect(page).toHaveURL(/\/app\/regime-map/);
  await expect(page.getByRole('heading', { name: 'Regime map', level: 1 })).toBeVisible();
  const note = page.getByTestId('significance-note');
  await expect(note).toBeVisible({ timeout: 150_000 });
  await expect(note).toHaveText(/(\d+ of \d+ assets? stays? significant|No asset passes) after correcting for \d+ tests/);
  // One line: the note never wraps at the design width.
  const box = await note.boundingBox();
  const lineHeight = await note.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 18);
  expect(box!.height).toBeLessThan(lineHeight * 1.5);
  // The interval plots have drawn one row per asset.
  await expect(page.locator('.cmp-iv-row').first()).toBeVisible();
});

test('the old Compass address opens the Regime map', async ({ page }) => {
  await page.goto('/app/compass');
  await expect(page).toHaveURL(/\/app\/regime-map$/);
});

test('Sources: each source with its calls, and the cleaning rules the series report', async ({ page }) => {
  await page.goto('/sources');
  await expect(page.getByRole('heading', { name: 'Sources', level: 1 })).toBeVisible();
  const table = page.getByRole('region', { name: 'Sources' });
  await expect(table.locator('tbody tr').first()).toBeVisible({ timeout: 60_000 });
  // The API's endpoint catalogue: every endpoint by provider and purpose, CoinGecko's price history among them.
  const endpoints = page.getByRole('region', { name: 'Endpoints', exact: true });
  await expect(endpoints.getByText('/coins/{id}/market_chart/range', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(endpoints.locator('th', { hasText: 'CoinGecko API' }).first()).toBeVisible();
  await expect(page.locator('.src-rule').first()).toBeVisible({ timeout: 60_000 });
});
