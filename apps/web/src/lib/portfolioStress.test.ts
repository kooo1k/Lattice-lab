import type { StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import fixture from './portfolioStress.fixture.json';
import { readWalletStress } from './portfolioStress';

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
  });
  it('returns null for anything else', () => {
    expect(readWalletStress(null)).toBeNull();
    expect(readWalletStress({ payload: { kind: 'pane' }, stats: [] } as unknown as StudyResult)).toBeNull();
  });
});
