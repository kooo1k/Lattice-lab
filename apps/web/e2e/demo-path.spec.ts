// The demo path, in the order it is shown: landing → Weekend gap (switch asset) → Backtest → Ledger → Lab run →
// Regime map → on-chain trade-cost estimator → Sources. Runs against the local servers, or a deployment with
// E2E_BASE_URL=https://… (pnpm e2e e2e/demo-path.spec.ts). Scripted runs write to the "qa" research ledger only.
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('lattice.ledgerWorkspace', 'qa'));
});

test('demo path: landing to Sources', async ({ page }) => {
  test.setTimeout(900_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await test.step('landing', async () => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Data by CoinGecko API').first()).toBeVisible();
    await page.getByRole('link', { name: 'Open the workstation' }).first().click();
    await expect(page).toHaveURL(/\/app/);
  });

  await test.step('Weekend gap, then another asset', async () => {
    await page.goto('/app/weekend');
    const answer = page.getByRole('region', { name: 'Answer' });
    await expect(answer.getByText(/^Tracks /)).toBeVisible({ timeout: 150_000 });
    const select = page.getByLabel('Asset');
    const first = await select.inputValue();
    const other = await select.locator('option:not([disabled])').evaluateAll(
      (opts, cur) => (opts as HTMLOptionElement[]).map((o) => o.value).find((v) => v && v !== cur) ?? null,
      first,
    );
    expect(other, 'a second eligible asset').not.toBeNull();
    await select.selectOption(other!);
    const symbol = (await select.locator(`option[value="${other}"]`).textContent())!.split(' · ')[0].trim();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Weekend gap · ${symbol}`, { timeout: 60_000 });
    await expect(answer.getByText(/^Tracks /)).toBeVisible({ timeout: 150_000 });
  });

  await test.step('Signal check', async () => {
    await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Signal check', exact: true }).click();
    await expect(page).toHaveURL(/\/backtest/);
    await expect(page.getByRole('region', { name: 'Equity and drawdown' }).locator('svg').first()).toBeVisible({ timeout: 180_000 });
    await expect(page.getByText('Data by CoinGecko API').filter({ visible: true }).first()).toBeVisible();
    // A fresh visitor's ledger starts empty. Record the run in this test's browser before opening it.
    await page.getByRole('button', { name: 'Run backtest', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Verdict' })).toBeVisible({ timeout: 180_000 });
  });

  await test.step('Ledger', async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'Ledger' }).click();
    await expect(page.getByRole('heading', { name: 'Research ledger', level: 1 })).toBeVisible();
    await expect(page.locator('.psum').first()).toBeVisible({ timeout: 60_000 });
  });

  await test.step('Lab run', async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'Lab' }).click();
    const run = page.getByRole('button', { name: 'Run tests' });
    await expect(run).toBeEnabled({ timeout: 60_000 });
    await run.click();
    await expect(page.getByRole('region', { name: 'Test battery' })).toBeVisible({ timeout: 180_000 });
  });

  await test.step('Regime map', async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'Regime map' }).click();
    await expect(page.getByRole('heading', { name: 'Regime map', level: 1 })).toBeVisible();
    await expect(page.getByTestId('significance-note')).toBeVisible({ timeout: 180_000 });
  });

  await test.step('On-chain trade-cost estimator', async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'On-chain' }).click();
    const est = page.getByRole('region', { name: 'Trade cost estimator' });
    await expect(est).toBeVisible({ timeout: 120_000 });
    await expect(est.locator('select option').nth(1)).toBeAttached({ timeout: 60_000 });
    await est.getByRole('button', { name: 'Estimate' }).click();
    await expect(est.locator('.tc-body, .tc-pad').first()).toBeVisible({ timeout: 120_000 });
  });

  await test.step('Sources', async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'Sources' }).click();
    await expect(page.getByRole('heading', { name: 'Sources', level: 1 })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Sources' }).locator('tbody tr').first()).toBeVisible({ timeout: 60_000 });
  });

  expect(errors, 'no page errors').toEqual([]);
});
