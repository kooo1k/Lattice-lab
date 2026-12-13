import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { OverlayPayload, PanePayload, StudyResult } from '@contracts';
import { allBreaks, buildChartModel, stressedRealTime, toPoints, unionTimes, valueAt, valueAtOrBefore } from './chartModel';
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

  it('puts compared series in a pane of their own, never on a second axis', () => {
    const pane: PanePayload = { kind: 'pane', title: 'A', lines: [{ name: 'a', points: [['2026-01-01T00:00:00Z', 1]] }] };
    const ov: OverlayPayload = { kind: 'overlay', lines: [{ name: 'b', points: [['2026-01-02T00:00:00Z', 5]] }] };
    const m = buildChartModel([{ id: 'x', studyId: 'level', payload: pane }], [{ studyId: 'compare_series', payload: ov, target: 'x' }]);
    expect(m.map((p) => p.lines.map((l) => [l.name, l.scale, l.role]))).toEqual([[['a', 'right', 'primary']], [['b', 'right', 'compare']]]);
    expect(valueAtOrBefore(m[0].lines[0].points, isoToSec('2026-01-05T00:00:00Z'))?.value).toBe(1);
  });

  it('gives each unit one pane: same unit shares, prices of different assets are rebased, others stay apart', () => {
    const line = (name: string, axis?: 'left') => ({ name, points: [['2026-01-01T00:00:00Z', 1] as [string, number]], ...(axis ? { axis } : {}) });
    const pane = (title: string, ...lines: ReturnType<typeof line>[]): PanePayload => ({ kind: 'pane', title, lines });
    const m = buildChartModel([
      { id: 'btc', studyId: 'level', unit: 'price', payload: pane('BTC', line('BTC')) },
      { id: 'rc1', studyId: 'rolling_corr_multi', payload: pane('Rolling correlation', line('30D'), line('90D')) },
      { id: 'res', studyId: 'level', unit: 'level:reserves', payload: pane('Reserves', line('Reserves')) },
      { id: 'eth', studyId: 'level', unit: 'price', payload: pane('ETH', line('ETH')) },
      { id: 'rc2', studyId: 'rolling_corr', payload: pane('Rolling correlation SOL', line('SOL 30D')) },
      { id: 'two', studyId: 'other', payload: pane('Two axes', line('a'), line('b', 'left')) },
    ]);
    expect(m.map((p) => [p.unit, p.lines.map((l) => l.name), p.lines.map((l) => l.scale), !!p.rebase])).toEqual([
      ['price', ['BTC', 'ETH'], ['right', 'right'], true],
      ['ρ', ['30D', '90D', 'SOL 30D'], ['right', 'right', 'right'], false],
      ['level:reserves', ['Reserves'], ['right'], false],
      ['pane:two', ['a'], ['right'], false],
      ['pane:two:left', ['b'], ['right'], false],
    ]);
    expect(new Set(m[1].lines.map((l) => l.color)).size).toBe(3);
    expect(m[0].memberIds).toEqual(['btc', 'eth']);
  });

  it('drops panes with no drawable points', () => {
    const empty: PanePayload = { kind: 'pane', title: 'E', lines: [{ name: 'e', points: [] }] };
    expect(buildChartModel([{ id: 'e', studyId: 'level', payload: empty }])).toEqual([]);
  });
});

describe('regime pane', () => {
  it('keeps one line, the stressed real-time probability, with the smoothed one only for the readout', () => {
    const line = (name: string, v: number) => ({ name, points: [['2026-12-01T00:00:00Z', v] as [string, number]], band: null, axis: null });
    const names = ['calm', 'normal', 'stressed'];
    const lines = [...names.map((n) => line(`${n} probability (filtered)`, 0.1)), ...names.map((n) => line(`${n} probability (smoothed)`, 0.9))];
    const r = stressedRealTime(lines as never)!;
    expect(r.line.name).toBe('Stressed state, real-time probability');
    expect(r.line.points[0][1]).toBe(0.1);
    expect(r.smoothed?.name).toBe('stressed probability (smoothed)');
    const model = buildChartModel(
      [{ id: 'p', studyId: 'rolling_beta', payload: { kind: 'pane', title: 'Beta', lines: [line('beta', 1)] } as never }],
      [{ studyId: 'regime_shading', target: 'p', payload: { kind: 'overlay', lines } as never }],
    );
    const pane = model.find((p) => p.studyIds.includes('regime_shading') && p.id.includes(':cmp:'))!;
    expect(pane.lines).toHaveLength(1);
    expect(pane.lines[0].companion?.points[0].value).toBe(0.9);
  });
});
