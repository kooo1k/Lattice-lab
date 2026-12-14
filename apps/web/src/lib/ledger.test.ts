import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import type { LedgerRun } from './api';
import { compareResults, paramWords, pipeline, plainHypothesis, questionOf } from './ledger';

const run = (over: Partial<LedgerRun>): LedgerRun => ({
  id: 1,
  studyId: 'weekend_gap',
  params: { asset: 'nvdax' },
  question: '["nvdax_monday_gap","nvdax_weekend_move","weekend_gap"]',
  dataHash: 'd',
  codeVersion: 'c',
  timestamp: '2026-12-13T02:48:00Z',
  statistic: 'Monday-gap beta',
  p: 0.01,
  q: 0.01,
  verdict: 'significant',
  workspaceQ: 0.02,
  reproducibilityKey: null,
  ...over,
});

describe('research ledger', () => {
  it('reads the API question key as outcome, driver and study', () => {
    expect(questionOf({ question: '["btc","us10y_real","granger"]' })).toEqual({ outcome: 'btc', driver: 'us10y_real', studyId: 'granger' });
    expect(questionOf({ question: null })).toBeNull();
    expect(questionOf({ question: 'not json' })).toBeNull();
  });

  it('opens each stage only after the one before it passes: Hypothesis → Robustness → Out of sample → Monitored', () => {
    const fit = (over: Partial<LedgerRun>) => run({ studyId: 'model_fit', params: { y: 'nvdax_monday_gap' }, question: '["nvdax_monday_gap","nvdax_weekend_move","model_fit"]', ...over });
    expect(pipeline(fit({ verdict: 'not_significant' }), []).map((s) => s.state)).toEqual(['failed', 'locked', 'locked', 'locked']);
    expect(pipeline(fit({ workspaceQ: 0.3 }), []).map((s) => s.state)).toEqual(['passed', 'failed', 'locked', 'locked']);
    expect(pipeline(fit({}), []).map((s) => s.name)).toEqual(['Hypothesis', 'Robustness', 'Out of sample', 'Monitored']);
    // A held-out test on the same asset passes: out of sample passes and monitoring is next.
    const bt = run({ id: 9, studyId: 'signal_backtest', params: { y: 'nvdax_monday_gap' }, question: '["nvdax_monday_gap","nvdax_weekend_move","signal_backtest"]', verdict: 'significant' });
    expect(pipeline(fit({}), [bt]).map((s) => s.state)).toEqual(['passed', 'passed', 'passed', 'next']);
    // One on another asset does not count.
    const other = run({ id: 10, studyId: 'weekend_gap', params: { asset: 'tslax' }, question: '["tslax_monday_gap","tslax_weekend_move","weekend_gap"]', verdict: 'significant' });
    expect(pipeline(fit({}), [other]).map((s) => s.state)).toEqual(['passed', 'passed', 'failed', 'locked']);
    // A held-out test is its own out-of-sample evidence.
    expect(pipeline(run({}), []).map((s) => s.state)).toEqual(['passed', 'passed', 'passed', 'next']);
  });

  it('decodes the escaped hypothesis text', () => {
    expect(plainHypothesis('BTC &amp; yields: it&#x27;s &lt;negative&gt;')).toBe("BTC & yields: it's <negative>");
    expect(plainHypothesis('  ')).toBeNull();
  });

  it('names parameters in words and hides bookkeeping', () => {
    expect(paramWords({ y: 'btc', hacLags: 3, reproducibilityKey: 'x' }, (id) => (id === 'btc' ? 'Bitcoin' : id))).toBe('outcome Bitcoin · lags 3');
  });

  it('confirms a re-run only when every statistic and the verdict match', () => {
    const a = { verdict: 'significant', stats: [{ name: 'b', value: 1.2, p: 0.01 }] } as unknown as StudyResult;
    expect(compareResults(a, a)).toEqual({ status: 'match', compared: 1 });
    const b = { verdict: 'significant', stats: [{ name: 'b', value: 1.3, p: 0.01 }] } as unknown as StudyResult;
    expect(compareResults(a, b).status).toBe('differ');
  });
});

describe('parameter words for the lab spec', () => {
  it('names the series and sample instead of printing objects', () => {
    const w = paramWords({ cause: { instrumentId: 'nvdax', transform: 'weekend_return' }, sample: { from: '2025-06-01T00:00:00Z', to: '2026-12-11T23:59:59Z', freq: '1w' } }, (id) => id.toUpperCase());
    expect(w).toBe('cause NVDAX weekend return · sample 2025-06-01 to 2026-12-11');
  });
});
