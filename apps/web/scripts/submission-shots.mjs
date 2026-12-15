// Dark-mode README screenshots from a running workstation and API.
// BASE_URL=http://localhost:3000 PW_CHANNEL=chrome node scripts/submission-shots.mjs
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const out = new URL('../../../docs/screenshots/', import.meta.url);
const pages = [
  { name: 'weekend-gap', path: '/app/weekend?asset=nvdax', ready: '.mw-answer .mw-ans-foot' },
  { name: 'backtest', path: '/backtest?asset=nvdax', ready: '.bt-strip .bt-metrics' },
  { name: 'ledger', path: '/ledger', ready: '.ledger-table, .empty-v4, [role="alert"]' },
  { name: 'onchain', path: '/app/onchain', ready: '.screen-table tbody tr' },
];

mkdirSync(out, { recursive: true });
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
await context.addInitScript(() => localStorage.setItem('lattice.theme', 'dark'));
const page = await context.newPage();
try {
  for (const item of pages) {
    await page.goto(base + item.path, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    await page.locator(item.ready).first().waitFor({ timeout: 120_000 });
    if (item.name === 'ledger') {
      const record = page.getByRole('button', { name: 'Record the demo runs', exact: true });
      if (await record.isVisible()) {
        await record.click();
        await page.locator('.ledger-table, [role="alert"], .empty-v4').first().waitFor({ timeout: 120_000 });
      }
    }
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(0, 0);
    const path = fileURLToPath(new URL(`${item.name}.png`, out));
    await page.screenshot({ path, fullPage: true, animations: 'disabled' });
    console.log(`Saved ${item.name}.png`);
  }
} finally {
  await browser.close();
}
