// Regression workbench (v2, item 6): helpers for the model_fit result. Every number comes from the API's payload;
// these pick, place, label and format. Test names (Durbin–Watson, Jarque–Bera…) stay out of the visible labels and
// go to the inspector's Prove layer; the visible side says what each check asks in plain words.
import type { Iso, ModelPayload, StudyResult } from '@contracts';
import type { Unit } from './units';
import { termColor, Y_COLOR } from './model';

export type ModelRow = ModelPayload['series'][number];
export type Coefficient = ModelPayload['coefficients'][number];
export type Diagnostic = ModelPayload['diagnostics'][number];

export function modelPayload(r: StudyResult | null | undefined): ModelPayload | null {
  return r && r.payload.kind === 'model' ? (r.payload as ModelPayload) : null;
}

/** A term's visible name: the label without a trailing method note in brackets, which goes to the Prove layer. */
export function termLabel(label: string): string {
  return label.replace(/\s*\([^()]*\)\s*$/, '').trim() || label;
}
export function termNote(label: string): string | null {
  const m = label.match(/\(([^()]*)\)\s*$/);
  // A bare unit ("NVDAx weekend move (%)") is not a note: units show with the values.
  return m && !/^(%|bp)$/.test(m[1].trim()) ? m[1].trim() : null;
}

/** Greek symbol per coefficient in order: α for the intercept, then β, γ, δ… for terms. */
const GREEK = ['α', 'β', 'γ', 'δ', 'θ', 'λ', 'φ', 'ψ'];
export function symbolOf(index: number): string {
  return GREEK[index] ?? `b${index}`;
}

export interface EquationPart {
  symbol: string;
  name: string;
  interaction: boolean;
}

/** y = α + β·x₁ + γ·x₂ + error, as parts so the page can set the symbols in italics. */
export function equation(p: ModelPayload): { y: string; parts: EquationPart[] } {
  const parts = p.coefficients
    .filter((c) => c.term !== 'intercept')
    .map((c, i) => {
      const term = p.spec.terms.find((t) => t.id === c.term);
      return { symbol: symbolOf(i + 1), name: termLabel(term?.label ?? c.label), interaction: term?.role === 'interaction' };
    });
  return { y: p.spec.y, parts };
}

/** The first plain regressor: what the top pane and the rolling β track. */
export function firstRegressor(p: ModelPayload): { id: string; label: string } | null {
  const t = p.spec.terms.find((x) => x.role === 'regressor') ?? p.spec.terms[0];
  return t ? { id: t.id, label: termLabel(t.label) } : null;
}

/** Contiguous runs of a regime state, each widened to the midpoints with its neighbours (rows can be irregular). */
export function regimeSpans(rows: readonly ModelRow[], state: ModelRow['regime'] = 'stressed'): { from: number; to: number }[] {
  const t = rows.map((r) => Date.parse(r.date));
  const out: { from: number; to: number }[] = [];
  let start = -1;
  const half = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= t.length) return t[i] + (dir * (t.length > 1 ? Math.abs(t[1] - t[0]) : 86_400_000)) / 2;
    return (t[i] + t[j]) / 2;
  };
  rows.forEach((r, i) => {
    const on = r.regime === state;
    if (on && start < 0) start = i;
    if ((!on || i === rows.length - 1) && start >= 0) {
      const end = on ? i : i - 1;
      out.push({ from: half(start, -1), to: half(end, 1) });
      start = -1;
    }
  });
  return out;
}

export const outsidePI = (r: ModelRow) => r.y < r.piLow || r.y > r.piHigh;
export const outsideBand = (r: ModelRow, k = 2) => r.stdResid != null && Math.abs(r.stdResid) > k;

/** Index of the row nearest a time. */
export function nearestIndex(rows: readonly ModelRow[], t: number): number {
  let best = 0;
  let d = Infinity;
  rows.forEach((r, i) => {
    const di = Math.abs(Date.parse(r.date) - t);
    if (di < d) {
      d = di;
      best = i;
    }
  });
  return best;
}

