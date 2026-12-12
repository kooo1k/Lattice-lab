import { describe, expect, it } from 'vitest';
import { numberTiles, readingText, stripScale } from './numberView';

describe('number view (VW-06)', () => {
  it('makes one tile per finite stat, tolerating nulls, with the reading against zero', () => {
    const tiles = numberTiles([
      { name: 'beta', value: 0.71, ci: [0.48, 0.94], p: 0.0004, q: null },
      { name: 'walk_forward_hit', value: 0.66 },
      { name: 'broken', value: Number.NaN },
      { name: 'beta_calm', value: -0.11, ci: [-0.2, 0.01] },
    ]);
    expect(tiles.map((t) => [t.name, t.reading])).toEqual([
      ['beta', 'above'],
      ['walk_forward_hit', null],
      ['beta_calm', 'spans'],
    ]);
    expect(tiles[0].q).toBeNull();
    expect(readingText(tiles[0])).toBe('interval above 0');
    expect(readingText(tiles[1])).toBeNull();
  });

  it('places the strip on a scale that always includes zero', () => {
    expect(stripScale({ value: 0.71, ci: [0.48, 0.94] })).toEqual({ lo: 0.48 / 0.94, hi: 1, value: 0.71 / 0.94, zero: 0 });
    const neg = stripScale({ value: -3.4, ci: [-4.6, -2.2] })!;
    expect(neg.zero).toBe(1);
    expect(neg.lo).toBe(0);
    const spans = stripScale({ value: 0, ci: [-1, 1] })!;
    expect([spans.lo, spans.zero, spans.hi]).toEqual([0, 0.5, 1]);
    expect(stripScale({ value: 1, ci: null })).toBeNull();
    expect(stripScale({ value: 0, ci: [0, 0] })).toEqual({ lo: 0, hi: 0, value: 0, zero: 0 });
  });
});
