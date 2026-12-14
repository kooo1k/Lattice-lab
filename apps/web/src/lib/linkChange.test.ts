import type { StudyResult } from '@contracts';
import { describe, expect, it } from 'vitest';
import { linkMetric, readLinkChange } from './linkChange';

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
