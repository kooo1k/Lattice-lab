import { describe, expect, it } from 'vitest';
import type { Series, SourceHealth } from '@contracts';
import { ageWords, cleaningRows, endpointRows, ruleName, sourceRows } from './sources';

const log = [
  { source: 'coingecko', endpoint: '/coins/{id}/market_chart/range', count: 3, lastAt: '2026-12-11T14:31:00Z', status: 'snapshot', calls: [{ time: 't', status: 'snapshot', fed: 'Chart series' }, { time: 't', status: 'snapshot', fed: 'Chart series' }, { time: 't', status: 404, fed: 'Weekend eligible assets' }] },
  { source: 'coingecko', endpoint: '/coins/{id}/market_chart/range', count: 1, lastAt: '2026-12-12T00:00:00Z', status: 'ok', calls: [{ time: 't', status: 'ok', fed: 'Hypothesis tests' }] },
  { source: 'fred', endpoint: '/fred/series/observations', count: 2, lastAt: '2026-12-11T14:31:00Z', status: 'ok' },
];

describe('sources page (step 4)', () => {
  it('merges the call log per source and endpoint and counts failures', () => {
    const eps = endpointRows(log);
    expect(eps).toHaveLength(2);
    const cg = eps.find((e) => e.source === 'coingecko')!;
    expect(cg.calls).toBe(4);
    expect(cg.failures).toBe(1);
    expect(cg.lastFailure).toBe('404');
    expect(cg.lastAt).toBe('2026-12-12T00:00:00Z');
    expect(cg.feeds).toEqual(['Chart series', 'Weekend eligible assets', 'Hypothesis tests']);
    expect(cg.replayed).toBe(true);
  });

  it('gives one row per reported source, plus sources seen only in the call log', () => {
    const health: SourceHealth[] = [{ source: 'fred', status: 'degraded', lastSuccess: '2026-12-11T14:31:00Z', freshnessSeconds: 3700, usagePct: null, feeds: ['US yields'] }];
    const rows = sourceRows(health, endpointRows(log));
    expect(rows.map((r) => r.source)).toEqual(['fred', 'coingecko']);
    expect(rows[0]).toMatchObject({ status: 'degraded', endpoints: 1, calls: 2, failures: 0 });
    expect(rows[1]).toMatchObject({ status: null, calls: 4, failures: 1 });
  });

  it('groups the cleaning steps the series report by rule', () => {
    const pv = (cleaning: { kind: string; count?: number; detail: string }[]) => ({ source: 'coingecko' as const, endpoint: '/x', fetchedAt: 'f', asOf: 'a', cleaning });
    const series = [
      { instrumentId: 'aaplx', field: 'price', freq: '1h', points: [], provenance: pv([{ kind: 'outlier_cap', count: 1, detail: 'bad tick 2025-07-03T11:00:00Z' }, { kind: 'gap_fill', count: 6, detail: 'filled' }]) },
      { instrumentId: 'btc', field: 'price', freq: '1d', points: [], provenance: pv([{ kind: 'outlier_cap', count: 1, detail: 'capped' }]) },
    ] as unknown as Series[];
    const g = cleaningRows(series, (id) => id.toUpperCase());
    expect(g.map((x) => x.kind)).toEqual(['outlier_cap', 'gap_fill']);
    expect(g[0].rows.map((r) => r.series)).toEqual(['AAPLX', 'BTC']);
    expect(g[0].rows[0].detail).toContain('2025-07-03');
    expect(ruleName('outlier_cap')).toBe('Outlier cap');
  });

  it('writes ages in words', () => {
    expect(ageWords(45)).toBe('45 s');
    expect(ageWords(3700)).toBe('1 h 1 min');
    expect(ageWords(159274)).toBe('1 d 20 h');
    expect(ageWords(null)).toBe('—');
  });
});
