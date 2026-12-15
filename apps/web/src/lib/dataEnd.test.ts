import { afterEach, expect, it, vi } from 'vitest';
import { backtestRequest, costRequest } from './backtest';
import { depthRequest, exitRequest, DEFAULT_POOL } from './pools';
import { dataCutoff, lastDays } from './time';
import { rangeEnding } from './regimeMap';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('builds byte-identical study bodies and series ranges at three browser dates in both modes', async () => {
  const snapshotAt = '2026-12-14T10:49:38.721222Z';
  const bytes: string[] = [];
  vi.useFakeTimers();
  for (const date of ['2026-12-15', '2026-12-18', '2026-12-22']) {
    vi.setSystemTime(new Date(`${date}T12:00:00Z`));
    for (const offline of [false, true]) {
      vi.resetModules();
      vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.lattice.test');
      const fetch = vi.fn(async () => Response.json({ ok: true, dataMode: 'snapshot', snapshotAt }));
      vi.stubGlobal('fetch', fetch);
      const { dataEnd } = await import('./api');
      const { setEngineMode } = await import('./engineMode');
      if (offline) setEngineMode({ kind: 'offline', index: { snapshotAt, entries: {} }, interrupted: false });
      const end = await dataEnd();
      const cut = dataCutoff(end);
      const pool = DEFAULT_POOL.address;
      bytes.push(JSON.stringify([
        backtestRequest({ x: 'nvdax_weekend_move', y: 'nvdax_monday_gap', pool, from: '2025-06-01T00:00:00Z' }, cut),
        costRequest(pool, 1000, cut),
        depthRequest(pool, end),
        exitRequest([{ asset: 'nvdax', amount: 100, pool }], 2, end),
        new URLSearchParams(rangeEnding(cut, 14)).toString(),
        new URLSearchParams(lastDays(365, cut)).toString(),
      ]));
      expect(fetch).toHaveBeenCalledTimes(offline ? 0 : 1);
    }
  }
  expect(new Set(bytes).size).toBe(1);
});
