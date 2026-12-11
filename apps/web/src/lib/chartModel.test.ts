import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { OverlayPayload, PanePayload, StudyResult } from '@contracts';
import { allBreaks, buildChartModel, toPoints, unionTimes, valueAt, valueAtOrBefore } from './chartModel';
import { isoToSec } from './time';

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../contracts/fixtures/${name}.json`, import.meta.url)), 'utf8')) as T;

describe('chart model (BL-04)', () => {
  it('sorts, dedupes and drops non-finite points', () => {
    const pts = toPoints([
      ['2026-01-02T00:00:00Z', 2],
      ['2026-01-01T00:00:00Z', 1],
      ['2026-01-02T00:00:00Z', 3],
      ['2026-01-03T00:00:00Z', Number.NaN],
      ['bad', 4],
    ]);
    expect(pts.map((p) => p.value)).toEqual([1, 3]);
  });

  it('builds panes from fixtures and attaches regime shading and the break marker to the first pane', () => {
    const beta = fixture<StudyResult>('study_rolling_beta');
    const reg = fixture<StudyResult>('study_regime_shading');
    const model = buildChartModel(
      [{ id: 'p1', studyId: beta.studyId, payload: beta.payload as PanePayload }],
      [{ studyId: reg.studyId, payload: reg.payload as OverlayPayload }],
    );
    expect(model).toHaveLength(1);
    const pane = model[0];
    expect(pane.lines[0].band?.lo.length).toBeGreaterThan(0);
    expect(pane.shading.map((s) => s.state)).toEqual(['calm', 'normal', 'stressed']);
    expect(allBreaks(model)).toHaveLength(1);
    expect(pane.studyIds).toEqual(['rolling_beta', 'regime_shading']);
    const times = unionTimes(model);
    expect(times.length).toBe(pane.lines[0].points.length);
    expect(valueAt(pane.lines[0].points, times[0])).toBe(pane.lines[0].points[0].value);
  });

  it('puts compared series on the right axis and moves the pane lines left', () => {
    const pane: PanePayload = { kind: 'pane', title: 'A', lines: [{ name: 'a', points: [['2026-01-01T00:00:00Z', 1]] }] };
    const ov: OverlayPayload = { kind: 'overlay', lines: [{ name: 'b', points: [['2026-01-02T00:00:00Z', 5]] }] };
    const [p] = buildChartModel([{ id: 'x', studyId: 'level', payload: pane }], [{ studyId: 'compare_series', payload: ov, target: 'x' }]);
    expect(p.lines.map((l) => [l.name, l.scale, l.role])).toEqual([
      ['a', 'left', 'primary'],
      ['b', 'right', 'compare'],
    ]);
    expect(valueAtOrBefore(p.lines[0].points, isoToSec('2026-01-05T00:00:00Z'))?.value).toBe(1);
  });

  it('drops panes with no drawable points', () => {
    const empty: PanePayload = { kind: 'pane', title: 'E', lines: [{ name: 'e', points: [] }] };
    expect(buildChartModel([{ id: 'e', studyId: 'level', payload: empty }])).toEqual([]);
  });
});
