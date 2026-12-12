import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import { explain, headline, intervalReading, pythonWithContext, question, seriesGlance } from './inspector';

const fixture = (id: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../contracts/fixtures/study_${id}.json`, import.meta.url)), 'utf8')) as StudyResult;

/** A test result shaped like the live API's: nulls where the contract has optional fields. */
const granger = {
  studyId: 'granger',
  params: { x: 'us10y_real', y: 'btc', maxlags: 5 },
  range: { from: '2025-12-12T00:00:00Z', to: '2026-12-12T00:00:00Z' },
  verdict: 'not_significant',
  stats: [
    { name: 'Granger F', value: 0, ci: null, p: 1, q: 1 },
    { name: 'BIC-selected lag', value: 0, ci: null, p: null, q: null },
  ],
  payload: { kind: 'test', question: "Does X improve forecasts of Y beyond Y's own past?", statistic: { name: 'Granger F', value: 0 }, p: 1, q: 1, verdict: 'not_significant', note: 'Prediction, not causation.' },
  method: {
    model: 'granger',
    version: '0.1.0',
    formula: 'Y_t = c + sum a_j Y_(t-j) + sum b_j X_(t-j); H0: all b_j=0',
    assumptions: [
      { name: 'finite aligned UTC inputs', ok: true, detail: 'Validated before testing.' },
      { name: 'stationary inputs', ok: false, detail: 'Not established.' },
    ],
  },
  provenance: [
    { source: 'fred', endpoint: '/fred/series/observations', fetchedAt: '2026-12-11T14:31:00Z', asOf: '2026-12-09T00:00:00Z', cleaning: [{ kind: 'calendar_align', count: 248, detail: 'Aligned US10Y_real onto 248 shared dates.' }], sample: true },
  ],
  pythonSnippet: 'F, p, lag = granger_test(xy, maxlags=5)\n',
} as unknown as StudyResult;

describe('inspector (UI-03)', () => {
  it('leads with the test statistic and its p and q, tolerating nulls', () => {
    expect(headline(granger)).toEqual({ name: 'Granger F', value: 0, ci: null, p: 1, q: 1 });
    expect(question(granger)).toBe("Does X improve forecasts of Y beyond Y's own past?");
  });

  it('leads a non-test with the first stat that has an interval', () => {
    const rb = fixture('rolling_beta');
    const h = headline(rb);
    const first = rb.stats.find((s) => s.ci);
    expect(h?.name).toBe(first?.name ?? rb.stats[0]?.name);
  });

  it('reads an interval against zero', () => {
    expect(intervalReading([0.48, 0.94])).toBe('above');
    expect(intervalReading([-4.6, -2.2])).toBe('below');
    expect(intervalReading([-0.16, 0.15])).toBe('spans');
    expect(intervalReading([0.9, -0.1])).toBe('spans');
    expect(intervalReading(null)).toBeNull();
  });

  it('explains the verdict, the number, what is not established, and the data', () => {
    const e = explain(granger, (id) => id.toUpperCase());
    expect(e.verdict).toMatch(/do not distinguish/);
    expect(e.number[0]).toBe('Granger F is 0.000.');
    expect(e.number.join(' ')).toMatch(/q = 1 is the same after adjusting/);
    expect(e.caveats).toEqual(['Not established: stationary inputs. Not established.', 'Prediction, not causation.']);
    expect(e.data[0]).toBe('Y is BTC, X is US10Y_REAL.');
    expect(e.data).toContain('Aligned US10Y_real onto 248 shared dates.');
    expect(e.data.at(-1)).toMatch(/sample data/);
  });

  it('heads the Python snippet with what it was run on', () => {
    const py = pythonWithContext(granger)!;
    expect(py.split('\n').slice(0, 3)).toEqual(['# Lattice · granger v0.1.0', '# params: x=us10y_real, y=btc, maxlags=5', '# range: 2025-12-12T00:00:00Z → 2026-12-12T00:00:00Z']);
    expect(py).toContain('# data: FRED /fred/series/observations (as of 2026-12-09T00:00:00Z, sample)');
    expect(py.trimEnd().endsWith('granger_test(xy, maxlags=5)')).toBe(true);
    expect(pythonWithContext({ ...granger, pythonSnippet: undefined })).toBeNull();
  });

  it('takes the latest finite value of a series', () => {
    const s = { instrumentId: 'btc', field: 'price', freq: '1d', points: [['2026-01-01T00:00:00Z', 1], ['2026-01-02T00:00:00Z', null]], provenance: granger.provenance[0] } as never;
    expect(seriesGlance(s)).toEqual({ last: ['2026-01-01T00:00:00Z', 1], points: 2 });
  });
});
