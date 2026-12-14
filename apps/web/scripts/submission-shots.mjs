// Submission screenshots: one clean full-page shot per page, light mode, 1440 px wide, into .qa/submission/.
// Uses the "qa" research-ledger workspace so nothing is written to the research ledger.
//   node scripts/submission-shots.mjs            (web on http://localhost:3000, API running)
//   BASE_URL=https://… PW_CHANNEL=chrome node scripts/submission-shots.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '.qa', 'submission');

/** Each page, and what must be on screen before the shot. */
const PAGES = [
  { name: '01-landing', path: '/', ready: '.lp-example, main' },
  { name: '02-workstation-weekend-gap', path: '/app/weekend', ready: '.mf-panes svg' },
  { name: '03-workstation-macro-liquidity', path: '/app/macro', ready: '.mf-panes svg' },
  { name: '04-workstation-onchain-solana', path: '/app/onchain', ready: '.stacked-chart canvas, .onchain, table' },
  { name: '05-regime-map', path: '/app/regime-map', ready: '.rm-rel .pill, .hm-cell' },
  { name: '06-backtest', path: '/backtest', ready: '.bt-svg' },
  { name: '07-ledger', path: '/ledger', ready: '.psum' },
  { name: '08-lab', path: '/lab', ready: '.lab-test', run: 'Run tests' },
  { name: '09-sources', path: '/sources', ready: 'table' },
];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
let failed = 0;
for (const pg of PAGES) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: 'light' });
  await ctx.addInitScript(() => {
    localStorage.setItem('lattice.ledgerWorkspace', 'qa');
    localStorage.setItem('lattice.theme', 'light');
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    await page.goto(BASE + pg.path, { waitUntil: 'domcontentloaded' });
    if (pg.run) {
      await page.getByRole('button', { name: pg.run }).click({ timeout: 60_000 });
    }
    await page.waitForSelector(pg.ready, { timeout: 180_000 });
    // Let late panes, fonts and charts settle, then park the pointer off the content so no hover state shows.
    await wait(4000);
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.screenshot({ path: join(OUT, `${pg.name}.png`), fullPage: true });
    console.log(`${pg.name}  ok${errors.length ? `  console errors: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`${pg.name}  FAILED  ${e instanceof Error ? e.message.split('\n')[0] : e}`);
  }
  await ctx.close();
}
await browser.close();
console.log(`Saved to ${OUT}`);
process.exit(failed ? 1 : 0);
