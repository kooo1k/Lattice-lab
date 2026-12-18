import { expect, test } from '@playwright/test';

for (const width of [1440, 390]) {
  test('research workspace and MCP handoff at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/');
    await page.getByRole('link', { name: /Explore Bitcoin/ }).click();
    await expect(page.getByRole('heading', { name: 'Bitcoin & macro' })).toBeVisible();
    await expect(page.getByText(/Snapshot ·/).first()).toBeVisible();
    await page.getByRole('button', { name: '90', exact: true }).click();
    await expect(page.getByText(/Showing 90 observations/)).toBeVisible();
    const chart = page.getByRole('slider', { name: /Inspect observations/ });
    await chart.press('Home');
    await expect(chart).toHaveAttribute('aria-valuenow', '1');
    await page.getByRole('button', { name: 'BTC returns' }).click();
    await page.getByRole('combobox', { name: /Driver/ }).selectOption('reserves');
    await page.getByRole('slider', { name: /Input change/ }).press('Home');
    await expect(page.getByText('-5 %', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Sources' }).click();
    await expect(page.getByText(/Data hash/)).toBeVisible();
    await page.getByRole('button', { name: /Use with MCP/ }).click();
    const request = page.getByRole('dialog').locator('pre').first();
    await expect(request).toContainText('estimate_relationship');
    await expect(request).toContainText('us10y_real');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Edit study' }).click();
    for (const box of await page.getByRole('checkbox').all()) await box.uncheck();
    await page.getByRole('button', { name: 'Run study' }).click();
    await expect(page.getByText('Select at least one driver.')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  });
}
