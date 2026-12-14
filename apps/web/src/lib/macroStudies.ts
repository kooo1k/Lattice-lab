// Readers for the quant agent's wave 1 results: the macro release event study, the stationarity tests (ADF, KPSS),
// the regression assumption warnings, realized volatility and the GARCH/GJR forecast. They only reshape what the API
// returned; nothing is computed here. A missing field reads as null and the view shows nothing for it.
import type { StudyResult } from '@contracts';

type Data = Record<string, unknown>;

function lensData(r: StudyResult | null | undefined, studyId: string): Data | null {
  if (!r || r.studyId !== studyId || r.payload.kind !== 'lens') return null;
  return r.payload.data as Data;
}
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Data => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {});

// ---------- event study ----------

export interface EventPoint {
  offset: number;
  abnormal: number | null;
  arLow: number | null;
  arHigh: number | null;
  cumulative: number | null;
  carLow: number | null;
  carHigh: number | null;
}
export interface EventType {
  type: string;
  label: string;
  n: number | null;
  /** Why the type has no estimate (fewer complete events than the API requires). */
  reason: string | null;
  path: EventPoint[];
  cumulative: { estimate: number | null; low: number | null; high: number | null; p: number | null; q: number | null } | null;
}
export interface EventStudy {
  window: string | null;
  /** "D" or "H": the step of the offsets. */
  offsetUnit: string | null;
  unit: string | null;
  baselinePeriods: number | null;
  types: EventType[];
  /** The API's p-value for "any release type" (Bonferroni across types), from the stats. */
  anyP: number | null;
}

export function readEventStudy(r: StudyResult | null | undefined): EventStudy | null {
  const d = lensData(r, 'event_study');
  if (!d || !Array.isArray(d.events)) return null;
  const types = arr(d.events).map((raw): EventType => {
    const e = obj(raw);
    const c = e.cumulative == null ? null : obj(e.cumulative);
    return {
      type: String(e.type ?? ''),
      label: str(e.label) ?? String(e.type ?? ''),
      n: num(e.n),
      reason: str(e.reason),
      path: arr(e.path).map((p) => {
        const o = obj(p);
        return {
          offset: num(o.offset) ?? 0,
          abnormal: num(o.abnormal),
          arLow: num(o.arLow),
          arHigh: num(o.arHigh),
          cumulative: num(o.cumulative),
          carLow: num(o.carLow),
          carHigh: num(o.carHigh),
        };
      }),
      cumulative: c ? { estimate: num(c.estimate), low: num(c.ciLow), high: num(c.ciHigh), p: num(c.p), q: num(c.q) } : null,
    };
  });
  const any = r?.stats.find((s) => /^Any release type/i.test(s.name));
  return {
    window: str(d.window),
    offsetUnit: str(d.offsetUnit),
    unit: str(d.unit),
    baselinePeriods: num(d.baselinePeriods),
    types,
    anyP: any?.p ?? null,
  };
}

// ---------- assumption warnings ----------

export interface AssumptionWarning {
  code: string;
  message: string;
  fit: string | null;
  series: string | null;
  n: number | null;
  minimum: number | null;
  pAdf: number | null;
  pKpss: number | null;
  pLjungBox: number | null;
  lag: number | null;
  correlation: number | null;
}

/** params.assumptionWarnings (a JSON array), else payload.data.assumptionWarnings on a lens; [] when absent. */
export function readWarnings(r: Pick<StudyResult, 'params' | 'payload'> | null | undefined): AssumptionWarning[] {
  if (!r) return [];
  let raw: unknown = null;
  const p = r.params?.assumptionWarnings;
  if (typeof p === 'string') {
    try {
      raw = JSON.parse(p);
    } catch {
      raw = null;
    }
  }
  if (!Array.isArray(raw) && r.payload?.kind === 'lens') raw = (r.payload.data as Data)?.assumptionWarnings;
  return arr(raw).flatMap((x) => {
    const w = obj(x);
    const code = str(w.code);
    if (!code) return [];
    return [
      {
        code,
        message: str(w.message) ?? '',
        fit: str(w.fit),
        series: str(w.series),
        n: num(w.n),
        minimum: num(w.minimum),
        pAdf: num(w.pAdf),
        pKpss: num(w.pKpss),
        pLjungBox: num(w.pLjungBox),
        lag: num(w.lag),
        correlation: num(w.correlation),
      },
    ];
  });
}

// ---------- stationarity tests ----------

export interface StationarityTest {
  test: 'adf' | 'kpss';
  transform: string | null;
  deterministic: string | null;
  statistic: number | null;
  p: number | null;
  lags: number | null;
  /** Critical values by level ("5%" → value). */
  critical: Record<string, number>;
  verdict: string;
}

