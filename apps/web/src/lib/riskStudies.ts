// Readers for the stretch-wave-2 study results (VaR/ES, stress replays, VAR impulse responses, common factors).
// They only reshape what the API returned; nothing is computed here beyond picking fields. A missing field reads as
// null and the view shows nothing for it.
import type { StudyResult } from '@contracts';

type Data = Record<string, unknown>;

function lensData(r: StudyResult | null | undefined, studyId: string): Data | null {
  if (!r || r.studyId !== studyId || r.payload.kind !== 'lens') return null;
  return r.payload.data as Data;
}
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const nums = (v: unknown): number[] => arr(v).map(num).filter((x): x is number => x != null);

export interface VarLevel {
  method: 'historical' | 'filtered';
  level: number;
  var: number | null;
  es: number | null;
  exceedances: number | null;
  expected: number | null;
  kupiecP: number | null;
  independenceP: number | null;
  q: number | null;
  holds: boolean | null;
}
export interface VarSeries {
  method: string;
  level: number;
  var: number[];
  hits: number[];
}
export interface VarEs {
  levels: VarLevel[];
  dates: string[];
  losses: number[];
  forecasts: VarSeries[];
  window: number | null;
  tested: number | null;
}

/** Rows are [method label, level, VaR, ES, exceedances, expected, Kupiec p, independence p, q, holds|fails]. */
export function readVarEs(r: StudyResult | null | undefined): VarEs | null {
  const d = lensData(r, 'var_es');
  if (!d || !Array.isArray(d.current)) return null;
  const current = arr(d.current) as Data[];
  const rows = arr(d.rows) as unknown[][];
  const levels: VarLevel[] = current.map((c, i) => {
    const row = rows.find((x) => String(x[0]).startsWith(c.method === 'filtered' ? 'Filtered' : 'Historical') && x[1] === `${Math.round(Number(c.level) * 100)}%`) ?? rows[i] ?? [];
    return {
      method: c.method === 'filtered' ? 'filtered' : 'historical',
      level: num(c.level) ?? 0,
      var: num(c.var),
      es: num(c.es),
      exceedances: num(row[4]),
      expected: num(row[5]),
      kupiecP: num(row[6]),
      independenceP: num(row[7]),
      q: num(row[8]),
      holds: row[9] === 'holds' ? true : row[9] === 'fails' ? false : null,
    };
  });
  const forecasts = (arr(d.forecasts) as Data[]).map((f) => ({ method: String(f.method), level: num(f.level) ?? 0, var: nums(f.var), hits: nums(f.hits) }));
  return { levels, dates: arr(d.dates).map(String), losses: nums(d.losses), forecasts, window: num(d.window), tested: num(d.tested) };
}

export interface StressWindow {
  from: string;
  to: string;
  days: number | null;
  referenceFall: number | null;
  total: number | null;
  worstDay: number | null;
  maxDrawdown: number | null;
}
export interface StressSide {
  p01: number | null;
  p05: number | null;
  p50: number | null;
  p95: number | null;
  worst: number | null;
  mean: number | null;
  n: number | null;
}
export interface StressReplay {
  windows: StressWindow[];
  stress: StressSide | null;
  other: StressSide | null;
  holdings: string[];
  weights: number[];
  reference: string | null;
}

const side = (v: unknown): StressSide | null => {
  if (!v || typeof v !== 'object') return null;
  const s = v as Data;
  return { p01: num(s.p01), p05: num(s.p05), p50: num(s.p50), p95: num(s.p95), worst: num(s.worst), mean: num(s.mean), n: num(s.n) };
};

export function readStressReplay(r: StudyResult | null | undefined): StressReplay | null {
  const d = lensData(r, 'stress_replay');
  if (!d || !Array.isArray(d.windows)) return null;
  const dist = (d.distribution ?? {}) as Data;
  return {
    windows: (arr(d.windows) as Data[]).map((w) => ({
      from: String(w.from),
      to: String(w.to),
      days: num(w.days),
      referenceFall: num(w.referenceFall),
      total: num(w.total),
      worstDay: num(w.worstDay),
      maxDrawdown: num(w.maxDrawdown),
    })),
    stress: side(dist.stress),
    other: side(dist.other),
    holdings: arr(d.holdings).map(String),
    weights: nums(d.weights),
    reference: typeof d.reference === 'string' ? d.reference : null,
  };
}

export interface Response {
  impulse: string;
  response: string;
  point: number[];
  lo: number[];
  hi: number[];
}
export interface GrangerRow {
  from: string;
  to: string;
  f: number | null;
  p: number | null;
  q: number | null;
}
export interface Irf {
  names: string[];
  horizons: number[];
  responses: Response[];
  granger: GrangerRow[];
  lag: number | null;
  ic: string | null;
}

export function readIrf(r: StudyResult | null | undefined): Irf | null {
  const d = lensData(r, 'var_irf');
  if (!d || !Array.isArray(d.responses) || !Array.isArray(d.names)) return null;
  return {
    names: arr(d.names).map(String),
    horizons: nums(d.horizons),
    responses: (arr(d.responses) as Data[]).map((x) => ({ impulse: String(x.impulse), response: String(x.response), point: nums(x.point), lo: nums(x.lo), hi: nums(x.hi) })),
    granger: (arr(d.rows) as unknown[][]).map((row) => ({ from: String(row[0]), to: String(row[1]), f: num(row[2]), p: num(row[3]), q: num(row[4]) })),
    lag: num(d.lag),
    ic: typeof d.ic === 'string' ? d.ic : null,
  };
}

export interface Factors {
  labels: string[];
  explained: number[];
  loadings: number[][];
  rows: { name: string; p: number | null; q: number | null; shuffled: number | null }[];
  shrinkage: number | null;
  days: number | null;
}

export function readFactors(r: StudyResult | null | undefined): Factors | null {
  const d = lensData(r, 'pca_factors');
  if (!d || !Array.isArray(d.loadings) || !Array.isArray(d.labels)) return null;
  return {
    labels: arr(d.labels).map(String),
    explained: nums(d.explained),
    loadings: arr(d.loadings).map(nums),
    rows: (arr(d.rows) as unknown[][]).map((row) => ({ name: String(row[0]), shuffled: num(row[4]), p: num(row[5]), q: num(row[6]) })),
    shrinkage: num(d.shrinkage),
    days: num(d.days),
  };
}

/** The stretch-wave-2 studies the Workstation can switch on from Model settings, in the order shown. */
export const DYNAMICS = [
  { id: 'kalman_beta', label: 'Time-varying beta', note: 'Kalman filter beside the rolling beta' },
  { id: 'var_irf', label: 'Impulse responses', note: 'how each series responds to a shock in the others' },
  { id: 'pca_factors', label: 'Common factors', note: 'shared movement across an asset group' },
] as const;
export type DynamicsId = (typeof DYNAMICS)[number]['id'];
