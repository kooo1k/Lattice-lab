import type { Instrument } from '@contracts';
import { describe, expect, it } from 'vitest';
import { builderFromParams, builderFromSpec, builderProblems, buildSpec, labHref, type LabBuilder } from './labSpec';

const inst = (id: string, symbol: string, assetClass: Instrument['assetClass']) => ({ id, symbol, name: symbol, assetClass }) as Instrument;
const all = [inst('btc', 'BTC', 'crypto'), inst('sol', 'SOL', 'crypto'), inst('us10y_real', 'US10Y_real', 'rate'), inst('nvdax', 'NVDAx', 'tokenized_stock')];
const base: LabBuilder = { cause: 'us10y_real', effect: 'btc', timing: 'leads', direction: 'negative', freq: '1d', from: '2025-12-01', to: '2026-12-11', alpha: 0.05 };

describe('lab test builder', () => {
  it('turns explicit controls into the API spec, with no text read', () => {
    const s = buildSpec(base, all);
    expect(s.cause).toEqual({ instrumentId: 'us10y_real', transform: 'diff' });
    expect(s.effect.transform).toBe('return');
    expect(s.direction).toBe('opposite');
    expect(s.sample).toEqual({ from: '2025-12-01T00:00:00Z', to: '2026-12-11T23:59:59Z', freq: '1d' });
    expect(s.claim).toBe('US10Y_real predicts BTC');
    expect(buildSpec({ ...base, timing: 'same' }, all).claim).not.toMatch(/predict|forecast|lead|granger|cointegrat/i);
    expect(buildSpec({ ...base, timing: 'longrun' }, all).cause.transform).toBe('level');
  });

  it('builds the weekend test on one tokenized stock, weekly, and refuses it for anything else', () => {
    const s = buildSpec({ ...base, cause: 'nvdax', timing: 'weekend', freq: '1d' }, all);
    expect([s.cause.transform, s.effect.instrumentId, s.effect.transform, s.sample.freq]).toEqual(['weekend_return', 'nvdax', 'monday_gap', '1w']);
    expect(builderProblems({ ...base, cause: 'btc', timing: 'weekend' }, all)).toContain('The weekend test needs a tokenized stock as the cause.');
    expect(builderProblems({ ...base, effect: 'us10y_real' }, all)).toContain('Pick two different series.');
    expect(builderProblems({ ...base, from: '2027-01-01' }, all).length).toBe(1);
    expect(builderProblems(base, all)).toEqual([]);
  });

  it('round-trips the controls through a link and back from a spec', () => {
    const href = labHref(base);
    expect(builderFromParams(new URL(`http://x${href}`).searchParams, { ...base, cause: 'sol', alpha: 0.1 })).toEqual(base);
    expect(builderFromParams(new URLSearchParams('timing=bogus&alpha=7'), base)).toEqual(base);
    expect(builderFromSpec(buildSpec(base, all))).toEqual(base);
  });
});
