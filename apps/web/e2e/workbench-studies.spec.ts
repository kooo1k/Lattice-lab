import { expect, test } from '@playwright/test';

const api = process.env.E2E_API_URL ?? 'http://localhost:8000';
const recordedWallet = '3SFvQgCYt7t1P9rg51ypwod9UhPwkBRmFkG3ZBXUWZGt';

for (const mode of ['light', 'dark'] as const) {
  test(`workstation studies from the snapshot in ${mode} mode`, async ({ page, request }, info) => {
    test.skip(!process.env.E2E_SNAPSHOT, 'Requires the recorded snapshot API.');
    const health = await request.get(`${api}/health`);
    expect(await health.json()).toMatchObject({ dataMode: 'snapshot' });
    await page.emulateMedia({ colorScheme: mode });
    await page.addInitScript((theme) => {
      localStorage.setItem('lattice.theme', theme);
      localStorage.setItem('lattice.ledgerWorkspace', 'qa');
    }, mode);

    await page.goto('/app/weekend');
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
    const stationarity = page.locator('.st-wrap').filter({ hasText: 'Monday gap' });
    await expect(stationarity).toContainText(/stat · p/);
    await expect(stationarity.locator('tbody tr').filter({ hasText: /p (≥|≤|[0-9])/ })).toHaveCount(4);
    await page.locator('.mw-diag-grid').screenshot({ path: info.outputPath('stationarity.png') });

    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Model settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Model settings' });
    await dialog.getByLabel('Formula').fill('imaginary(btc_ret, 1)');
    await dialog.getByRole('button', { name: 'Check formula' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Unknown formula function');
    await dialog.getByLabel('Series name').fill('BTC less lagged SOL');
    await dialog.getByLabel('Formula').fill('btc_ret - 0.5 * lag(sol_ret, 1)');
    await dialog.getByRole('button', { name: 'Check formula' }).click();
    await expect(dialog.getByRole('status')).toContainText(/values · %/);
    await page.screenshot({ path: info.outputPath('custom-series.png') });
    await dialog.getByRole('button', { name: 'Add regressor' }).click();
    await expect(page.locator('.mw-formula-line')).toContainText('BTC less lagged SOL');
    await expect(dialog.getByRole('button', { name: 'Remove BTC less lagged SOL' })).toBeVisible();

    const hypothesis = 'QA: Does the NVDAx weekend link hold over time?';
    const saved = await request.post(`${api}/studies/run`, { data: {
      studyId: 'weekend_gap', params: { asset: 'nvdax' }, record: true, workspaceId: 'qa', hypothesis,
      range: { from: '2025-06-01T00:00:00Z', to: '2026-12-11T00:00:00Z' },
    } });
    expect(saved.ok()).toBe(true);
    await page.goto('/ledger');
    await page.getByRole('row').filter({ hasText: hypothesis }).getByRole('button').click();
    const edge = page.getByRole('region', { name: 'Link change' });
    await edge.getByRole('button', { name: 'Check link change' }).click();
    await expect(edge).toContainText('95% interval');
    await expect(edge).toContainText('Earlier');
    await edge.screenshot({ path: info.outputPath('ledger-link-change.png') });

    await page.goto('/portfolio');
    await page.getByLabel('Public Solana address').fill(recordedWallet);
    await page.getByRole('button', { name: 'View holdings' }).click();
    const portfolio = page.getByRole('region', { name: 'Portfolio stress replay' });
    await expect(portfolio).toContainText('of priced value covered');
    await expect(portfolio).toContainText('Top loss contributors');
    await page.locator('.portfolio-page').screenshot({ path: info.outputPath('portfolio.png') });
  });
}
