import { describe, expect, it } from 'vitest';
import { barWidth, collides, largestOutliers, marks, placeLabels } from './density';

describe('density-aware marks', () => {
  it('switches marks above 80 points', () => {
    expect(marks(80)).toEqual({ dense: false, dotR: 3.5, dotOpacity: 1, barFrac: 0.7, stemDots: true });
    expect(marks(81)).toEqual({ dense: true, dotR: 1.6, dotOpacity: 0.8, barFrac: 0.7, stemDots: false });
    expect(barWidth(10, 40)).toBe(7);
    expect(barWidth(10, 400)).toBe(1);
  });

  it('labels at most the three largest outliers', () => {
    const v = [0.5, -3.1, 2.4, 4.0, -2.2, 1.0, 2.6];
    expect(largestOutliers(v, (x) => x, (x) => Math.abs(x) > 2)).toEqual([3, 1, 6]);
    expect(largestOutliers(v, (x) => x, () => false)).toEqual([]);
  });

  it('never keeps overlapping labels', () => {
    const kept = placeLabels([
      { key: 'a', x: 0, y: 0, w: 40, h: 12 },
      { key: 'b', x: 30, y: 4, w: 40, h: 12 },
      { key: 'c', x: 80, y: 0, w: 40, h: 12 },
    ]);
    expect(kept.map((k) => k.key)).toEqual(['a', 'c']);
  });

  it('checks one box against others that may overlap each other', () => {
    const dots = [
      { x: 0, y: 0, w: 12, h: 12 },
      { x: 4, y: 4, w: 12, h: 12 },
    ];
    expect(collides({ x: 40, y: 0, w: 20, h: 12 }, dots)).toBe(false);
    expect(collides({ x: 10, y: 0, w: 20, h: 12 }, dots)).toBe(true);
  });
});
