import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { HypothesisResult, LensPayload } from '@contracts';
import { evidence, hypothesisPython, labHref, plainApiText, lagLabel, lagUnit, leadLagModel, specChips, workspaceRefs } from './hypothesis';

const result = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/fixtures/hypothesis_result.json', import.meta.url)), 'utf8')) as HypothesisResult;
const sym = (id: string) => ({ nvdax: 'NVDAx', btc: 'BTC' })[id] ?? id;

describe('hypothesis lab (HL-04, HL-06)', () => {
  it('shows the parsed spec as the design’s five chips', () => {
    const chips = specChips(result.spec, sym);
    expect(chips.map((c) => c.label)).toEqual(['Cause', 'Effect', 'Direction', 'Sample', 'Significance']);
    expect(chips[0].value).toBe('NVDAx, weekend return');
    // The horizon is the API's own wording for the Monday-open measurement, passed through unchanged.
    expect(chips[1].value).toBe(`NVDAx, Monday open gap, ${result.spec.effect.horizon}`);
    expect(chips[2].value).toBe('Same sign');
    expect(chips[3].value).toMatch(/weekly$/);
    expect(chips[4].value).toBe('5%, FDR-adjusted');
  });

  it('marks the lags that strictly clear the API band', () => {
    const m = leadLagModel(result.leadLag);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.band).toBe(0.27);
    expect(m.bars.filter((b) => b.sig).map((b) => b.lag)).toEqual([1]); // +2 is 0.27, on the band, not outside it
    expect(m.extent).toBe(0.61);
  });

  it('refuses malformed or missing profiles with a message', () => {
    expect(leadLagModel(undefined)).toMatchObject({ ok: false });
    const bad = { kind: 'lens', lens: 'leadlag', title: 'x', data: { lags: [1, 2], corr: [0.1] } } as LensPayload;
    expect(leadLagModel(bad)).toMatchObject({ ok: false, message: expect.stringMatching(/do not line up/) });
    const noBand = { ...bad, data: { lags: [0], corr: [0.2] } } as LensPayload;
    const m = leadLagModel(noBand);
    expect(m.ok && m.band).toBeNull();
    expect(m.ok && m.bars[0].sig).toBe(false);
    expect(leadLagModel({ ...bad, lens: 'scatter' } as LensPayload)).toMatchObject({ ok: false });
  });

  it('labels lags and units', () => {
    expect([lagLabel(-2), lagLabel(0), lagLabel(3)]).toEqual(['−2', '0', '+3']);
    expect(lagUnit('1w')).toBe('weeks');
    expect(lagUnit('1d', 1)).toBe('day');
  });

  it('uses the API’s counts and flags when they do not match the tests returned', () => {
    const e = evidence(result);
    expect(e.label).toBe('5 of 6 tests pass');
    expect(e.share).toBeCloseTo(5 / 6);
    expect(e.mismatch).toMatch(/reports 6 tests but returned 2/);
    expect(evidence({ ...result, total: 2, passed: 2 }).mismatch).toBeNull();
  });

  it('copies the whole analysis as Python, spec first, then each test', () => {
    const py = hypothesisPython(result);
    expect(py.startsWith('# Lattice hypothesis hyp_sample_001\n# claim: Weekend trading')).toBe(true);
    expect(py).toContain('# overall: significant (5 of 6 pass)');
    expect(py.match(/# Lattice · /g)?.length ?? 0).toBe(result.tests.filter((t) => t.pythonSnippet).length);
  });

  it('turns its tests into workspace items and a rerun link', () => {
    const refs = workspaceRefs(result);
    expect(refs.map((r) => [r.studyId, r.placement])).toEqual([
      ['weekend_gap', 'lens'],
      ['granger', 'test'],
    ]);
    expect(labHref('A & B?')).toBe('/lab?claim=A%20%26%20B%3F');
  });

  it('puts the API’s free text in plain words', () => {
    expect(plainApiText('test available: insufficient_data: at least 30 observations required')).toBe('Not run: at least 30 observations required');
    expect(plainApiText('Supply enough valid observations to compute structural_break_test: insufficient_data: at least 30 observations required', ['structural_break_test'])).toBe(
      'Supply enough valid observations to compute structural break test: at least 30 observations required',
    );
    expect(plainApiText('All required support tests must survive the battery-wide BH correction.')).toBe('All required support tests must survive the battery-wide multiple-testing correction.');
  });
});
