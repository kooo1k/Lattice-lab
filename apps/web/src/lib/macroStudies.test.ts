import type { StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import { modelSourceSeries, readEventStudy, readGarch, readRealizedVol, readStationarity, readWarnings } from './macroStudies';

const lens = (studyId: string, data: Record<string, unknown>, extra: Partial<StudyResult> = {}) =>
  ({ studyId, params: {}, stats: [], verdict: 'conditional', provenance: [], payload: { kind: 'lens', lens: 'table', title: '', data }, ...extra }) as unknown as StudyResult;

describe('event study', () => {
  it('reads each release type with its path, the cumulative test and the any-type p', () => {
    const r = lens(
      'event_study',
      {
        window: 'daily',
        offsetUnit: 'D',
        baselinePeriods: 20,
        events: [
          { type: 'cpi', label: 'CPI', n: 22, path: [{ offset: -1, abnormal: null, cumulative: 0 }, { offset: 0, abnormal: 0.7, arLow: -0.5, arHigh: 1.9, cumulative: 0.7, carLow: -0.5, carHigh: 1.9 }], cumulative: { estimate: 2.3, ciLow: 0, ciHigh: 4.7, p: 0.05, q: 0.15 } },
          { type: 'fomc', label: 'FOMC', n: 5, reason: 'Fewer than eight complete events.', path: [], cumulative: null },
        ],
      },
      { stats: [{ name: 'Any release type, Bonferroni p-value', value: 0.15, p: 0.15 }] },
    );
    const ev = readEventStudy(r)!;
    expect(ev.types.map((t) => t.type)).toEqual(['cpi', 'fomc']);
    expect(ev.types[0].path[1]).toMatchObject({ offset: 0, abnormal: 0.7, carHigh: 1.9 });
    expect(ev.types[0].cumulative).toEqual({ estimate: 2.3, low: 0, high: 4.7, p: 0.05, q: 0.15 });
    expect(ev.types[1]).toMatchObject({ reason: 'Fewer than eight complete events.', cumulative: null });
    expect(ev.anyP).toBe(0.15);
    expect(readEventStudy(lens('event_study', { rows: [] }))).toBeNull();
  });
});

describe('assumption warnings', () => {
  it('reads the JSON param, falls back to the lens data, and skips entries without a code', () => {
    const w = [{ code: 'non_stationary_input', fit: 'Reported regression', series: 'reserves', n: 300, pAdf: 0.4, pKpss: 0.01, message: 'm' }, { message: 'no code' }];
    expect(readWarnings({ params: { assumptionWarnings: JSON.stringify(w) }, payload: { kind: 'test' } } as never)).toHaveLength(1);
    expect(readWarnings(lens('rolling_beta', { assumptionWarnings: w }))[0]).toMatchObject({ series: 'reserves', pKpss: 0.01 });
    expect(readWarnings({ params: { assumptionWarnings: 'not json' }, payload: { kind: 'test' } } as never)).toEqual([]);
    expect(readWarnings(null)).toEqual([]);
  });
});

describe('stationarity', () => {
  it('reads the test, its p and the critical values', () => {
    const r = {
      studyId: 'adf',
      params: { transform: 'level', deterministic: 'c', lags: 0, criticalValues: JSON.stringify({ '5%': -2.87 }) },
      payload: { kind: 'test', statistic: { name: 'ADF', value: -0.61 }, p: 0.87 },
      verdict: 'not_significant',
    } as unknown as StudyResult;
    expect(readStationarity(r)).toMatchObject({ test: 'adf', statistic: -0.61, p: 0.87, critical: { '5%': -2.87 }, lags: 0 });
    expect(readStationarity({ ...r, studyId: 'granger' } as StudyResult)).toBeNull();
  });
});

describe('volatility', () => {
  it('reads realized estimates with the unavailable ones, and the GARCH forecast', () => {
    const rv = readRealizedVol(
      lens('realized_volatility', {
        unit: '% per daily bar',
        estimates: [{ estimator: 'close_to_close', value: 4.5, ciLow: 2.3, ciHigh: 6.4, n: 30, points: [{ date: '2026-12-10T00:00:00Z', value: 4.4 }, { date: 'x' }] }],
        unavailable: [{ estimator: 'parkinson', reason: 'Requires observed OHLC candles.' }],
      }),
    )!;
    expect(rv.estimates[0]).toMatchObject({ value: 4.5, low: 2.3, high: 6.4 });
    expect(rv.estimates[0].points).toHaveLength(1);
    expect(rv.unavailable[0].estimator).toBe('parkinson');
    const g = readGarch(
      lens('garch', {
        n: 730,
        persistence: 0.94,
        parameters: [{ parameter: 'gamma[1]', estimate: 0.12, low: 0.01, high: 0.23, p: 0.03 }],
        forecast: [{ period: 1, volatility: 5.7, ciLow: 5.7, ciHigh: 5.7, returnLow: -11.2, returnHigh: 11.1 }],
        diagnostics: [{ name: 'Jarque–Bera', stat: 206.9, p: 0 }],
      }),
    )!;
    expect(g.parameters[0]).toEqual({ name: 'gamma[1]', estimate: 0.12, low: 0.01, high: 0.23, p: 0.03 });
    expect(g.forecast[0]).toMatchObject({ period: 1, volatility: 5.7, returnLow: -11.2 });
    expect(g.persistence).toBe(0.94);
  });
});

describe('modelSourceSeries', () => {
  it('lists the outcome first and the term sources, with the API labels', () => {
    const r = {
      params: {
        y: 'nvdax_monday_gap',
        seriesMetadata: JSON.stringify({
          nvdax_monday_gap: { label: 'NVDAx Monday gap', unit: '%' },
          nvdax_weekend_move: { label: 'NVDAx weekend move', unit: '%' },
          weekend: { label: 'NVDAx weekend move', unit: '%' },
        }),
      },
      payload: { kind: 'model', spec: { y: 'nvdax_monday_gap', terms: [{ id: 'weekend' }] } },
    } as unknown as StudyResult;
    expect(modelSourceSeries(r)).toEqual([
      { id: 'nvdax_monday_gap', label: 'NVDAx Monday gap' },
      { id: 'nvdax_weekend_move', label: 'NVDAx weekend move' },
    ]);
  });
  it('is empty without metadata', () => {
    expect(modelSourceSeries(null)).toEqual([]);
  });
});
