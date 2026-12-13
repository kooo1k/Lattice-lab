import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import { backtestData, backtestRequest, costLabel, costReading, deflationWords, refusalWords } from './backtest';

const cost = (ci: [number, number], largest: number, notional = 1000) =>
  ({
    studyId: 'execution_cost',
    stats: [{ name: 'Impact per USD', value: 1e-7, ci }],
    payload: { kind: 'lens', lens: 'table', title: '', data: { rows: [['p', 'Concentrated liquidity from pool trades', notional, 2.6, 0.26, 0.25, 0.31, 0.4]], trades: 140, largestTradeUsd: largest, feeKnown: true, feeBps: 10, costLabel: 'fee 10 bp + impact at most 6.2 bp = at most 16.2 bp', unavailableReason: ci[0] <= 0 ? 'not distinguishable from zero' : null } },
  }) as unknown as StudyResult;

describe('backtest page reading', () => {
  it('asks for the weekend strategy over the full history, recorded in the weekend workspace', () => {
    const r = backtestRequest({ y: 'nvdax_monday_gap', x: 'nvdax_weekend_move', pool: 'pool1', from: '2025-06-01T00:00:00Z' }, Date.parse('2026-12-13T10:00:00Z'));
    expect(r).toMatchObject({ studyId: 'signal_backtest', workspaceId: 'weekend', params: { y: 'nvdax_monday_gap', x: 'nvdax_weekend_move' } });
    expect(r.range).toEqual({ from: '2025-06-01T00:00:00Z', to: '2026-12-13T00:00:00Z' });
  });

  it('reads the cost breakdown and the reason for a missing estimate in the API\'s words', () => {
    const c = costReading(cost([-2e-7, 4e-7], 640))!;
    expect(c).toMatchObject({ feeBps: 10, costLabel: 'fee 10 bp + impact at most 6.2 bp = at most 16.2 bp', unavailableReason: 'not distinguishable from zero' });
    expect(costReading(cost([1e-7, 4e-7], 5000))!.unavailableReason).toBeNull();
  });

  it('reads both cost levels and labels 1× from the upper one', () => {
    const lvl = (label: string, bps: number) => ({ label, referenceCostBps: bps, totalReturnPct: -1, totalReturnCi: [-2, 0.5], verdict: 'not_significant', finding: 'x' });
    const bt = {
      studyId: 'signal_backtest',
      params: { notionalUsd: 1000, capitalUsd: 10000 },
      payload: { kind: 'lens', data: { equity: [], trades: [], variantCount: 1, costRange: { lower: lvl('Pool fee only', 10), upper: lvl('Pool fee plus impact bound', 16.2), referenceNotionalUsd: 1000, finding: 'no edge at either cost level' } } },
    } as unknown as StudyResult;
    const d = backtestData(bt)!;
    expect(d.costRange).toMatchObject({ lower: { label: 'Pool fee only' }, finding: 'no edge at either cost level' });
    expect(d.exposure).toEqual({ notionalUsd: 1000, capitalUsd: 10000, positionFraction: null, label: null });
    expect(costLabel(d)).toBe('1× = pool fee plus impact bound, 16.2 bp per leg at $1,000');
  });

  it('reads only a backtest table and keeps a missing Monte Carlo as null', () => {
    expect(backtestData(cost([0, 1], 1))).toBeNull();
    const bt = { studyId: 'signal_backtest', payload: { kind: 'lens', data: { equity: [], trades: [], variantCount: 4 } } } as unknown as StudyResult;
    expect(backtestData(bt)).toMatchObject({ variantCount: 4, monteCarlo: null });
  });

  it('reads the Monte Carlo fan, loss probability and drawdown draws as the API names them', () => {
    const mc = {
      paths: 2000,
      equityFan: [{ date: '2025-09-02T13:00:00+00:00', p05: 1, p25: 2, median: 3, p75: 4, p95: 5 }],
      lossProbability: 0.5155,
      lossProbabilityCi: [0.49, 0.54],
      maxDrawdownPct: { p05: 4.1, median: 9.1, p95: 18.4, samples: [4, 9, 18] },
    };
    const bt = { studyId: 'signal_backtest', payload: { kind: 'lens', data: { equity: [], trades: [], variantCount: 1, monteCarlo: mc } } } as unknown as StudyResult;
    expect(backtestData(bt)!.monteCarlo).toMatchObject({ paths: 2000, lossProbability: 0.5155, maxDrawdownPct: { median: 9.1, samples: [4, 9, 18] } });
    expect(backtestData(bt)!.monteCarlo!.equityFan[0].median).toBe(3);
  });

  it('says no deflation was applied when one variant was tested', () => {
    expect(deflationWords(1)).toBe('1 variant tested, no deflation applied');
    expect(deflationWords(6)).toBe('Deflated for 6 variants tested');
  });

  it('explains the look-ahead refusal in plain words', () => {
    expect(refusalWords('Look-ahead: pool costs must be observed before the first held-out trade entry').title).toMatch(/before the first held-out trade/);
  });
});
