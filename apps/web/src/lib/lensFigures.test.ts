import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { LensPayload, StudyResult } from '@contracts';
import { CATEGORICAL, groupStyles, lensFigure, lensTable } from './lensFigures';
import { resolveColor } from './theme';
import { densityBars } from './lensFigures';

const lensOf = (name: string) =>
  (JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../contracts/fixtures/${name}.json`, import.meta.url)), 'utf8')) as StudyResult)
    .payload as LensPayload;
// Small hand-written shapes for lens kinds the fixtures do not cover. Test inputs only; never shown to users.
const lens = (kind: LensPayload['lens'], data: Record<string, unknown>): LensPayload => ({ kind: 'lens', lens: kind, title: 't', data });

type Trace = Record<string, unknown> & { type?: string; name?: string };
const traces = (p: LensPayload) => {
  const f = lensFigure(p);
  if (f.kind !== 'plot') throw new Error(f.kind === 'error' ? f.message : 'not a plot');
  return { data: f.data as Trace[], layout: f.layout as Record<string, unknown> };
};

describe('lens figures (BL-07)', () => {
  it('keeps colour on the entity: stressed and calm keep their slots whatever the order', () => {
    const a = groupStyles(['stressed', 'calm']);
    const b = groupStyles(['calm', 'other', 'stressed']);
    expect(a.get('stressed')).toEqual(b.get('stressed'));
    expect(a.get('calm')).toEqual(b.get('calm'));
    expect(b.get('other')?.color).toBe(resolveColor(CATEGORICAL[0]));
    expect(new Set([...b.values()].map((s) => s.symbol)).size).toBe(3);
  });

  it('draws the regime scatter fixture: one marker trace per group, a fit line and slope interval per fit', () => {
    const { data } = traces(lensOf('study_regime_scatter'));
    const markers = data.filter((t) => t.mode === 'markers');
    expect(markers.map((t) => String(t.name).split(' ')[0])).toEqual(['stressed', 'calm']);
    expect(data.filter((t) => t.fill === 'toself')).toHaveLength(2);
    const fit = data.find((t) => String(t.name).startsWith('stressed fit'));
    expect(fit?.name).toContain('[−0.550, −0.260]');
  });

  it('draws the correlation surface fixture and rejects a z of the wrong shape', () => {
    const { data } = traces(lensOf('study_corr_surface'));
    expect(data[0].type).toBe('surface');
    const bad = lensFigure(lens('surface3d', { x: ['a', 'b'], y: [1], z: [[1]] }));
    expect(bad).toEqual({ kind: 'error', message: 'surface3d: z is 1×1, expected 1×2' });
  });

  it('puts fitted densities in their own panel, never on a second y-axis over the counts', () => {
    const { data, layout } = traces(
      lens('distribution', {
        bins: [
          { lo: -1, hi: 0, count: 3 },
          { lo: 0, hi: 1, count: 5 },
        ],
        fits: [{ name: 'Student-t', points: [[-1, 0.1], [0, 0.4], [1, 0.1]] }],
        markers: [{ name: 'VaR99', value: -0.9 }],
      }),
    );
    expect(data.map((t) => [t.type, t.yaxis])).toEqual([
      ['bar', 'y'],
      ['scatter', 'y2'],
    ]);
    const y = layout.yaxis as { domain: number[] };
    const y2 = layout.yaxis2 as { domain: number[]; overlaying?: string };
    expect(y2.overlaying).toBeUndefined();
    expect(y2.domain[1]).toBeLessThan(y.domain[0]);
  });

  it('colours eigenvalues above the noise edge and sorts them by rank', () => {
    const { data } = traces(lens('eigen', { eigenvalues: [0.5, 3, 1.2], mpEdge: 1.5, mpDensity: [[0.5, 0.2], [1.5, 0]] }));
    expect(data[0].y).toEqual([3, 1.2, 0.5]);
    expect((data[0].marker as { color: string[] }).color[0]).toBe(resolveColor(CATEGORICAL[0]));
    expect(data[0].name).toBe('eigenvalues (1 above the noise edge)');
  });

  it('splits a heatmap into significant and not-significant cells, honouring a cluster order', () => {
    const { data } = traces(
      lens('heatmap', {
        labels: ['a', 'b'],
        matrix: [
          [1, 0.2],
          [0.2, 1],
        ],
        significant: [
          [true, false],
          [false, true],
        ],
        order: [1, 0],
      }),
    );
    const [faint, sig] = data as { x: string[]; z: (number | null)[][] }[];
    expect(sig.x).toEqual(['b', 'a']);
    expect(sig.z).toEqual([
      [1, null],
      [null, 1],
    ]);
    expect(faint.z).toEqual([
      [null, 0.2],
      [0.2, null],
    ]);
  });

  it('draws fan and lead-lag, and reports mismatched lengths', () => {
    expect(traces(lens('fan', { t: ['a', 'b'], p05: [1, 1], p25: [2, 2], p50: [3, 3], p75: [4, 4], p95: [5, 5] })).data).toHaveLength(5);
    expect(traces(lens('leadlag', { lags: [-1, 0, 1], corr: [0.1, 0.5, 0.2], band: 0.3 })).layout.shapes).toHaveLength(2);
    expect(lensFigure(lens('leadlag', { lags: [1, 2], corr: [0.1] })).kind).toBe('error');
  });

  it('gives every lens a table view', () => {
    expect(lensTable(lensOf('study_weekend_gap')).columns).toEqual(['group', 'x', 'y']);
    const t = lensTable(lensOf('study_corr_surface'));
    expect(t.rows).toHaveLength(8);
    expect(t.rows[0]).toHaveLength(26);
    expect(lensFigure(lens('table', { columns: ['a'], rows: [[1]] }))).toEqual({ kind: 'table', columns: ['a'], rows: [[1]] });
  });

  it('draws bars at 70% of their slot up to 80, and 1px stems from zero above', () => {
    const few = densityBars({ name: 'b', x: [0, 1, 2], y: [1, -1, 2], color: '#5aa9ff', hovertemplate: '' });
    expect(few).toHaveLength(1);
    expect((few[0] as { type: string; width: number[] }).type).toBe('bar');
    expect((few[0] as { width: number[] }).width).toEqual([0.7, 0.7, 0.7]);
    const xs = Array.from({ length: 100 }, (_, i) => i);
    const many = densityBars({ name: 'b', x: xs, y: xs.map((v) => v - 50), color: xs.map((v) => (v > 90 ? 'red' : 'blue')), hovertemplate: '' });
    expect(many.map((t) => (t as { mode: string }).mode)).toEqual(['lines', 'lines']);
    const t0 = many[0] as { x: (number | null)[]; y: (number | null)[]; line: { width: number } };
    expect(t0.line.width).toBe(1);
    expect(t0.x.slice(0, 3)).toEqual([0, 0, null]);
    expect(t0.y.slice(0, 3)).toEqual([0, -50, null]);
  });
});
