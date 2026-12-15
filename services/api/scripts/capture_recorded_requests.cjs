// Called by export_recorded.py. Send only the captured request list to stdout.
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join } = require('node:path');

const frontendRequire = createRequire(join(__dirname, '../../../apps/web/package.json'));
const { chromium } = frontendRequire('@playwright/test');
const pages = ['/', '/app/weekend', '/app/macro', '/app/onchain', '/app/regime-map', '/backtest', '/lab', '/ledger', '/sources'];
const recordFields = new Set(['workspaceId', 'record']);

async function capture({ webUrl, apiUrl, executablePath, getPaths, postPaths }) {
  const origin = new URL(webUrl).origin;
  const health = await fetch(new URL('/health', apiUrl), { signal: AbortSignal.timeout(10000) });
  if (!health.ok || (await health.json()).dataMode !== 'snapshot') {
    throw new Error('Start the local API in snapshot mode before capturing the frontend.');
  }
  const endpoints = new Set([...getPaths, ...postPaths]);
  const requests = new Map();
  const failures = [];
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  const cors = {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-expose-headers': 'X-Lattice-Data-Mode, X-Lattice-Snapshot-At, Retry-After',
  };
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const pending = new Set();
    let studyQueue = Promise.resolve();
    await page.route(url => url.origin !== origin && endpoints.has(url.pathname), async route => {
      const request = route.request();
      const method = request.method();
      const url = new URL(request.url());
      const path = url.pathname;
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (!['fetch', 'xhr'].includes(request.resourceType())) return route.continue();
      if (!(method === 'GET' && getPaths.includes(path)) && !(method === 'POST' && postPaths.includes(path))) {
        return route.abort();
      }

      const body = method === 'POST' ? request.postDataJSON() : undefined;
      const query = Object.fromEntries(url.searchParams);
      const item = { method, path, query, body };
      requests.set(JSON.stringify(item), item);
      for (const field of recordFields) url.searchParams.delete(field);
      const replay = async () => {
        const response = await fetch(new URL(path + url.search, apiUrl), {
          method, redirect: 'error', signal: AbortSignal.timeout(60000),
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body, (key, value) => recordFields.has(key) ? undefined : value),
        });
        if (response.status >= 500 || response.status === 429) {
          throw new Error(`${method} ${path} returned HTTP ${response.status}`);
        }
        const headers = { ...cors };
        for (const name of ['content-type', 'x-lattice-data-mode', 'x-lattice-snapshot-at']) {
          const value = response.headers.get(name);
          if (value !== null) headers[name] = value;
        }
        await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
      };
      const task = method === 'POST' ? studyQueue.then(replay) : replay();
      if (method === 'POST') studyQueue = task.catch(() => {});
      pending.add(task);
      try {
        await task;
      } catch (error) {
        failures.push(`${method} ${path}: ${error.message}`);
        await route.abort();
      } finally {
        pending.delete(task);
      }
    });
    for (const path of pages) {
      const response = await page.goto(new URL(path, origin).href, { waitUntil: 'domcontentloaded', timeout: 60000 });
      if (!response?.ok()) throw new Error(`Opening ${path} returned HTTP ${response?.status()}`);
      await page.waitForTimeout(5200);
      while (pending.size) {
        await Promise.allSettled([...pending]);
        await page.waitForTimeout(500);
      }
      if (failures.length) throw new Error(failures.join('\n'));
      console.error(`Captured through ${path}: ${requests.size} distinct requests`);
    }
    if (!requests.size) throw new Error('The frontend made no supported API requests. Check its API configuration.');
    return [...requests.values()];
  } finally {
    await browser.close();
  }
}

capture(JSON.parse(readFileSync(0, 'utf8'))).then(items => console.log(JSON.stringify(items))).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
