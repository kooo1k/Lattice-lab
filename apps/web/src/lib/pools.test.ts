import { describe, expect, it } from 'vitest';
import type { Instrument, StudyResult } from '@contracts';
import type { WeekendAsset } from './api';
import { depthBars, depthRequest, exitRequest, exitRows, isSolanaAddress, poolError, poolRange, walletExitHoldings, DEFAULT_POOL } from './pools';

const NOW = Date.parse('2026-12-12T15:00:00Z');

describe('on-chain pool studies', () => {
  it('builds both requests on a range that covers the latest pool snapshot', () => {
    expect(poolRange(NOW)).toEqual({ from: '2026-12-05', to: '2026-12-12' });
    expect(depthRequest(` ${DEFAULT_POOL.address} `, NOW)).toEqual({ studyId: 'pool_depth', params: { pool: DEFAULT_POOL.address }, range: { from: '2026-12-05', to: '2026-12-12' } });
    const ex = exitRequest([{ asset: 'nvdax', amount: 100, pool: DEFAULT_POOL.address }], 2, NOW);
    expect(ex.params).toEqual({ holdings: [{ asset: 'nvdax', amount: 100, pool: DEFAULT_POOL.address }], maxImpactPct: 2 });
    expect(isSolanaAddress(DEFAULT_POOL.address)).toBe(true);
    expect(isSolanaAddress('0xabc')).toBe(false);
  });

  it('reads sell capacity per impact limit from the stats', () => {
    const r = {
      studyId: 'pool_depth',
      stats: [
        { name: '5% sell capacity (base tokens)', value: 20, ci: null, p: null, q: null },
        { name: '1% sell capacity (base tokens)', value: 10, ci: null, p: null, q: null },
        { name: 'something else', value: 3, ci: null, p: null, q: null },
      ],
    } as unknown as StudyResult;
    expect(depthBars(r)).toEqual({ bars: [{ impactPct: 1, capacity: 10 }, { impactPct: 5, capacity: 20 }], unit: 'base tokens' });
    expect(depthBars(null).bars).toEqual([]);
  });

  it('keeps unmatched wallet positions and only associates the API-listed pool for each instrument', () => {
    const pools = [{ asset: 'nvdax', poolAddress: DEFAULT_POOL.address, poolLabel: DEFAULT_POOL.label }] as WeekendAsset[];
    const positions = walletExitHoldings([
      { instrumentId: 'nvdax', symbol: 'NVDAx', amount: 20, valueUsd: null, priced: false },
      { instrumentId: 'unlisted', symbol: 'NVDAx', amount: 3, valueUsd: null, priced: false },
    ], pools);
    expect(positions[0]).toMatchObject({ amount: 20, pool: { poolAddress: DEFAULT_POOL.address } });
    expect(positions[1]).toMatchObject({ amount: 3, pool: null });
  });

  it('reads the exit table by column name and names mints by symbol', () => {
    const r = {
      payload: {
        kind: 'lens',
        lens: 'table',
        data: {
          columns: ['asset', 'holding_qty', 'capacity_qty', 'permitted_qty', 'unfilled_qty', 'full_exit_usd', 'permitted_exit_usd', 'full_exit_shortfall_pct', 'status'],
          rows: [['Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh', 100, null, null, 100, null, null, null, 'unpriced_or_no_pool'], ['Unknown1111111111111111111111111111', 1, 2, 1, 0, 5, 5, 0.4, 'within_limit']],
        },
      },
    } as unknown as StudyResult;
    const inst = [{ id: 'nvdax', symbol: 'NVDAx', ids: { solanaMint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh' } }] as unknown as Instrument[];
    const rows = exitRows(r, inst);
    expect(rows[0]).toMatchObject({ assetId: inst[0].ids.solanaMint, asset: 'NVDAx', holding: 100, capacity: null, unfilled: 100, status: 'unpriced_or_no_pool' });
    expect(rows[1]).toMatchObject({ asset: 'Unkn…1111', shortfallPct: 0.4, status: 'within_limit' });
  });

  it('puts the API’s pool errors in plain words', () => {
    expect(poolError('Pool reserves, fee or active tick ranges are unavailable for depth')).toMatch(/does not publish/);
    expect(poolError('Something new')).toBe('Something new');
  });
});
