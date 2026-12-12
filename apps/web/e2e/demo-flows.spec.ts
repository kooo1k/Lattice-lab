// QA-02: the two demo flows, end to end in the browser against the API in fixture mode.
import { expect, test, type Page } from '@playwright/test';

/** Waits for the model workbench to show a fitted model: the summary rail with its equation and coefficients. */
async function expectFittedModel(page: Page) {
  // The model views live on the "Time series" tab (Macro opens on "Charts and tests").
  await page.getByRole('tab', { name: 'Time series' }).click();
  const summary = page.getByRole('complementary', { name: 'Model summary' });
  await expect(summary).toBeVisible();
  await expect(summary.getByLabel('Model equation')).toBeVisible();
  await expect(summary.getByRole('heading', { name: 'Coefficients' })).toBeVisible();
  await expect(page.getByText('Data by CoinGecko API').filter({ visible: true }).first()).toBeVisible();
  return summary;
}

test('Weekend gap: the workspace loads, the model fits, diagnostics show and Share as Blink returns a link', async ({ page }) => {
  await page.goto('/app/weekend');
  const summary = await expectFittedModel(page);

  // Diagnostics: the four charts under the panes and the checks in the summary rail.
  const cards = page.locator('.mf-diag figure');
  await expect(cards).toHaveCount(4);
  await expect(cards.first().getByRole('img')).toBeVisible();
  const checks = summary.locator('section', { has: page.getByRole('heading', { name: 'Diagnostics and robustness' }) });
  await checks.scrollIntoViewIfNeeded();
  await expect(checks.locator('tbody tr').first()).toBeVisible();

  // Share as Blink: test the claim, save the result, get the link.
  await page.getByRole('button', { name: 'Share as Blink' }).click();
  const dialog = page.getByRole('dialog', { name: 'Share as Blink' });
  await dialog.getByRole('button', { name: 'Test and share' }).click();
  const link = dialog.getByRole('textbox');
  await expect(link).toHaveValue(/^https?:\/\/\S+/);
  expect(await link.inputValue()).toMatch(/action|blink|solana/i);
});

test('Macro liquidity: the workspace loads, the model fits, and the Regime map renders with its significance note', async ({ page }) => {
  await page.goto('/app/macro');
  await expectFittedModel(page);
  await expect(page.locator('.mf-diag figure')).toHaveCount(4);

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
  // The scatter has drawn its assets.
  await expect(page.locator('.cmp circle').first()).toBeVisible();
});

test('the old Compass address opens the Regime map', async ({ page }) => {
  await page.goto('/app/compass');
  await expect(page).toHaveURL(/\/app\/regime-map$/);
});
