import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StudyResult } from '@contracts';
import { termColor, Y_COLOR } from './model';
import {
  checkResult,
  checkStat,
  checkWords,
  comparisonNote,
  diagnostic,
  equation,
  firstRegressor,
  fmtMove,
  modelCsv,
  modelPayload,
  modelRequest,
  nearestIndex,
  outsidePI,
  proveLines,
  regimeSpans,
  termLabel,
  termNote,
  WEEKEND_MODEL,
  withOutcomeLabel,
  type ModelRow,
  inputPanes,
} from './modelFit';

const result = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/fixtures/study_model_fit.json', import.meta.url)), 'utf8')) as StudyResult;
const p = modelPayload(result)!;

describe('model fit', () => {
  it('reads the model payload and builds the equation from the spec', () => {
    // The API names the outcome by its key; the page gives it a display name (withOutcomeLabel).
    expect(p.spec.y).toBe('nvdax_monday_gap');
    expect(modelPayload({ ...result, payload: { kind: 'lens' } } as unknown as StudyResult)).toBeNull();
    expect(equation(modelPayload(withOutcomeLabel(result, 'NVDA Monday gap'))!)).toEqual({
      y: 'NVDA Monday gap',
      parts: [{ symbol: 'β', name: 'NVDAx weekend move', interaction: false }],
    });
    expect(firstRegressor(p)).toEqual({ id: 'weekend', label: 'NVDAx weekend move' });
  });

  it('shades stressed runs to the midpoints with their neighbours', () => {
    const day = (d: number) => `2026-01-${String(d).padStart(2, '0')}T00:00:00Z`;
    const rows = (['calm', 'stressed', 'calm', 'stressed', 'stressed'] as const).map((regime, i) => ({ ...p.series[0], date: day(i * 2 + 1), regime })) as ModelRow[];
    const spans = regimeSpans(rows);
    expect(spans).toHaveLength(2);
    expect(spans[0]).toEqual({ from: Date.parse(day(2)), to: Date.parse(day(4)) });
    expect(spans[1].from).toBe(Date.parse(day(6)));
    expect(spans[1].to).toBe(Date.parse(day(10)));
  });

  it('keeps method notes out of term names', () => {
    expect(termLabel('Stress × weekend (QE-15 on BTC daily returns.)')).toBe('Stress × weekend');
    expect(termNote('Stress × weekend (QE-15 on BTC daily returns.)')).toBe('QE-15 on BTC daily returns.');
    expect(termLabel('NVDAx weekend move')).toBe('NVDAx weekend move');
    expect(termNote('NVDAx weekend move')).toBeNull();
  });

  it('flags misses outside the interval and finds the nearest row', () => {
    expect(outsidePI({ ...p.series[0], y: 1, piLow: 0, piHigh: 0.5 })).toBe(true);
    expect(outsidePI(p.series[0])).toBe(false);
    expect(nearestIndex(p.series, Date.parse('2026-09-15T00:00:00Z'))).toBe(1);
  });

  it('formats moves, checks and the comparison in plain words', () => {
    // Values arrive in their display unit.
    expect(fmtMove(0.63)).toBe('+0.63%');
    expect(fmtMove(-3, 'bp')).toBe('−3.0 bp');
    expect(fmtMove(-3, 'bp', 0)).toBe('−3 bp');
    expect(fmtMove(1.234, 'raw')).toBe('+1.23');
    const dw = diagnostic(p, 'durbin_watson')!;
    expect(checkWords(dw).name).toBe('Misses unrelated to the last one');
    expect(checkResult(dw)).toEqual({ text: 'No verdict', tone: 'none' });
    const d = (id: string, pass: boolean | null) => ({ ...dw, id, pass });
    expect(checkResult(d('placebo', false))).toEqual({ text: 'Fails', tone: 'fail' });
    expect(checkResult(d('bai_perron', true))).toEqual({ text: 'No break', tone: 'pass' });
    expect(checkResult(d('bai_perron', false))).toEqual({ text: 'Break found', tone: 'fail' });
    const hits = p.walkForward.points.filter((x) => x.hit).length;
    expect(checkStat(diagnostic(p, 'walk_forward')!, p)).toBe(`${hits}/${p.walkForward.points.length}`);
    expect(comparisonNote(p)).toMatch(/scores clearly best|are within 2 points/);
  });

  it('keeps test names for the Prove layer, exports rows and builds the live request', () => {
    const lines = proveLines(p).join('\n');
    expect(lines).toContain('Newey–West');
    expect(lines).toContain('Jarque–Bera');
    expect(lines).not.toContain('weekend move: %'); // a bare unit is not a method note
    const csv = modelCsv(p).split('\n');
    expect(csv[0]).toBe('date,regime,y,weekend,fitted,pi_low,pi_high,std_resid,rolling_beta,rolling_low,rolling_high');
    expect(csv).toHaveLength(15);
    const req = modelRequest('sol', ['btc', 'eth'], { window: 90, lags: 3, range: { from: '2026-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' } });
    expect(req.params.terms).toBe('[{"id":"btc"},{"id":"eth"}]');
    expect(req.params).toMatchObject({ y: 'sol', estimator: 'HAC', hacLags: 3, rollingWindow: 90 });
  });

  it('asks for the Weekend gap model exactly and names the outcome for display', () => {
    const req = modelRequest(WEEKEND_MODEL.y, WEEKEND_MODEL.terms, { lags: 3, window: 30, range: { from: '2025-12-12T00:00:00Z', to: '2026-12-11T00:00:00Z' } });
    expect(req.params.y).toBe('nvdax_monday_gap');
    expect(JSON.parse(req.params.terms)).toEqual([{ id: 'weekend', source: 'nvdax_weekend_move', label: 'NVDAx weekend move' }]);
    const live = { ...result, payload: { ...p, spec: { ...p.spec, y: 'nvdax_monday_gap' } } } as StudyResult;
    expect(modelPayload(withOutcomeLabel(live, 'NVDA Monday gap'))!.spec.y).toBe('NVDA Monday gap');
    expect(withOutcomeLabel(result, p.spec.y)).toBe(result);
  });

  it('fits the Weekend gap model on the full history and leaves the rolling window to the API', () => {
    const req = modelRequest(WEEKEND_MODEL.y, WEEKEND_MODEL.terms, { lags: WEEKEND_MODEL.lags, window: WEEKEND_MODEL.window, range: { from: WEEKEND_MODEL.from, to: '2026-12-11T00:00:00Z' } });
    expect(req.range.from).toBe('2025-06-01T00:00:00Z');
    expect(req.params).not.toHaveProperty('rollingWindow');
    expect(modelRequest('sol', ['btc'], { regime: 'calm', range: req.range }).params).toMatchObject({ regime: 'calm' });
  });

  it('groups the inputs by unit: same unit one pane, the outcome paired with its unit, never a second axis', () => {
    const p = { spec: { y: 'gap', terms: [{ id: 'a', label: 'A (%)' }, { id: 'b', label: 'B (bp)' }, { id: 'c', label: 'C (%)' }] } } as unknown as Parameters<typeof inputPanes>[0];
    const units = { y: 'pct' as const, x: (t: string) => (t === 'b' ? ('bp' as const) : ('pct' as const)) };
    const panes = inputPanes(p, units, 'Monday gap');
    expect(panes.map((g) => [g.unit, g.series.map((s) => s.label)])).toEqual([
      ['pct', ['Monday gap', 'A', 'C']],
      ['bp', ['B']],
    ]);
    expect(panes[0].series.map((s) => s.color)).toEqual([Y_COLOR, termColor(0), termColor(2)]);
    expect(panes[1].series[0].color).toBe(termColor(1));
    expect(inputPanes(p, { y: 'raw', x: units.x }, 'Y').flatMap((g) => g.series.map((s) => s.key))).toEqual(['a', 'c', 'b']);
  });
});

describe('coefficient decimals', () => {
  it('keeps 2 for ordinary sizes and adds decimals for fine-scale coefficients', async () => {
    const { coefDigits } = await import('./modelFit');
    expect(coefDigits(-0.11, 0.03)).toBe(2);
    expect(coefDigits(-1.14, 0.58)).toBe(2);
    expect(coefDigits(1.46e-5, 7.9e-4)).toBe(5);
    expect(coefDigits(-1.55e-6, -3.3e-7)).toBe(7);
    expect(coefDigits(1.31)).toBe(2);
    expect(coefDigits(0.0009)).toBe(5);
    expect(coefDigits(null, null)).toBe(2);
  });
});
