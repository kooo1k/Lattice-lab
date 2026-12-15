// Capture and measure the visible fold against an unmodified main checkout and the current branch.
// LAYOUT_PHASE=before BASE_URL=http://localhost:3001 PW_CHANNEL=chrome node scripts/layout-shots.mjs
// LAYOUT_PHASE=after BASE_URL=http://localhost:3000 PW_CHANNEL=chrome node scripts/layout-shots.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const phase = process.env.LAYOUT_PHASE ?? 'after';
if (phase !== 'before' && phase !== 'after') throw new Error('LAYOUT_PHASE must be before or after');
const base = process.env.BASE_URL ?? 'http://localhost:3000';
const out = new URL('../../../.qa/codex-frontend-1215/layout/', import.meta.url);
const routes = [
  { id: 'landing', path: '/', ready: '.lp-example .pill', checks: [['h1'], ['.lp-example .pill']] },
  { id: 'weekend', path: '/app/weekend?asset=nvdax', ready: '[aria-label="Time series"] .mf-panes svg', checks: [['h1'], ['.mw-answer'], ['[aria-label="Time series"] .mf-panes svg', 1, 'top']] },
  { id: 'macro', path: '/app/macro', ready: '.mf-panes svg', checks: [['h1'], ['.app-study-verdict, .mw-answer'], ['.mf-panes svg', 1, 'top']] },
  { id: 'onchain', path: '/app/onchain', ready: '.screen-table tbody tr', checks: [['h1'], ['.screen-table tbody tr', 6]] },
  { id: 'regime-map', path: '/app/regime-map', ready: '.cmp-iv svg', checks: [['h1'], ['.rm-price svg'], ['.cmp-iv svg', 1, 'top']] },
  { id: 'backtest', path: '/backtest?asset=nvdax', ready: '[aria-label="Equity and drawdown"] svg', checks: [['h1'], ['.bt-metrics, .bt-strip'], ['[aria-label="Equity and drawdown"] svg', 1, 'top']] },
  { id: 'lab', path: '/lab', ready: '.lab-builder', checks: [['h1'], ['.lab-builder'], ['.lab-verdict']] },
  { id: 'ledger', path: '/ledger', ready: '.ledger-table tbody tr, .empty-v4', checks: [['h1'], ['.ledger-bar'], ['.ledger-table tbody tr', 8]] },
  { id: 'sources', path: '/sources', ready: '[aria-label="Sources"] tbody tr', checks: [['h1'], ['[aria-label="Sources"] tbody tr', 'all']] },
];
const viewports = [{ width: 1280, height: 720 }, { width: 1440, height: 900 }];
if (phase === 'after') viewports.push({ width: 1920, height: 1080 }, { width: 390, height: 850 });

mkdirSync(out, { recursive: true });
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const metrics = {};
let failed = false;
try {
  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport, colorScheme: 'dark' });
    await context.addInitScript(({ ledger, visitor }) => {
      localStorage.setItem('lattice.theme', 'dark');
      if (location.pathname === '/ledger' && ledger) {
        localStorage.setItem('lattice.ledgerWorkspace', ledger);
        if (visitor) localStorage.setItem('lattice.visitor', visitor);
      }
      if (location.pathname === '/lab') localStorage.setItem('lattice.ledgerWorkspace', 'qa-layout-lab');
    }, { ledger: process.env.LAYOUT_LEDGER, visitor: process.env.LAYOUT_VISITOR });
    const page = await context.newPage();
    for (const route of routes) {
      const key = `${route.id}-${viewport.width}x${viewport.height}`;
      try {
        await page.goto(base + route.path, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.locator(route.ready).first().waitFor({ timeout: 75_000 });
        if (route.id === 'weekend') await page.getByRole('region', { name: 'Answer' }).getByText('Unstable:', { exact: true }).waitFor({ timeout: 75_000 });
        if (route.id === 'regime-map') {
          await page.locator('.rm-price svg').waitFor({ timeout: 120_000 });
          await page.getByTestId('significance-note').waitFor({ timeout: 120_000 });
        }
        if (route.id === 'lab') {
          await page.getByRole('button', { name: 'Run tests', exact: true }).click({ timeout: 75_000 });
          await page.locator('.lab-verdict').waitFor({ timeout: 120_000 });
        }
        await page.evaluate(() => document.fonts.ready);
        await page.waitForLoadState('networkidle', { timeout: 25_000 }).catch(() => undefined);
        await page.mouse.move(0, 0);
        const measured = await page.evaluate((checks) => ({
          pageHeight: document.documentElement.scrollHeight,
          pageWidth: document.documentElement.scrollWidth,
          fold: checks.map(([selector, minimum = 1, edge = 'bottom']) => {
            const positions = [...document.querySelectorAll(selector)]
              .map((node) => node.getBoundingClientRect())
              .filter((rect) => rect.width > 0 && rect.height > 0)
              .map((rect) => Math.round(rect[edge]));
            const required = minimum === 'all' ? Math.max(1, positions.length) : minimum;
            return { selector, positions, met: positions.filter((position) => position <= innerHeight).length >= required };
          }),
        }), route.checks);
        metrics[key] = { ...measured, targetMet: measured.fold.every((check) => check.met) };
        await page.screenshot({ path: fileURLToPath(new URL(`${phase}-${key}.png`, out)), animations: 'disabled' });
        console.log(`${key}  ${measured.pageHeight}px tall · ${metrics[key].targetMet ? 'target met' : 'target below fold'}`);
      } catch (error) {
        failed = true;
        metrics[key] = { error: String(error).split('\n')[0] };
        console.error(`${key}  ${metrics[key].error}`);
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
  writeFileSync(new URL(`${phase}.json`, out), JSON.stringify(metrics, null, 2) + '\n');
}
if (failed) process.exitCode = 1;
