import { describe, expect, it } from 'vitest';
import { paramSummary, paramText } from './params';

const names: Record<string, string> = { btc: 'Bitcoin', us10y_real: '10-year TIPS yield', nvdax: 'Tokenized NVIDIA', nvdax_monday_gap: 'NVDA Monday gap', nvdax_weekend_move: 'NVDAx weekend move' };
const nameOf = (id: string) => names[id] ?? id;

describe('parameter summary', () => {
  it('reads the relationship in the workstation form and keeps settings that differ from the defaults', () => {
    const s = paramSummary({ y: 'btc', x: 'us10y_real', window: '60D', jump: 5, min_segment: 30, n_breaks: 1, workspaceQ: 0.3 }, { nameOf, defaults: { window: '60D', n_breaks: 1 } });
    expect(s.relation).toBe('Bitcoin ~ 10-year TIPS yield');
    expect(s.chips.map((c) => `${c.label} ${c.value}`)).toEqual(['jump 5', 'min segment 30']);
  });

  it('names model terms, the weekend pair, a pool, and an outcome with no driver', () => {
    expect(paramSummary({ y: 'btc', terms: [{ id: 'a', label: 'Bank reserves' }, { id: 'b', source: 'us10y_real' }], hacLags: 3 }, { nameOf }).relation).toBe('Bitcoin ~ Bank reserves + 10-year TIPS yield');
    expect(paramSummary({ asset: 'nvdax' }, { nameOf }).relation).toBe('NVDA Monday gap ~ NVDAx weekend move');
    expect(paramSummary({ pool: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', notionalUsd: 1000 }, { nameOf, poolName: () => 'AAPLx / USDC · Raydium' })).toEqual({
      relation: 'AAPLx / USDC · Raydium',
      chips: [{ key: 'notionalUsd', label: 'trade size', value: '$1,000' }],
    });
    expect(paramSummary({ y: 'btc' }, { nameOf }).relation).toBe('Bitcoin');
  });

  it('reads the lab spec without printing objects, and gives one line for comparisons', () => {
    const s = paramSummary(
      { claim: 'x', cause: { instrumentId: 'us10y_real', transform: 'diff' }, effect: { instrumentId: 'btc', transform: 'return' }, direction: 'any', alpha: 0.05, sample: { from: '2025-12-11T00:00:00Z', to: '2026-12-11T23:59:59Z', freq: '1d' } },
      { nameOf },
    );
    expect(s.relation).toBe('Bitcoin, return ~ 10-year TIPS yield, diff');
    expect(paramText(s)).toBe('Bitcoin, return ~ 10-year TIPS yield, diff · direction any · significance 5% · sample 2025-12-11 to 2026-12-11, 1d');
  });
});