export function readStationarity(r: StudyResult | null | undefined): StationarityTest | null {
  if (!r || (r.studyId !== 'adf' && r.studyId !== 'kpss') || r.payload.kind !== 'test') return null;
  let critical: Record<string, number> = {};
  const cv = r.params.criticalValues;
  if (typeof cv === 'string') {
    try {
      const o = obj(JSON.parse(cv));
      critical = Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (num(v) != null ? [[k, v as number]] : [])));
    } catch {
      critical = {};
    }
  }
  return {
    test: r.studyId,
    transform: str(r.params.transform),
    deterministic: str(r.params.deterministic),
    statistic: num(r.payload.statistic?.value),
    p: num(r.payload.p),
    lags: num(r.params.lags),
    critical,
    verdict: r.verdict ?? '',
  };
}

// ---------- volatility ----------

export interface VolEstimate {
  estimator: string;
  value: number | null;
  low: number | null;
  high: number | null;
  n: number | null;
  asOf: string | null;
  points: { date: string; value: number }[];
}
export interface RealizedVol {
  unit: string | null;
  estimates: VolEstimate[];
  unavailable: { estimator: string; reason: string }[];
}

export function readRealizedVol(r: StudyResult | null | undefined): RealizedVol | null {
  const d = lensData(r, 'realized_volatility');
  if (!d || !Array.isArray(d.estimates)) return null;
  return {
    unit: str(d.unit),
    estimates: arr(d.estimates).map((x) => {
      const e = obj(x);
      return {
        estimator: String(e.estimator ?? ''),
        value: num(e.value),
        low: num(e.ciLow),
        high: num(e.ciHigh),
        n: num(e.n),
        asOf: str(e.asOf),
        points: arr(e.points).flatMap((p) => {
          const o = obj(p);
          const v = num(o.value);
          return typeof o.date === 'string' && v != null ? [{ date: o.date, value: v }] : [];
        }),
      };
    }),
    unavailable: arr(d.unavailable).map((x) => ({ estimator: String(obj(x).estimator ?? ''), reason: String(obj(x).reason ?? '') })),
  };
}

export interface GarchFit {
  unit: string | null;
  n: number | null;
  asOf: string | null;
  persistence: number | null;
  parameters: { name: string; estimate: number | null; low: number | null; high: number | null; p: number | null }[];
  forecast: { period: number; volatility: number | null; low: number | null; high: number | null; returnLow: number | null; returnHigh: number | null }[];
  diagnostics: { name: string; stat: number | null; p: number | null }[];
}

export function readGarch(r: StudyResult | null | undefined): GarchFit | null {
  const d = lensData(r, 'garch');
  if (!d || !Array.isArray(d.forecast)) return null;
  return {
    unit: str(d.unit),
    n: num(d.n),
    asOf: str(d.asOf),
    persistence: num(d.persistence),
    parameters: arr(d.parameters).map((x) => {
      const o = obj(x);
      return { name: String(o.parameter ?? ''), estimate: num(o.estimate), low: num(o.low), high: num(o.high), p: num(o.p) };
    }),
    forecast: arr(d.forecast).map((x) => {
      const o = obj(x);
      return {
        period: num(o.period) ?? 0,
        volatility: num(o.volatility),
        low: num(o.ciLow),
        high: num(o.ciHigh),
        returnLow: num(o.returnLow),
        returnHigh: num(o.returnHigh),
      };
    }),
    diagnostics: arr(d.diagnostics).map((x) => {
      const o = obj(x);
      return { name: String(o.name ?? ''), stat: num(o.stat), p: num(o.p) };
    }),
  };
}

/** Hand-written names for the API's estimator ids. */
export const ESTIMATOR_NAME: Record<string, string> = {
  close_to_close: 'Close to close',
  parkinson: 'Parkinson',
  garman_klass: 'Garman–Klass',
  yang_zhang: 'Yang–Zhang',
};

/** Hand-written names for the GARCH parameters. */
export const GARCH_PARAM: Record<string, string> = {
  mu: 'Mean daily return',
  omega: 'Base variance (ω)',
  'alpha[1]': 'Reaction to the last shock (α)',
  'gamma[1]': 'Extra reaction to a fall (γ)',
  'beta[1]': 'Carry-over of variance (β)',
};

/**
 * The source series of a fitted model with the API's labels, outcome first: the keys of params.seriesMetadata that are
 * not term ids (the API lists each term under its id and under its source).
 */
export function modelSourceSeries(r: StudyResult | null): { id: string; label: string }[] {
  const raw = r?.params.seriesMetadata;
  if (typeof raw !== 'string') return [];
  let meta: Record<string, { label?: string }>;
  try {
    meta = JSON.parse(raw) as Record<string, { label?: string }>;
  } catch {
    return [];
  }
  const payload = r?.payload as { kind?: string; spec?: { y?: string; terms?: { id: string }[] } };
  const termIds = new Set((payload.spec?.terms ?? []).map((t) => t.id));
  const y = typeof r?.params.y === 'string' ? r.params.y : null;
  const ids = Object.keys(meta).filter((k) => !termIds.has(k) || k === y);
  ids.sort((a, b) => (a === y ? -1 : b === y ? 1 : 0));
  return ids.map((id) => ({ id, label: meta[id]?.label ?? id }));
}
