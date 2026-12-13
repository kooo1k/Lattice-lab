// QA-02: the two demo flows, end to end in the browser against the API in fixture mode.
import { expect, test, type Page } from '@playwright/test';

/** Waits for the workstation page to show a fitted model: the headline answer, the linked panes with their
 * companion charts, and the coefficients in the details tabs. */
async function expectFittedModel(page: Page) {
  // The model page is the "Time series" view (Macro opens on "Charts and tests").
  await page.getByRole('tab', { name: 'Time series' }).click();
  await expect(page.getByRole('region', { name: 'Headline answer' }).getByText('pass-through')).toBeVisible({ timeout: 150_000 });
  await expect(page.locator('.mf-panes svg').first()).toBeVisible();
  await expect(page.getByRole('img', { name: /Companion charts/ })).toBeVisible();
  const details = page.getByRole('region', { name: 'Model details' });
  await expect(details.getByRole('tab', { name: 'Coefficients', selected: true })).toBeVisible();
  await expect(details.locator('tbody tr').first()).toBeVisible();
  await expect(page.getByText('Data by CoinGecko API').filter({ visible: true }).first()).toBeVisible();
  return details;
}

/** Opens the "Fit & diagnostics" tab: the four diagnostic charts and the table of checks. */
async function openDiagnostics(details: ReturnType<Page['locator']>) {
  await details.getByRole('tab', { name: 'Fit & diagnostics' }).click();
}

test('Weekend gap: the workspace loads, the model fits, diagnostics show and Share as Blink returns a link', async ({ page }) => {
  await page.goto('/app/weekend');
  const details = await expectFittedModel(page);

  // Diagnostics: the four charts and the checks, in the details tabs.
  await openDiagnostics(details);
  const cards = page.locator('.mf-diag figure');
  await expect(cards).toHaveCount(4);
  await expect(cards.first().getByRole('img')).toBeVisible();
  const checks = details.locator('table.mr-diag');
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
  await openDiagnostics(await expectFittedModel(page));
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
