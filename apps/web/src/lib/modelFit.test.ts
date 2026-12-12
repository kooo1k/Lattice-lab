import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import {
  checkResult,
  checkStat,
  checkWords,
  comparisonNote,
  diagnostic,
  equation,
  firstRegressor,
  fmtMove,
  modelCsv,
  modelPayload,
  modelRequest,
  nearestIndex,
  outsidePI,
  proveLines,
  regimeSpans,
} from './modelFit';

const result = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/fixtures/study_model_fit.json', import.meta.url)), 'utf8')) as StudyResult;
const p = modelPayload(result)!;

describe('model fit', () => {
  it('reads the model payload and builds the equation from the spec', () => {
    expect(p.spec.y).toBe('NVDA Monday gap');
    expect(modelPayload({ ...result, payload: { kind: 'lens' } } as unknown as StudyResult)).toBeNull();
    expect(equation(p)).toEqual({
      y: 'NVDA Monday gap',
      parts: [
        { symbol: 'β', name: 'NVDAx weekend move', interaction: false },
        { symbol: 'γ', name: 'Stress × weekend', interaction: true },
      ],
    });
    expect(firstRegressor(p)).toEqual({ id: 'weekend', label: 'NVDAx weekend move' });
  });

  it('shades stressed runs to the midpoints with their neighbours', () => {
    const spans = regimeSpans(p.series);
    // 14 Sep, 28 Sep, then 9 Nov → 7 Dec: three runs.
    expect(spans).toHaveLength(3);
    const day = (s: string) => Date.parse(s);
    expect(spans[0].from).toBe((day(p.series[0].date) + day(p.series[1].date)) / 2);
    expect(spans[2].to).toBeGreaterThan(day(p.series[13].date));
  });

  it('flags misses outside the interval and finds the nearest row', () => {
    expect(outsidePI({ ...p.series[0], y: 1, piLow: 0, piHigh: 0.5 })).toBe(true);
    expect(outsidePI(p.series[0])).toBe(false);
    expect(nearestIndex(p.series, Date.parse('2026-09-15T00:00:00Z'))).toBe(1);
  });

  it('formats moves, checks and the comparison in plain words', () => {
    expect(fmtMove(0.0063)).toBe('+0.63%');
    expect(fmtMove(-0.03, 'bp')).toBe('−3 bp');
    const dw = diagnostic(p, 'durbin_watson')!;
    expect(checkWords(dw).name).toBe('Misses unrelated to the last one');
    expect(checkResult(dw)).toEqual({ text: 'No verdict', tone: 'none' });
    expect(checkResult(diagnostic(p, 'placebo')!)).toEqual({ text: 'Fails', tone: 'fail' });
    expect(checkResult(diagnostic(p, 'bai_perron')!)).toEqual({ text: 'No break', tone: 'pass' });
    expect(checkStat(diagnostic(p, 'walk_forward')!, p)).toBe('6/6');
    expect(comparisonNote(p)).toBe('Selected model scores clearly best: the others trail by 2 points or more.');
  });

  it('keeps test names for the Prove layer, exports rows and builds the live request', () => {
    const lines = proveLines(p).join('\n');
    expect(lines).toContain('Newey–West');
    expect(lines).toContain('Jarque–Bera');
    const csv = modelCsv(p).split('\n');
    expect(csv[0]).toBe('date,regime,y,weekend,stress_weekend,fitted,pi_low,pi_high,std_resid,rolling_beta,rolling_low,rolling_high');
    expect(csv).toHaveLength(15);
    const req = modelRequest('sol', ['btc', 'eth'], { window: 90, lags: 3, range: { from: '2026-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' } });
    expect(req.params.terms).toBe('[{"id":"btc"},{"id":"eth"}]');
    expect(req.params).toMatchObject({ y: 'sol', estimator: 'HAC', hacLags: 3, rollingWindow: 90 });
  });
});
