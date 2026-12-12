import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import { byEvidence, closest, compassCsv, edgeRow, quadrant, significant, type CompassPoint } from './compass';

const result = {
  payload: {
    kind: 'lens',
    lens: 'table',
    title: 't',
    data: {
      columns: ['x', 'y', 'kind', 'window', 'value', 'lo', 'hi', 'p', 'q'],
      rows: [
        ['sol', 'us10y_real', 'correlation', 60, -0.07, -0.2, 0.06, 0.3, 0.9],
        ['sol', 'us10y_real', 'beta', 60, 0.5, 0.1, 0.9, 0.01, 0.02],
        ['us10y_real', 'sol', 'beta', 60, -0.05, -0.17, 0.07, 0.4, 0.97],
        ['us10y_real', 'sol', 'beta', 30, -0.09, -0.3, 0.1, 0.2, 0.5],
      ],
    },
  },
} as unknown as StudyResult;

describe('regime compass', () => {
  it('picks the asset-on-driver β (y regressed on x) and the correlation in either order', () => {
    expect(edgeRow(result, 'us10y_real', 'sol', 'beta', 60)).toEqual({ value: -0.05, lo: -0.17, hi: 0.07, p: 0.4, q: 0.97 });
    expect(edgeRow(result, 'us10y_real', 'sol', 'beta', 30)?.value).toBe(-0.09);
    expect(edgeRow(result, 'us10y_real', 'sol', 'correlation', 60)?.value).toBe(-0.07);
    expect(edgeRow(result, 'us10y_real', 'sol', 'beta', 120)).toBeNull();
    expect(edgeRow(null, 'a', 'b', 'beta', 60)).toBeNull();
  });

  it('labels quadrants against fixed lines and flags significance at q < 0.05', () => {
    expect(quadrant(0.8, -0.4)).toEqual({ key: 'br', label: 'Moves with BTC · falls as real yields rise' });
    expect(quadrant(0.2, 0.1, 'the dollar')).toEqual({ key: 'tl', label: 'Own path · rises with the dollar' });
    expect(significant({ value: 1, lo: null, hi: null, p: 0.01, q: 0.049 })).toBe(true);
    expect(significant({ value: 1, lo: null, hi: null, p: 0.01, q: 0.05 })).toBe(false);
    expect(significant(null)).toBe(false);
  });

  const pt = (id: string, corr: number, beta: number, q: number | null): CompassPoint => ({
    id,
    symbol: id.toUpperCase(),
    name: id,
    assetClass: 'crypto',
    corr: { value: corr, lo: null, hi: null, p: null, q: null },
    beta: { value: beta, lo: null, hi: null, p: null, q },
  });

  it('orders by evidence, finds the closest profiles and exports what the table shows', () => {
    const pts = [pt('a', 0.9, -0.5, 0.2), pt('b', 0.85, -0.45, 0.001), pt('c', 0.1, 0.3, null), pt('d', 0.8, -0.6, 0.04)];
    expect([...pts].sort(byEvidence).map((p) => p.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(closest(pts, 'a', { x: 1, y: 1 }, 2).map((p) => p.id)).toEqual(['b', 'd']);
    const csv = compassCsv([pts[1]], 'us10y_real', 60).split('\n');
    expect(csv[0]).toBe('asset,class,correlation_to_btc_60,corr_lo,corr_hi,beta_to_us10y_real_60,beta_lo,beta_hi,beta_p,beta_q');
    expect(csv[1]).toBe('B,Crypto major,0.85,,,-0.45,,,,0.001');
  });
});
