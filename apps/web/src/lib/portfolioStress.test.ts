import type { StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import fixture from './portfolioStress.fixture.json';
import { readExposure, readWalletStress } from './portfolioStress';

// A portfolio_stress response from the API on its recorded fixture wallet, trimmed to two windows.
const result = fixture as unknown as StudyResult;

describe('wallet stress replay', () => {
  it('reads coverage, exclusions and windows as the API returned them', () => {
    const s = readWalletStress(result)!;
    expect(s.reference).toBe('btc');
    expect(s.coverage).toBeCloseTo(0.4656, 3);
    expect(s.portfolioUsd).toBeCloseTo(3749.13, 2);
    expect(s.excluded.map((e) => e.symbol)).toEqual(['USDC', 'USDT']);
    expect(s.windows).toHaveLength(2);
    expect(s.windows[0]).toMatchObject({ days: 325, top: { instrumentId: 'sol' } });
    expect(s.windows[0].referenceFall).toBeLessThan(0);
    expect(s.stressMean).toBeCloseTo(-0.2705, 3);
    expect(s.otherMean).toBeCloseTo(0.9483, 3);
    expect(s.test?.p).toBeCloseTo(0.0165, 3);
    expect(s.finding).toMatch(/could not be replayed/);
    expect(s.weights).toEqual([{ instrumentId: 'sol', weight: 1 }]);
    expect(s.live).toBe(false);
    expect(readWalletStress({ ...result, params: { ...result.params, dataMode: 'live' } } as StudyResult)!.live).toBe(true);
  });
  it('returns null for anything else', () => {
    expect(readWalletStress(null)).toBeNull();
    expect(readWalletStress({ payload: { kind: 'pane' }, stats: [] } as unknown as StudyResult)).toBeNull();
  });
});

describe('wallet exposure', () => {
  // exposure_xray stats as the API returned them for weights {sol: 1} against three factors.
  const xray = {
    stats: [
      { name: 'Joint factor HAC Wald chi-square', value: 253.69, ci: null, p: 1.04e-54, q: 1.04e-54 },
      { name: 'alpha', value: 0.0135, ci: [-0.238, 0.264], p: 0.916, q: null },
      { name: 'btc', value: 1.264, ci: [1.074, 1.454], p: 7.48e-39, q: 2.24e-38 },
      { name: 'us10y_real', value: -0.0179, ci: [-0.0747, 0.0389], p: 0.536, q: 0.536 },
      { name: 'In-sample R-squared', value: 0.749, ci: null, p: null, q: null },
    ],
  } as unknown as StudyResult;
  it('reads one loading per requested factor, in the order asked', () => {
    const e = readExposure(xray, ['us10y_real', 'btc', 'usd_broad'])!;
    expect(e.loadings.map((l) => l.factor)).toEqual(['us10y_real', 'btc']);
    expect(e.loadings[1]).toMatchObject({ loading: 1.264, ci: [1.074, 1.454], q: 2.24e-38 });
    expect(e.rSquared).toBe(0.749);
    expect(e.joint?.p).toBe(1.04e-54);
    expect(readExposure(xray, ['eth'])).toBeNull();
  });
});
