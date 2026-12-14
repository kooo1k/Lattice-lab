import { describe, expect, it } from 'vitest';
import type { Provenance } from '@contracts';
import { callRows, callsBySource, derivedCount, logTotals, offScreenCalls, screenOf, type Usage } from './apiCalls';

const prov = (source: Provenance['source'], endpoint: string, fetchedAt: string, asOf: string, extra: Partial<Provenance> = {}): Provenance => ({
  source,
  endpoint,
  fetchedAt,
  asOf,
  cleaning: [],
  ...extra,
});
const cg = '/coins/{id}/market_chart/range';
const usages: Usage[] = [
  { usedBy: 'BTC price', provenance: prov('coingecko', cg, '2026-12-11T14:00:00Z', '2026-12-11T00:00:00Z', { sample: true }) },
  { usedBy: 'Rolling beta', provenance: prov('coingecko', cg, '2026-12-11T14:31:00Z', '2026-12-09T00:00:00Z') },
  { usedBy: 'Rolling beta', provenance: prov('fred', '/fred/series/observations', '2026-12-11T14:31:00Z', '2026-12-09T00:00:00Z', { cleaning: [{ kind: 'calendar_align', count: 3, detail: 'x' }] }) },
  { usedBy: 'Regime shading', provenance: prov('derived', 'lattice_quant', '2026-12-11T14:31:00Z', '2026-12-11T00:00:00Z') },
];

describe('API calls panel (UI-11)', () => {
  it('groups by source and endpoint, CoinGecko first, and leaves Lattice’s own computations out', () => {
    const rows = callRows(usages);
    expect(rows.map((r) => `${r.source} ${r.endpoint}`)).toEqual([`coingecko ${cg}`, 'fred /fred/series/observations']);
    expect(rows[0].usedBy).toEqual(['BTC price', 'Rolling beta']);
    expect(rows[0].fetchedAt).toBe('2026-12-11T14:31:00Z'); // the latest fetch
    expect(rows[0].asOf).toBe('2026-12-11T00:00:00Z'); // the latest as-of
    expect(rows[0].sample).toBe(true);
    expect(rows[1].cleaningSteps).toBe(1);
    expect(rows.every((r) => r.count === null)).toBe(true);
    expect(derivedCount(usages)).toBe(1);
  });

  it('merges counts from the API call log when it has one', () => {
    const rows = callRows(usages, [
      { source: 'coingecko', endpoint: cg, count: 12, lastAt: '2026-12-11T14:31:05Z' },
      { source: 'coingecko', endpoint: '/not/on/screen', count: 3, lastAt: '2026-12-11T14:00:00Z' },
    ]);
    expect(rows.map((r) => r.count)).toEqual([12, null]);
    expect(rows).toHaveLength(2); // calls not behind anything on screen are not listed
  });

  it('counts failures, totals the log, and lists calls behind nothing on screen apart', () => {
    const log = [
      { source: 'coingecko', endpoint: cg, count: 3, lastAt: 't3', calls: [{ time: 't3', status: 'ok', fed: 'Chart series' }, { time: 't2', status: 429, fed: 'Chart series' }, { time: 't1', status: 'ok', fed: 'compass' }] },
      { source: 'coingecko', endpoint: '/onchain/networks/solana/tokens/{address}/info', count: 20, lastAt: 't9', calls: Array.from({ length: 20 }, (_, i) => ({ time: `t${i}`, status: i < 12 ? 404 : 'ok', fed: 'On-chain screen' })) },
    ];
    const rows = callRows(usages, log);
    expect(rows.find((r) => r.endpoint === cg)).toMatchObject({ count: 3, failed: 1 });
    expect(logTotals(log)).toEqual({ calls: 23, failed: 13, replayed: 0 });
    expect(logTotals(null)).toBeNull();
    // Snapshot mode: calls replayed from the recorded archive answered; none of them failed.
    const snap = [{ source: 'coingecko', endpoint: '/coins/{id}/market_chart/range', count: 2, calls: [{ time: 't', status: 'snapshot', fed: 'model_fit' }, { time: 't', status: 'snapshot', fed: 'model_fit' }] }];
    expect(logTotals(snap as never)).toEqual({ calls: 2, failed: 0, replayed: 2 });
    expect(offScreenCalls(log, rows)).toEqual([
      { source: 'coingecko', endpoint: '/onchain/networks/solana/tokens/{address}/info', count: 20, failed: 12, lastFailure: '404', feeds: ['On-chain screen'] },
    ]);
  });

  it('counts per source and names the screen', () => {
    expect(callsBySource(callRows(usages))).toEqual([
      { source: 'coingecko', n: 1 },
      { source: 'fred', n: 1 },
    ]);
    expect([screenOf('/app'), screenOf('/app/onchain'), screenOf('/lab'), screenOf('/')]).toEqual(['workstation', 'workstation', 'lab', 'other']);
  });
});

describe('live wallet reads', () => {
  it('marks a feed live when any value on screen from it was read live', () => {
    const balances = '/onchain/wallets/{address}/balances';
    const rows = callRows([
      { usedBy: 'Wallet holdings', provenance: prov('coingecko', balances, '2026-12-14T10:00:00Z', '2026-12-14T10:00:00Z'), live: true },
      { usedBy: 'Wallet stress replay', provenance: prov('coingecko', balances, '2026-12-14T10:00:00Z', '2026-12-14T10:00:00Z') },
      { usedBy: 'BTC price', provenance: prov('coingecko', cg, '2026-12-11T14:00:00Z', '2026-12-11T00:00:00Z') },
    ]);
    expect(rows.find((r) => r.endpoint === balances)?.live).toBe(true);
    expect(rows.find((r) => r.endpoint === cg)?.live).toBe(false);
  });
});
