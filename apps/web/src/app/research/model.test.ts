import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import recording from '../../../public/recorded/01d9a8e942d856b14435d7380c4d8d1b560e859c87f7595739bf942f87b60bd5.json';
import { asFit, scale, specification } from './model';

const study = asFit(recording as unknown as StudyResult);
describe('research workspace', () => {
  it('sends the fitted series in order and preserves date cutoffs', () => {
    expect(specification(study)).toEqual({
      outcome: 'btc', drivers: ['us10y_real', 'reserves', 'usd_broad'],
      start: '2025-12-14', end: '2026-12-14', hac_lags: 5,
    });
  });
  it('reverses slope interval endpoints for a decrease', () => {
    const c = study.payload.coefficients[1];
    expect(scale(c, -10)).toEqual({estimate: -10*c.estimate, low: -10*c.ciHigh, high: -10*c.ciLow});
  });
  it('surfaces the engine refusal', () => {
    expect(() => asFit({...study, refusal: {reason: 'Insufficient data', observationCount: 0, minimumRequired: 30}}))
      .toThrow('Insufficient data');
  });
});
