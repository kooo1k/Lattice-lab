import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import type { LedgerRun } from './api';
import { compareResults, correctionWords, paramWords, pipeline, plainHypothesis, questions, survivors } from './ledger';

const run = (over: Partial<LedgerRun>): LedgerRun => ({
  id: 1,
  studyId: 'weekend_gap',
  params: { asset: 'nvdax' },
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
  it('counts each test once and only when its workspace q clears 5%', () => {
    const runs = [run({ id: 3 }), run({ id: 2 }), run({ id: 1, studyId: 'model_fit', workspaceQ: 0.2 }), run({ id: 4, studyId: 'regime_shading', workspaceQ: null })];
    expect(survivors(runs)).toBe(1);
  });

  it('opens each stage only after the one before it passes: Hypothesis → Robustness → Out of sample → Monitored', () => {
    const fit = (over: Partial<LedgerRun>) => run({ studyId: 'model_fit', params: { y: 'nvdax_monday_gap' }, ...over });
    expect(pipeline(fit({ verdict: 'not_significant' }), []).map((s) => s.state)).toEqual(['failed', 'locked', 'locked', 'locked']);
    expect(pipeline(fit({ workspaceQ: 0.3 }), []).map((s) => s.state)).toEqual(['passed', 'failed', 'locked', 'locked']);
    expect(pipeline(fit({}), []).map((s) => s.name)).toEqual(['Hypothesis', 'Robustness', 'Out of sample', 'Monitored']);
    // A held-out test on the same asset passes: out of sample passes and monitoring is next.
    const bt = run({ id: 9, studyId: 'signal_backtest', params: { y: 'nvdax_monday_gap' }, verdict: 'significant' });
    expect(pipeline(fit({}), [bt]).map((s) => s.state)).toEqual(['passed', 'passed', 'passed', 'next']);
    // One on another asset does not count.
    const other = run({ id: 10, studyId: 'weekend_gap', params: { asset: 'tslax' }, verdict: 'significant' });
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

describe('research notebook', () => {
  const run = (id: number, params: Record<string, unknown>, extra: Partial<LedgerRun> = {}): LedgerRun =>
    ({ id, studyId: 'model_fit', params, dataHash: 'h', codeVersion: 'v', timestamp: '2026-12-11T00:00:00Z', statistic: 'beta', p: 0.01, q: 0.01, verdict: 'significant', workspaceQ: 0.2, reproducibilityKey: null, ...extra }) as LedgerRun;

  it('groups variants of one question by study and series, or by the API question key when it sends one', () => {
    const runs = [run(3, { y: 'btc', x: 'us10y_real', window: 90 }, { hypothesis: 'later note' }), run(2, { y: 'btc', x: 'us10y_real', window: 60 }, { originalHypothesis: 'first note', hypothesis: 'first note' }), run(1, { y: 'sol', x: 'btc' })];
    const qs = questions(runs);
    expect(qs.map((q) => q.variants.map((v) => v.id))).toEqual([[3, 2], [1]]);
    expect([qs[0].note, qs[0].firstNote]).toEqual(['later note', 'first note']);
    expect(questions([run(5, { y: 'a' }, { question: 'Q1' }), run(4, { y: 'b' }, { question: 'Q1' })]).length).toBe(1);
  });

  it('says the correction in plain words', () => {
    expect(correctionWords(0.012, 0.21, 14)).toBe('raw p 0.012 → q 0.21: passes alone, not after 14 tests in this workspace');
    expect(correctionWords(0.0004, 0.01, 3)).toBe('raw p < 0.001 → q 0.010: passes alone and after 3 tests in this workspace');
    expect(correctionWords(0.4, 0.9, 3)).toBe('raw p 0.40 → q 0.90: does not pass even alone');
    expect(correctionWords(null, null, 3)).toBeNull();
  });
});
