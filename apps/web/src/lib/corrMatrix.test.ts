import type { StudyDef, StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import { corrWindows, readCorrMatrix } from './corrMatrix';

const result = {
  studyId: 'corr_heatmap',
  payload: { kind: 'lens', lens: 'heatmap', title: 't', data: { labels: ['btc', 'eth', 'us10y_real'], matrix: [[1, 0.87, -0.03], [0.87, 1, -0.13], [-0.03, -0.13, 1]], significant: [[false, true, false], [true, false, false], [false, false, false]] } },
  stats: [
    { name: 'btc/eth rho', value: 0.87, ci: [0.78, 0.97], p: 1e-60, q: 3e-60 },
    { name: 'btc/us10y_real rho', value: -0.03, ci: [-0.24, 0.18], p: 0.79, q: 0.79 },
    { name: 'eth/us10y_real rho', value: -0.13, ci: [-0.3, 0.05], p: 0.2, q: 0.3 },
  ],
  params: { window: 60 },
} as unknown as StudyResult;

describe('correlation matrix', () => {
  it('reads each cell with its significance and the pair’s interval, p and q in either order', () => {
    const m = readCorrMatrix(result)!;
    expect(m.ids).toEqual(['btc', 'eth', 'us10y_real']);
    expect(m.window).toBe(60);
    expect(m.cells[0][1]).toMatchObject({ rho: 0.87, significant: true, ci: [0.78, 0.97], q: 3e-60 });
    expect(m.cells[2][0]).toMatchObject({ rho: -0.03, significant: false, ci: [-0.24, 0.18], p: 0.79 });
    expect(m.cells[1][1]).toMatchObject({ rho: 1, ci: null, p: null });
  });

  it('offers the correlation surface’s own windows', () => {
    const defs = [{ id: 'corr_surface', inputs: [{ name: 'window', kind: 'window', default: '30,60,120', options: null }] }] as unknown as StudyDef[];
    expect(corrWindows(defs)).toEqual([30, 60, 120]);
    expect(corrWindows([])).toEqual([]);
  });
});
