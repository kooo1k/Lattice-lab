import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import { byEvidence, cellKey, correctionSummary, linkLabel, regimeMapAssets, regimeMapCsv, regimeMapTable, significanceNote, significant, type RegimeMapPoint } from './regimeMap';

const result = {
  params: { driver: 'us10y_real', series: 'btc,sol' },
  payload: {
    kind: 'lens',
    lens: 'table',
    title: 'Market regime map',
    data: {
      // A column the page does not know, and a different order, must not matter.
      columns: ['asset', 'window', 'offsetDays', 'asOf', 'extra', 'beta', 'betaLo', 'betaHi', 'betaP', 'betaQ', 'correlation', 'corrLo', 'corrHi', 'corrP', 'corrQ', 'volatilityPercentile'],
      rows: [
        ['sol', 60, 0, '2026-12-11T00:00:00+00:00', 'x', -0.05, -0.17, 0.07, 0.4, 0.97, 0.8, 0.7, 0.9, 0.001, 0.002, 75],
        ['sol', 60, 30, '2026-11-11T00:00:00+00:00', 'x', 0.1, null, null, null, null, 0.6, null, null, null, null, null],
        ['btc', 60, 0, '2026-12-11T00:00:00+00:00', 'x', -0.02, -0.1, 0.06, 0.5, 0.9, null, null, null, null, null, 40],
        'junk',
      ],
    },
  },
} as unknown as StudyResult;

describe('regime map', () => {
  it('reads the regime map table by asset, window and offset', () => {
    const t = regimeMapTable(result);
    expect(t.size).toBe(3);
    expect(t.get(cellKey('sol', 60, 0))).toEqual({
      beta: { value: -0.05, lo: -0.17, hi: 0.07, p: 0.4, q: 0.97 },
      corr: { value: 0.8, lo: 0.7, hi: 0.9, p: 0.001, q: 0.002 },
      volPct: 75,
      asOf: '2026-12-11T00:00:00+00:00',
    });
    expect(t.get(cellKey('sol', 60, 30))?.beta).toEqual({ value: 0.1, lo: null, hi: null, p: null, q: null });
    expect(t.get(cellKey('btc', 60, 0))?.corr).toBeNull();
    expect(t.get(cellKey('sol', 120, 0))).toBeUndefined();
    expect(regimeMapTable(null).size).toBe(0);
    expect(regimeMapAssets(result)).toEqual(['btc', 'sol']);
  });

  it('names a direction only when the β survives correction, and flags significance at q < 0.05', () => {
    const b = (value: number, q: number | null) => ({ value, lo: null, hi: null, p: 0.01, q });
    expect(linkLabel(b(-0.4, 0.01))).toBe('falls as real yields rise');
    expect(linkLabel(b(0.1, 0.001), 'the dollar')).toBe('rises with the dollar');
    expect(linkLabel(b(0.9, 0.2))).toBe('no clear link');
    expect(linkLabel(b(0.9, null))).toBe('no clear link');
    expect(linkLabel(null)).toBeNull();
    expect(significant({ value: 1, lo: null, hi: null, p: 0.01, q: 0.049 })).toBe(true);
    expect(significant({ value: 1, lo: null, hi: null, p: 0.01, q: 0.05 })).toBe(false);
    expect(significant(null)).toBe(false);
  });

  const pt = (id: string, corr: number, beta: number, q: number | null): RegimeMapPoint => ({
    id,
    symbol: id.toUpperCase(),
    name: id,
    assetClass: 'crypto',
    corr: { value: corr, lo: null, hi: null, p: null, q: null },
    beta: { value: beta, lo: null, hi: null, p: null, q },
  });

  it('orders by evidence and exports what the table shows', () => {
    const pts = [pt('a', 0.9, -0.5, 0.2), pt('b', 0.85, -0.45, 0.001), pt('c', 0.1, 0.3, null), pt('d', 0.8, -0.6, 0.04)];
    expect([...pts].sort(byEvidence).map((p) => p.id)).toEqual(['b', 'd', 'a', 'c']);
    const csv = regimeMapCsv([pts[1]], 'us10y_real', 60).split('\n');
    expect(csv[0]).toBe('asset,class,correlation_to_btc_60,corr_lo,corr_hi,beta_to_us10y_real_60,beta_lo,beta_hi,beta_p,beta_q');
    expect(csv[1]).toBe('B,Crypto major,0.85,,,-0.45,,,,0.001');
  });

  it('counts the assets tested at a window and how many pass the correction', () => {
    const e = (q: number | null) => ({ value: 0.1, lo: 0, hi: 0.2, p: 0.01, q });
    const pts = [
      { beta: e(0.2) },
      { beta: e(0.5) },
      { beta: e(null) },
      { beta: null },
    ] as unknown as RegimeMapPoint[];
    expect(correctionSummary(pts)).toEqual({ tested: 2, passing: 0 });
    expect(correctionSummary([...pts, { beta: e(0.01) }] as unknown as RegimeMapPoint[])).toEqual({ tested: 3, passing: 1 });
  });
});

describe('significance note', () => {
  it('says in one line how many assets survive the correction', () => {
    expect(significanceNote({ tested: 17, passing: 3 }, 60)).toBe('3 of 17 assets stay significant after correcting for 17 tests at the 60-day window (q < 0.05).');
    expect(significanceNote({ tested: 17, passing: 1 }, 30)).toContain('1 of 17 assets stays significant');
    expect(significanceNote({ tested: 17, passing: 0 }, 60)).toBe('No asset passes after correcting for 17 tests at the 60-day window.');
    expect(significanceNote({ tested: 0, passing: 0 }, 60)).toBe('');
  });
});