export type { Unit };
/** A move already in its display unit (the API sends % or bp): signed, with the unit. */
export function fmtMove(v: number | null | undefined, unit: Unit = 'pct', digits = 2): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const s = `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(unit === 'bp' ? Math.min(digits, 1) : digits)}`;
  return unit === 'pct' ? `${s}%` : unit === 'bp' ? `${s} bp` : s;
}

export function signed(v: number | null | undefined, digits = 3): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}`;
}

/**
 * Decimals that show a coefficient and its interval to about two significant digits of the interval's width: 2 for
 * ordinary sizes, more for coefficients on a fine scale (a percent change in repo usage moves an outcome by 1e-6).
 */
export function coefDigits(...values: (number | null | undefined)[]): number {
  const finite = values.filter((v): v is number => v != null && Number.isFinite(v));
  // An interval is read by its width; a single value (an axis end) by its own size.
  const size = finite.length >= 2 ? Math.max(...finite) - Math.min(...finite) : Math.abs(finite[0] ?? 0);
  if (!(size > 0)) return 2;
  return Math.max(2, Math.min(8, 1 - Math.floor(Math.log10(size))));
}

/** What each check asks, in plain words; the test's own name goes to the Prove layer. */
const CHECK_WORDS: Record<string, { name: string; asks: string }> = {
  durbin_watson: { name: 'Misses unrelated to the last one', asks: 'near 2 is good' },
  ljung_box: { name: 'No leftover pattern', asks: 'misses do not echo over recent periods' },
  jarque_bera: { name: 'Misses look normal', asks: 'no heavy tails or skew' },
  breusch_pagan: { name: 'Steady spread', asks: 'misses are as large when the model predicts big moves' },
  bai_perron: { name: 'No structural break', asks: 'one relationship fits the whole sample' },
  placebo: { name: 'Beats shuffled data', asks: 'the fit is rare when the timing is scrambled' },
  walk_forward: { name: 'Calls direction ahead', asks: 'fitted on earlier data only' },
};
export function checkWords(d: Diagnostic): { name: string; asks: string } {
  return CHECK_WORDS[d.id] ?? { name: d.label, asks: '' };
}

export function checkResult(d: Diagnostic): { text: string; tone: 'pass' | 'fail' | 'none' } {
  if (d.pass == null) return { text: 'No verdict', tone: 'none' };
  if (d.id === 'bai_perron') return d.pass ? { text: 'No break', tone: 'pass' } : { text: 'Break found', tone: 'fail' };
  return d.pass ? { text: 'Pass', tone: 'pass' } : { text: 'Fails', tone: 'fail' };
}

/** The stat as the check reports it; walk-forward reads as hits out of calls. */
export function checkStat(d: Diagnostic, p: ModelPayload): string {
  if (d.id === 'walk_forward' && p.walkForward.points.length) {
    const hits = p.walkForward.points.filter((x) => x.hit).length;
    return `${hits}/${p.walkForward.points.length}`;
  }
  if (d.stat == null || !Number.isFinite(d.stat)) return '—';
  return Math.abs(d.stat) >= 100 ? d.stat.toFixed(0) : d.stat.toFixed(2);
}

export function diagnostic(p: ModelPayload, id: string): Diagnostic | undefined {
  return p.diagnostics.find((d) => d.id === id);
}

/** Models within 2 points of the best score: the data cannot tell them apart. */
export function comparisonNote(p: ModelPayload): string | null {
  if (p.comparison.length < 2) return null;
  const best = p.comparison.reduce((a, b) => (b.aic < a.aic ? b : a));
  const close = p.comparison.filter((c) => c !== best && c.aic - best.aic < 2);
  if (!close.length) return `${best.model} scores clearly best: the others trail by 2 points or more.`;
  return `${[best, ...close].map((c) => c.model).join(' and ')} are within 2 points: the data barely separate them.`;
}

/** The estimator in plain words; the estimator's name goes to the Prove layer. */
export function estimatorWords(p: ModelPayload): string {
  return p.spec.estimator === 'HAC'
    ? `Uncertainty allows for autocorrelation over ${p.spec.hacLags} ${p.spec.hacLags === 1 ? 'period' : 'periods'}`
    : 'Uncertainty assumes independent misses';
}

/** Methods and test names, for the inspector's Prove layer. */
export function proveLines(p: ModelPayload): string[] {
  return [
    `Estimator: ${p.spec.estimator === 'HAC' ? `OLS with Newey–West (HAC) errors, ${p.spec.hacLags} lags` : 'OLS'}.`,
    ...p.spec.terms.flatMap((t) => (termNote(t.label) ? [`${termLabel(t.label)}: ${termNote(t.label)}`] : [])),
    `Fit: n ${p.fit.n}, R² ${p.fit.r2.toFixed(3)}, adjusted R² ${p.fit.adjR2.toFixed(3)}, σ̂ ${p.fit.sigma.toPrecision(3)}, AIC ${p.fit.aic.toFixed(1)}, BIC ${p.fit.bic.toFixed(1)}.`,
    ...p.diagnostics.map((d) => `${checkWords(d).name}: ${d.label}${d.stat != null ? `, statistic ${d.stat.toPrecision(3)}` : ''}${d.p != null ? `, p ${d.p.toPrecision(2)}` : ''}. ${d.detail}`),
    `Residual autocorrelation bound ±${p.acfBound.toFixed(3)}; placebo p ${p.placebo.p.toPrecision(2)} from ${p.placebo.shuffled.length} shuffles.`,
  ];
}

export function modelCsv(p: ModelPayload): string {
  const ids = p.spec.terms.map((t) => t.id);
  const head = ['date', 'regime', 'y', ...ids, 'fitted', 'pi_low', 'pi_high', 'std_resid', 'rolling_beta', 'rolling_low', 'rolling_high'];
  const c = (v: number | string | null | undefined) => (v == null ? '' : String(v));
  const rows = p.series.map((r) => [r.date, c(r.regime), c(r.y), ...ids.map((id) => c(r.x[id])), c(r.fitted), c(r.piLow), c(r.piHigh), c(r.stdResid), c(r.rollingBeta), c(r.rollingLow), c(r.rollingHigh)]);
  return [head, ...rows].map((r) => r.join(',')).join('\n');
}

export type ModelTermSpec =
  | { id: string; label?: string; source?: string }
  /** A custom term: the API computes the formula and fits it under the label. */
  | { id: string; label: string; formula: string }
  | { id: string; label?: string; role: 'interaction'; inputs: string[] }
  | { id: string; label?: string; role: 'regime'; state: 'calm' | 'normal' | 'stressed' };

/** The request for a live fit: an outcome key and its terms (instrument ids, or the API's derived sources). */
export function modelRequest(
  y: string,
  terms: readonly (string | ModelTermSpec)[],
  opts: { window?: number; lags?: number; regime?: 'all' | 'calm' | 'stressed'; range: { from: Iso; to: Iso } },
) {
  return {
    studyId: 'model_fit',
    params: {
      y,
      terms: JSON.stringify(terms.map((t) => (typeof t === 'string' ? { id: t } : t))),
      estimator: 'HAC',
      hacLags: opts.lags ?? 5,
      regime: opts.regime ?? 'all',
      // Left out, the API picks the standard window (for a long weekend sample: a third of it, at most 60).
      ...(opts.window != null ? { rollingWindow: opts.window } : {}),
    },
    range: opts.range,
  };
}

/**
 * The Weekend gap model (BL-11): NVDA Monday gap ~ NVDAx weekend move, on the API's derived weekend series, over the
 * full history since the tokenized stocks launched (the API's own demo request starts there: 75 weekends). The
 * rolling window is left to the API, which uses a third of a long weekend sample. The stress × weekend interaction is
 * left out: the API refuses a regime term with fewer than 3 weekends on each side (09eb5c2).
 */
export const WEEKEND_MODEL = {
  y: 'nvdax_monday_gap',
  yLabel: 'NVDA Monday gap',
  terms: [{ id: 'weekend', source: 'nvdax_weekend_move', label: 'NVDAx weekend move' }] as ModelTermSpec[],
  lags: 3,
  window: undefined as number | undefined,
  /** The first weekend of tokenized NVIDIA trading the API records (its demo request starts here). */
  from: '2025-06-01T00:00:00Z',
};

/** The weekend-gap model for one tokenized stock: its Monday gap on its weekend move, named from the API's asset
 * list (symbol and underlying ticker). The series keys follow the API's `<asset>_monday_gap` convention. */
export function weekendModel(asset: string, names: { symbol: string; underlying: string }): typeof WEEKEND_MODEL {
  return {
    ...WEEKEND_MODEL,
    y: `${asset}_monday_gap`,
    yLabel: `${names.underlying} Monday gap`,
    terms: [{ id: 'weekend', source: `${asset}_weekend_move`, label: `${names.symbol} weekend move` }],
  };
}

/** The result with a display name for its outcome (the API echoes the key, e.g. nvdax_monday_gap). */
export function withOutcomeLabel(r: StudyResult, yLabel: string): StudyResult {
  const p = modelPayload(r);
  if (!p || p.spec.y === yLabel) return r;
  return { ...r, payload: { ...p, spec: { ...p.spec, y: yLabel } } };
}

/** What each variable of the recorded weekend-gap model measures, for the left panel. */
const RECORDED_DEFS: Record<string, string> = {
  y: 'The tokenized stock at the Monday open vs Friday close, %',
  weekend: 'The tokenized stock over the weekend, %',
  stress_weekend: 'The weekend move when BTC is in its high-volatility state',
};
/** `openNote` is the API's method note for how the Monday open is measured (the weekend-gap study's assumption). */
export function recordedVars(m: { yLabel: string; terms: readonly ModelTermSpec[] }, openNote?: string | null): { name: string; def: string; role: 'y' | 'x' }[] {
  return [
    { name: m.yLabel, def: openNote ? `${RECORDED_DEFS.y}. ${openNote}` : RECORDED_DEFS.y, role: 'y' },
    ...m.terms.map((t) => ({ name: t.label ?? t.id, def: RECORDED_DEFS[t.id] ?? ('role' in t && t.role === 'interaction' ? 'interaction term' : 'regressor'), role: 'x' as const })),
  ];
}

export interface InputSeries {
  key: string;
  label: string;
  color: string;
  /** 'y' for the outcome, otherwise the term id. */
  term: string;
}

/**
 * One pane per unit for the model's inputs (v2): terms of the same unit share a pane and its one axis; the outcome
 * joins the pane of its own unit (weekend move and Monday gap as paired bars per weekend). Each series keeps the
 * colour the workbench gives it. Order: the panes in the order their first term appears.
 */
export function inputPanes(
  p: ModelPayload,
  units: { y: Unit; x: (term: string) => Unit },
  yLabel: string,
  /** The outcome in a pane of its own, first, rather than beside the terms of its unit. */
  separateOutcome = false,
): { unit: Unit; series: InputSeries[] }[] {
  const panes: { unit: Unit; series: InputSeries[] }[] = [];
  p.spec.terms.forEach((t, i) => {
    const unit = units.x(t.id);
    let pane = panes.find((g) => g.unit === unit);
    if (!pane) {
      pane = { unit, series: [] };
      panes.push(pane);
    }
    pane.series.push({ key: t.id, label: termLabel(t.label), color: termColor(i), term: t.id });
  });
  const outcome: InputSeries = { key: 'y', label: yLabel, color: Y_COLOR, term: 'y' };
  if (separateOutcome) return [{ unit: units.y, series: [outcome] }, ...panes];
  const same = panes.find((g) => g.unit === units.y);
  if (same) same.series.unshift(outcome);
  return panes;
}
