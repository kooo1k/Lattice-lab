import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import { weekendContrast, weekendHeadline } from './weekend';

// The shape the API returned on 12 Dec 2026 for weekend_gap on NVDAx (values rounded).
const gap = {
  studyId: 'weekend_gap',
  verdict: 'conditional',
  stats: [
    { name: 'Monday-gap beta', value: 1.4086, ci: [0.8077, 1.491], p: 3.17e-10, q: 3.17e-10 },
    { name: 'Walk-forward MSE gain over pre-open persistence', value: -0.00153, ci: [-0.00319, 0.0000037], p: 0.927, q: 0.927 },
    { name: 'Incremental-link placebo p', value: 0.0714, ci: null, p: 0.0714, q: 0.0714 },
    { name: 'Incremental-direction hit rate', value: 0.3333, ci: null, p: null, q: null },
    { name: 'Complete weekends', value: 14, ci: null, p: null, q: null },
    { name: 'Held-out weekends', value: 6, ci: null, p: null, q: null },
  ],
  method: {
    assumptions: [{ name: 'adequate validation history', ok: false, detail: 'Strong verdict requires 30 complete weekends and 12 held-out weekends; shorter history is conditional.' }],
  },
} as unknown as StudyResult;

describe('weekend-gap verdict', () => {
  it('reads both halves of the result by statistic name', () => {
    const c = weekendContrast(gap)!;
    expect(c.verdict).toBe('conditional');
    expect(c.link).toEqual({ value: 1.4086, ci: [0.8077, 1.491], p: 3.17e-10 });
    expect(c.gain).toEqual({ value: -0.00153, ci: [-0.00319, 0.0000037], p: 0.927 });
    expect(c.hitRate).toBe(0.3333);
    expect([c.weekends, c.heldOut]).toEqual([14, 6]);
    expect(c.needs).toEqual({ weekends: 30, heldOut: 12 });
    expect(c.edge).toBe('none');
    expect(c.r2).toBeNull();
    expect(weekendHeadline(c)).toBe('Weekend trading tracks Monday’s open closely, but it does not predict the open any better than the price just before it.');
  });

  it('calls an edge only when the gain interval lies above zero, and needs the right study', () => {
    const better = { ...gap, stats: gap.stats.map((s) => (s.name.includes('gain') ? { ...s, value: 0.002, ci: [0.001, 0.003], p: 0.01 } : s)) } as StudyResult;
    expect(weekendContrast(better)!.edge).toBe('some');
    expect(weekendContrast({ ...gap, studyId: 'granger' } as StudyResult)).toBeNull();
    expect(weekendContrast(null)).toBeNull();
    const fit = { payload: { kind: 'model', fit: { r2: 0.973 } } } as unknown as StudyResult;
    expect(weekendContrast(gap, fit)!.r2).toBe(0.973);
  });
});
