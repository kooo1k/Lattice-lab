import type { StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import { readFactors, readIrf, readStressReplay, readVarEs } from './riskStudies';

const lens = (studyId: string, data: Record<string, unknown>): StudyResult =>
  ({ studyId, params: {}, range: { from: '2025-01-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }, stats: [], payload: { kind: 'lens', lens: 'table', title: 't', data }, method: { model: studyId, version: '1', assumptions: [] }, provenance: [] }) as StudyResult;

describe('stretch wave 2 readers', () => {
  it('reads VaR levels with their backtest row, and nothing for another study', () => {
    const r = lens('var_es', {
      current: [{ method: 'historical', level: 0.95, var: 3.4, es: 5.1 }, { method: 'filtered', level: 0.99, var: 9.9, es: 12.2 }],
      rows: [
        ['Historical simulation', '95%', 3.4, 5.1, 30, 24, 0.2, 0.01, 0.03, 'fails'],
        ['Filtered historical simulation', '99%', 9.9, 12.2, 6, 4.8, 0.6, 0.7, 0.8, 'holds'],
      ],
      dates: ['2026-01-01T00:00:00Z'], losses: [1.2], forecasts: [{ method: 'filtered', level: 0.99, var: [9.9], hits: [] }], window: 250, tested: 1,
    });
    const v = readVarEs(r)!;
    expect(v.levels.map((l) => [l.method, l.level, l.var, l.exceedances, l.holds])).toEqual([
      ['historical', 0.95, 3.4, 30, false],
      ['filtered', 0.99, 9.9, 6, true],
    ]);
    expect(v.forecasts[0].var).toEqual([9.9]);
    expect(readVarEs(lens('stress_replay', {}))).toBeNull();
    expect(readVarEs(null)).toBeNull();
  });

  it('reads stress windows and the two loss distributions; missing fields are null', () => {
    const s = readStressReplay(lens('stress_replay', {
      windows: [{ from: 'a', to: 'b', days: 20, referenceFall: -30, total: -12, worstDay: -5 }],
      distribution: { stress: { p05: -4, p50: -0.3, n: 40 }, other: { p05: -2, n: 400 } }, holdings: ['nvdax'], weights: [1], reference: 'btc',
    }))!;
    expect(s.windows[0]).toMatchObject({ days: 20, total: -12, maxDrawdown: null });
    expect(s.stress).toMatchObject({ p05: -4, p50: -0.3, worst: null, n: 40 });
    expect(s.reference).toBe('btc');
  });

  it('reads impulse responses with the Granger rows, and factors with loadings', () => {
    const irf = readIrf(lens('var_irf', {
      names: ['x', 'y'], horizons: [1, 2], lag: 1, ic: 'aic',
      responses: [{ impulse: 'x', response: 'y', point: [0.3, 0.1], lo: [0.1, -0.1], hi: [0.5, 0.3] }],
      rows: [['x', 'y', 4.2, 0.04, 0.08, 1, 0.3, 1]],
    }))!;
    expect(irf.responses[0].point).toEqual([0.3, 0.1]);
    expect(irf.granger[0]).toEqual({ from: 'x', to: 'y', f: 4.2, p: 0.04, q: 0.08 });
    const f = readFactors(lens('pca_factors', {
      labels: ['btc', 'eth', 'sol'], explained: [0.8, 0.12, 0.08], loadings: [[0.6, 0.6, 0.5]], shrinkage: 0.02, days: 365,
      rows: [['Factor 1', 2.4, 80, 80, 40, 0.003, 0.003, 'btc +0.60']],
    }))!;
    expect(f.rows[0]).toEqual({ name: 'Factor 1', shuffled: 40, p: 0.003, q: 0.003 });
    expect(f.loadings[0]).toHaveLength(3);
  });
});

describe('refusals', () => {
  it('reads nothing from a refused study, so the generic view shows the API’s reason', () => {
    const refused = lens('pca_factors', { columns: ['Factor', 'Explained'], rows: [['Study requires at least 60 aligned observations', 0]] });
    expect(readFactors(refused)).toBeNull();
    expect(readIrf(lens('var_irf', { rows: [] }))).toBeNull();
  });
});
