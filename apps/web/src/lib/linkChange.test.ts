import type { StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import { linkMetric, linkWindow, readLinkChange, runLink } from './linkChange';

const latest = {
  date: '2026-12-09T00:00:00+00:00',
  previous: { from: '2026-06-17T00:00:00+00:00', to: '2026-09-11T00:00:00+00:00', estimate: 0.026, ci: [-0.11, 0.16], p: 0.7 },
  current: { from: '2026-09-14T00:00:00+00:00', to: '2026-12-09T00:00:00+00:00', estimate: -0.017, ci: [-0.14, 0.1], p: 0.78 },
  change: -0.044,
  ci: [-0.22, 0.13],
  p: 0.63,
  status: 'unchanged',
  directionReversed: false,
};
const result = (data: unknown, params: Record<string, string | number> = { metric: 'beta', window: 60 }) =>
  ({ payload: { kind: 'lens', lens: 'table', title: 'Has the link changed?', data }, params }) as unknown as StudyResult;

describe('link change', () => {
  it('reads the latest comparison', () => {
    const c = readLinkChange(result({ latest, finding: 'The beta difference was not distinguishable from zero in the latest windows.' }));
    expect(c).toMatchObject({ metric: 'beta', window: 60, change: -0.044, ci: [-0.22, 0.13], p: 0.63, status: 'unchanged', directionReversed: false });
    expect(c?.previous.estimate).toBe(0.026);
    expect(c?.current.ci).toEqual([-0.14, 0.1]);
    expect(c?.finding).toMatch(/not distinguishable/);
  });
  it('refuses an unknown status or a missing window', () => {
    expect(readLinkChange(result({ latest: { ...latest, status: 'sideways' } }))).toBeNull();
    expect(readLinkChange(result({ latest: { ...latest, current: null } }))).toBeNull();
    expect(readLinkChange(null)).toBeNull();
  });
  it('compares correlations for correlation studies', () => {
    expect(linkMetric('rolling_corr_multi')).toBe('correlation');
    expect(linkMetric('corr_surface')).toBe('correlation');
    expect(linkMetric('granger')).toBe('beta');
  });
});

describe('the link a run tested', () => {
  it('reads x and y, a weekend-gap asset, or a one-regressor model', () => {
    expect(runLink('rolling_beta', { x: 'us10y_real', y: 'btc' })).toEqual({ x: 'us10y_real', y: 'btc', weekly: false });
    expect(runLink('weekend_gap', { asset: 'nvdax' })).toEqual({ x: 'nvdax_weekend_move', y: 'nvdax_monday_gap', weekly: true });
    const terms = [{ id: 'weekend', label: 'NVDAx weekend move', source: 'nvdax_weekend_move' }];
    expect(runLink('model_fit', { y: 'nvdax_monday_gap', terms })).toEqual({ x: 'nvdax_weekend_move', y: 'nvdax_monday_gap', weekly: true });
    expect(runLink('model_fit', { y: 'btc', terms: JSON.stringify([{ id: 'eth' }]) })).toEqual({ x: 'eth', y: 'btc', weekly: false });
  });
  it('names no link for one series, several regressors or a custom formula', () => {
    expect(runLink('regime_shading', { y: 'btc' })).toBeNull();
    expect(runLink('model_fit', { y: 'btc', terms: [{ id: 'eth' }, { id: 'sol' }] })).toBeNull();
    expect(runLink('model_fit', { y: 'btc', terms: [{ id: 'custom1', label: 'S', formula: 'eth_ret' }] })).toBeNull();
    expect(runLink('granger', { x: 'btc', y: 'btc' })).toBeNull();
  });
  it('fits two complete weekly windows in the run sample', () => {
    // 2025-06-01 to 2026-12-11: 79 weeks, about 71 usable weekends, so two half-year windows fit.
    expect(linkWindow({ weekly: true }, { from: '2025-06-01T00:00:00Z', to: '2026-12-11T14:31:00Z' })).toBe(26);
    // Six months: 26 weeks, about 23 usable, so two windows of 11.
    expect(linkWindow({ weekly: true }, { from: '2026-06-11T00:00:00Z', to: '2026-12-11T00:00:00Z' })).toBe(11);
    expect(linkWindow({ weekly: true }, null)).toBe(26);
    expect(linkWindow({ weekly: false }, { from: '2026-06-11T00:00:00Z', to: '2026-12-11T00:00:00Z' })).toBe(60);
  });
});
