'use client';

// Views for the quant agent's wave 1 studies on the Macro workspace: price moves around macro releases (one card per
// release type), the regression assumption warnings, the stationarity tests and the volatility estimates. Every
// number is the API's; these only place them. The words are written by hand.
import type { StudyResult } from '@contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtNum, fmtP } from '@/lib/format';
import { plainError } from '@/lib/provenance';
import { rangeEnding } from '@/lib/regimeMap';
import { EVENT_NAME, type EventType as ReleaseType } from '@/lib/events';
import { ESTIMATOR_NAME, GARCH_PARAM, readEventStudy, readGarch, readRealizedVol, readStationarity, readWarnings, type AssumptionWarning, type EventType } from '@/lib/macroStudies';
import { formatDay } from '@/lib/time';
import { seriesMetadata } from '@/lib/units';
import { V4 } from '@/lib/theme';
import { verdictPill } from './ModelPage';
import { useReportProvenance } from './ProvenanceProvider';
import { Pending, useStudy } from './RiskStudies';
import { Term } from './Term';

const sgn = (v: number | null | undefined, d = 2) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`);
const ci = (lo: number | null, hi: number | null, d = 2) => (lo == null || hi == null ? '' : `[${sgn(lo, d)}, ${sgn(hi, d)}]`);

/** The id the event markers scroll to; a click on a marker also names its release type. */
export const RELEASE_STUDY_ID = 'release-study';
export const RELEASE_EVENT = 'lattice:release';

/** Asked for by the chart workbench, which shows the release study on its Model view: switch there, then scroll. */
export const RELEASE_OPEN_EVENT = 'lattice:release-open';
let pendingType: string | null = null;
let openers = 0;

/** Whether a page view can bring the release study on screen (the Macro workspace's charts view can). */
export function releaseStudyReachable(): boolean {
  return openers > 0;
}

/** Registers a view that switches to the release study when a marker asks for it (the Workstation's charts view). */
export function useReleaseOpener(on: boolean, open: () => void) {
  const ref = useRef(open);
  ref.current = open;
  useEffect(() => {
    if (!on) return;
    openers += 1;
    const f = () => ref.current();
    window.addEventListener(RELEASE_OPEN_EVENT, f);
    return () => {
      openers -= 1;
      window.removeEventListener(RELEASE_OPEN_EVENT, f);
    };
  }, [on]);
}

/** Called by an event marker: scroll to the release study and open that type's card (switching view if needed). */
export function showReleaseStudy(type: string): boolean {
  const el = typeof document !== 'undefined' ? document.getElementById(RELEASE_STUDY_ID) : null;
  if (!el) {
    if (!openers) return false;
    pendingType = type;
    window.dispatchEvent(new CustomEvent(RELEASE_OPEN_EVENT));
    return true;
  }
  window.dispatchEvent(new CustomEvent(RELEASE_EVENT, { detail: { type } }));
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return true;
}

// ---------- event study ----------

/** How the outcome moved around CPI, FOMC and payroll releases: a card per type, with q across the types. */
export function ReleaseStudy({ asset, name, workspaceId }: { asset: string; name: string; workspaceId: string }) {
  const load = useStudy('event_study', useMemo(() => ({ asset }), [asset]), 730, workspaceId);
  const result = load.status === 'ok' ? load.result : null;
  useReportProvenance(`events-${asset}`, useMemo(() => (result ? [{ usedBy: `Moves around releases · ${name}`, provenance: result.provenance }] : []), [result, name]));
  const ev = readEventStudy(result);
  const [flash, setFlash] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const t = (e as CustomEvent<{ type?: string }>).detail?.type ?? null;
      setFlash(t);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setFlash(null), 2400);
    };
    window.addEventListener(RELEASE_EVENT, on);
    if (pendingType) {
      // Arrived from a marker on another view: scroll here once the cards are laid out.
      const t = pendingType;
      pendingType = null;
      setTimeout(() => showReleaseStudy(t), 50);
    }
    return () => {
      window.removeEventListener(RELEASE_EVENT, on);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  const unit = ev?.offsetUnit === 'H' ? 'hour' : 'day';
  return (
    <section className="card ev-study" id={RELEASE_STUDY_ID} aria-label="Moves around releases">
      <div className="mw-card-head">
        <h2>
          Moves around <Term k="eventStudy">releases</Term>
        </h2>
        <span className="dim">
          {name} · {ev ? `${ev.window === 'hourly' ? 'hourly' : 'daily'} returns against the ${ev.baselinePeriods ?? '—'} ${unit}s before each release` : 'CPI, FOMC and payrolls'}
        </span>
        {result && verdictPill(result.verdict)}
      </div>
      <Pending load={load} what="the moves around releases" />
      {load.status === 'ok' && !ev && <p className="dim bt-pad">The API returned no release study for {name}.</p>}
      {ev && (
        <>
          <div className="ev-cards">
            {ev.types.map((t) => (
              <ReleaseCard key={t.type} t={t} unit={unit} flash={flash === t.type} />
            ))}
          </div>
          <p className="dim small bt-pad">
            Each card is the average <Term k="abnormalReturn">abnormal move</Term> of {name} over the {unit}s after a release, with its 95% interval, and the running total from the {unit}{' '}
            before. q corrects for testing {ev.types.filter((t) => t.cumulative).length} release types at once
            {ev.anyP != null ? `; any type at all: p ${fmtP(ev.anyP)} (Bonferroni)` : ''}. Release dates come from the API&rsquo;s calendar.
          </p>
        </>
      )}
    </section>
  );
}

function ReleaseCard({ t, unit, flash }: { t: EventType; unit: string; flash: boolean }) {
  const name = EVENT_NAME[t.type as ReleaseType] ?? t.label;
  const c = t.cumulative;
  const significant = c?.q != null && c.q < 0.05;
  return (
    <article className={`ev-card ev-${t.type}${flash ? ' flash' : ''}`} aria-label={`${name} releases`}>
      <header>
        <b>{name}</b>
        <span className="dim">
          {t.n ?? '—'} complete release{t.n === 1 ? '' : 's'}
        </span>
      </header>
      {t.reason || !c ? (
        <p className="dim small">{t.reason ?? 'No estimate returned for this type.'}</p>
      ) : (
        <>
          <div className="ev-total">
            <span className="ev-total-v">{sgn(c.estimate)}%</span>
            <span className="dim small">
              95% {ci(c.low, c.high)} · p {fmtP(c.p)} · q <b className={significant ? 'pos' : undefined}>{fmtP(c.q)}</b>
            </span>
          </div>
          <PathChart t={t} unit={unit} />
          <table className="mw-kv small ev-steps">
            <thead>
              <tr>
                <th>{unit === 'hour' ? 'Hour' : 'Day'}</th>
                <th>Average move</th>
                <th>Running total</th>
              </tr>
            </thead>
            <tbody>
              {t.path
                .filter((s) => s.abnormal != null)
                .map((s) => (
                  <tr key={s.offset}>
                    <th>{s.offset === 0 ? 'release' : `${s.offset > 0 ? '+' : ''}${s.offset}`}</th>
                    <td title={ci(s.arLow, s.arHigh)}>
                      {sgn(s.abnormal)}% <span className="dim">{ci(s.arLow, s.arHigh)}</span>
                    </td>
                    <td title={ci(s.carLow, s.carHigh)}>{sgn(s.cumulative)}%</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </>
      )}
    </article>
  );
}

/** The running total with its 95% band, from the period before the release (zero) to the last period. */
function PathChart({ t, unit }: { t: EventType; unit: string }) {
  const pts = t.path.filter((s) => s.cumulative != null);
  if (pts.length < 2) return null;
  const W = 420;
  const H = 110;
  const M = { l: 6, r: 6, t: 8, b: 16 };
  const vals = pts.flatMap((s) => [s.cumulative!, s.carLow ?? s.cumulative!, s.carHigh ?? s.cumulative!, 0]);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const n = pts.length;
  const sx = (i: number) => M.l + (i / (n - 1)) * (W - M.l - M.r);
  const sy = (y: number) => M.t + ((hi - y) / (hi - lo || 1)) * (H - M.t - M.b);
  const band = `M${pts.map((s, i) => `${sx(i)},${sy(s.carHigh ?? s.cumulative!)}`).join('L')}L${pts
    .map((_, i) => {
      const s = pts[n - 1 - i];
      return `${sx(n - 1 - i)},${sy(s.carLow ?? s.cumulative!)}`;
    })
    .join('L')}Z`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="ev-path" role="img" aria-label={`Running total of the move from the ${unit} before the release: ${pts.map((s) => `${s.offset} ${sgn(s.cumulative)}%`).join(', ')}`}>
      <line x1={M.l} x2={W - M.r} y1={sy(0)} y2={sy(0)} className="mf-zero" />
      <path d={band} fill={V4.band} />
      <path d={`M${pts.map((s, i) => `${sx(i)},${sy(s.cumulative!)}`).join('L')}`} fill="none" stroke={V4.fit} strokeWidth={2} />
      {pts.map((s, i) => (
        <g key={s.offset}>
          <circle cx={sx(i)} cy={sy(s.cumulative!)} r={2.5} fill={V4.fit}>
            <title>
              {s.offset === 0 ? 'Release' : `${s.offset > 0 ? '+' : ''}${s.offset} ${unit}${Math.abs(s.offset) === 1 ? '' : 's'}`}: {sgn(s.cumulative)}% {ci(s.carLow, s.carHigh)}
            </title>
          </circle>
          <text x={sx(i)} y={H - 3} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} className="mf-tick">
            {s.offset === 0 ? '0' : `${s.offset > 0 ? '+' : ''}${s.offset}`}
          </text>
        </g>
      ))}
    </svg>
  );
}

// ---------- assumption warnings ----------

function warningText(w: AssumptionWarning, nameOf: (id: string) => string): { title: string; why: string } {
  switch (w.code) {
    case 'non_stationary_input':
      return {
        title: `${w.series ? nameOf(w.series) : 'An input'} drifts`,
        why: `Its level or spread changes over time${w.pAdf != null || w.pKpss != null ? ` (ADF p ${fmtP(w.pAdf)}, KPSS p ${fmtP(w.pKpss)})` : ''}, so a link to it can appear by chance.`,
      };
    case 'too_few_observations':
      return {
        title: 'Few observations',
        why: `${w.n ?? '—'} of the ${w.minimum ?? '—'} this fit needs for firm inference; read the intervals and p-values as rough.`,
      };
    case 'heavy_residual_autocorrelation':
      return {
        title: 'Errors follow each other',
        why: `Misses ${w.lag ?? '—'} period${w.lag === 1 ? '' : 's'} apart correlate at ${fmtNum(w.correlation)} (Ljung–Box p ${fmtP(w.pLjungBox)}), so the intervals may be too narrow.`,
      };
    default:
      return { title: 'Assumption warning', why: w.message };
  }
}

/** The API's structured warnings about a regression's inputs and errors, one small line each. Nothing when none. */
export function AssumptionWarnings({
  result,
  nameOf: given = (id) => id,
  compact = false,
  weekend,
}: {
  result: Pick<StudyResult, 'params' | 'payload'> | null | undefined;
  nameOf?: (id: string) => string;
  compact?: boolean;
  weekend?: { result: StudyResult | null; term: string; label: string };
}) {
  const warnings: { warning: AssumptionWarning; title: string; why: string; fits: string[] }[] = [];
  const stationarity = new Map<string, (typeof warnings)[number]>();
  for (const study of [result, weekend?.result]) {
    if (!study) continue;
    const meta = seriesMetadata(study);
    for (const warning of readWarnings(study)) {
      const alias = weekend && warning.series === (study === result ? weekend.term : 'weekend move');
      const nameOf = (key: string) => {
        if (alias) return weekend.label;
        const id = (key === 'x' || key === 'y') && typeof study.params[key] === 'string' ? String(study.params[key]) : key;
        return meta[id]?.label?.split(',')[0] || given(id);
      };
      const entry = { warning, ...warningText(warning, nameOf), fits: warning.fit ? [warning.fit] : [] };
      if (warning.code === 'non_stationary_input' && warning.series) {
        const key = JSON.stringify([alias ? weekend.term : warning.series, entry.title, warning.n, warning.pAdf, warning.pKpss]);
        const existing = stationarity.get(key);
        if (existing) {
          if (warning.fit && !existing.fits.includes(warning.fit)) existing.fits.push(warning.fit);
          continue;
        }
        stationarity.set(key, entry);
      }
      warnings.push(entry);
    }
  }
  if (!warnings.length) return null;
  if (compact) {
    const text = warnings.map((w) => `${w.title}: ${w.why}`).join('\n');
    return (
      <span className="aw-mark" title={text} role="img" aria-label={`${warnings.length} assumption warning${warnings.length === 1 ? '' : 's'}: ${text}`}>
        !
      </span>
    );
  }
  return (
    <ul className="aw" aria-label="Assumption warnings">
      {warnings.map(({ warning: w, title, why, fits }, i) => {
        return (
          <li key={`${w.code}${w.series ?? ''}${i}`} title={w.message}>
            <span className="aw-icon" aria-hidden="true">
              !
            </span>
            <b>{title}</b> <span>{why}</span>
            {fits.length > 0 && <span className="dim"> · {fits.join(', ')}</span>}
          </li>
        );
      })}
    </ul>
  );
}

// ---------- stationarity ----------

/** ADF and KPSS on each model series, on its level and on its daily change, read together. */
export function StationarityTable({
  ids,
  nameOf,
  workspaceId,
  weekly,
}: {
  ids: string[];
  nameOf: (id: string) => string;
  workspaceId: string;
  /** Weekend series: one value a week, tested over the model's own range. */
  weekly?: { from: string; to: string };
}) {
  return (
    <div className="st-wrap">
      <table className="mw-kv small st-table">
        <thead>
          <tr>
            <th>Series</th>
            <th>Form</th>
            <th>
              <Term k="adf">ADF</Term> stat · p
            </th>
            <th>
              <Term k="kpss">KPSS</Term> stat · p
            </th>
            <th>
              <Term k="stationary">Reading</Term>
            </th>
          </tr>
        </thead>
        <tbody>
          {ids.map((id) => (
            <StationarityRows key={id} id={id} name={nameOf(id)} workspaceId={workspaceId} weekly={weekly} />
          ))}
        </tbody>
      </table>
      <p className="dim small">
        ADF starts from &ldquo;the series wanders&rdquo; (a unit root) and KPSS from &ldquo;the series is steady&rdquo;; reading both together: steady when ADF rejects and KPSS does not, wandering
        when KPSS rejects and ADF does not.{' '}
        {weekly ? 'Each weekend series is already a move over the weekend; "week to week" is its difference from the weekend before.' : 'The model regresses daily changes.'}{' '}
        KPSS p-values are bounded by its published table (0.01 to 0.10).
      </p>
    </div>
  );
}

const FORMS = ['level', 'change'] as const;
type Batch = { status: 'loading' } | { status: 'ok'; results: StudyResult[] } | { status: 'error'; error: string };

/** ADF and KPSS on one series' level and daily change: four runs in one request. */
function StationarityRows({ id, name, workspaceId, weekly }: { id: string; name: string; workspaceId: string; weekly?: { from: string; to: string } }) {
  const wFrom = weekly?.from;
  const wTo = weekly?.to;
  const [load, setLoad] = useState<Batch>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    setLoad({ status: 'loading' });
    const today = new Date();
    const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const range = wFrom && wTo ? { from: wFrom, to: wTo } : rangeEnding(end, 365);
    api
      .runBatch(FORMS.flatMap((transform) => (['adf', 'kpss'] as const).map((studyId) => ({ studyId, params: { y: id, transform }, range, workspaceId, record: false }))))
      .then((results) => live && setLoad({ status: 'ok', results }))
      .catch((e: unknown) => live && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [id, workspaceId, wFrom, wTo]);
  const results = load.status === 'ok' ? load.results : null;
  useReportProvenance(`stationarity-${id}`, useMemo(() => (results?.[0] ? [{ usedBy: `Stationarity · ${name}`, provenance: results[0].provenance }] : []), [results, name]));
  return (
    <>
      {FORMS.map((form, f) => {
        const ra = readStationarity(results?.[f * 2]);
        const rk = readStationarity(results?.[f * 2 + 1]);
        const adfRejects = ra?.p != null ? ra.p < 0.05 : null;
        const kpssRejects = rk?.p != null ? rk.p < 0.05 : null;
        const reading =
          adfRejects == null || kpssRejects == null ? '—' : adfRejects && !kpssRejects ? 'steady' : !adfRejects && kpssRejects ? 'wanders' : adfRejects && kpssRejects ? 'mixed' : 'unclear';
        const cell = (r: typeof ra) =>
          r ? (
            <span title={Object.entries(r.critical).map(([lvl, v]) => `${lvl} critical value ${fmtNum(v)}`).join('\n') + (r.lags != null ? `\n${r.lags} lags` : '')}>
              {fmtNum(r.statistic)} · p {r.test === 'kpss' && r.p != null && r.p >= 0.1 ? '≥ 0.10' : r.test === 'kpss' && r.p != null && r.p <= 0.01 ? '≤ 0.01' : fmtP(r.p)}
            </span>
          ) : load.status === 'loading' ? (
            <span className="dim">…</span>
          ) : (
            '—'
          );
        return (
          <tr key={form} className={f === 0 ? 'st-first' : undefined}>
            <th>{f === 0 ? name : ''}</th>
            <td>{form === 'level' ? (weekly ? 'weekly' : 'level') : weekly ? 'week to week' : 'daily change'}</td>
            {load.status === 'error' ? (
              f === 0 ? (
                <td colSpan={3} rowSpan={FORMS.length} className="dim" title={load.error}>
                  not run: {plainError(load.error)}
                </td>
              ) : null
            ) : (
              <>
                <td>{cell(ra)}</td>
                <td>{cell(rk)}</td>
                <td className={reading === 'wanders' ? 'st-warn' : undefined}>{reading}</td>
              </>
            )}
          </tr>
        );
      })}
    </>
  );
}

// ---------- volatility ----------

/** Realized volatility by estimator and the GARCH or GJR forecast with its bands, for the model's outcome. */
export function VolatilityCards({ asset, name, workspaceId }: { asset: string; name: string; workspaceId: string }) {
  return (
    <div className="bt-pair vol-pair">
      <RealizedCard asset={asset} name={name} workspaceId={workspaceId} />
      <ForecastCard asset={asset} name={name} workspaceId={workspaceId} />
    </div>
  );
}

const WINDOWS = [30, 60, 90];

function RealizedCard({ asset, name, workspaceId }: { asset: string; name: string; workspaceId: string }) {
  const [window, setWindow] = useState(30);
  const load = useStudy('realized_volatility', useMemo(() => ({ asset, window }), [asset, window]), 730, workspaceId);
  const result = load.status === 'ok' ? load.result : null;
  useReportProvenance(`rv-${asset}`, useMemo(() => (result ? [{ usedBy: `Realized volatility · ${name}`, provenance: result.provenance }] : []), [result, name]));
  const v = readRealizedVol(result);
  const main = v?.estimates[0];
  return (
    <section className="card" aria-label="Realized volatility">
      <div className="mw-card-head">
        <h2>
          <Term k="realizedVol">Realized volatility</Term>
        </h2>
        <span className="dim">
          {name} · last {window} days · {v?.unit ?? '% per day'}
        </span>
        <span className="seg" role="group" aria-label="Window">
          {WINDOWS.map((w) => (
            <button key={w} type="button" className="seg-btn" aria-pressed={window === w} onClick={() => setWindow(w)}>
              {w}D
            </button>
          ))}
        </span>
      </div>
      <Pending load={load} what="the realized volatility" />
      {v && (
        <>
          <table className="mw-kv bt-pad">
            <thead>
              <tr>
                <th>Estimator</th>
                <th>Latest</th>
                <th>95% interval</th>
              </tr>
            </thead>
            <tbody>
              {v.estimates.map((e) => (
                <tr key={e.estimator}>
                  <th>{ESTIMATOR_NAME[e.estimator] ?? e.estimator}</th>
                  <td>{fmtNum(e.value)}%</td>
                  <td className="dim">{e.low != null && e.high != null ? `${fmtNum(e.low)} – ${fmtNum(e.high)}%` : '—'}</td>
                </tr>
              ))}
              {v.unavailable.map((u) => (
                <tr key={u.estimator} className="dim">
                  <th>{ESTIMATOR_NAME[u.estimator] ?? u.estimator}</th>
                  <td colSpan={2}>{u.reason === 'Requires observed OHLC candles.' ? 'needs open, high and low prices; this series has closes only' : u.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {main && main.points.length > 1 && <VolHistory points={main.points} window={window} />}
          <p className="dim small bt-pad">
            Standard deviation of daily log returns over the window. The interval comes from resampling blocks of consecutive days.{main?.asOf ? ` Latest day ${formatDay(main.asOf)}.` : ''}
          </p>
        </>
      )}
    </section>
  );
}

function VolHistory({ points, window }: { points: { date: string; value: number }[]; window: number }) {
  const W = 560;
  const H = 140;
  const M = { l: 40, r: 12, t: 10, b: 22 };
  const n = points.length;
  const hi = Math.max(...points.map((p) => p.value)) * 1.05;
  const sx = (i: number) => M.l + (i / (n - 1)) * (W - M.l - M.r);
  const sy = (y: number) => M.t + ((hi - y) / (hi || 1)) * (H - M.t - M.b);
  const ticks = [0, hi / 2, hi];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="bt-svg bt-pad" role="img" aria-label={`Close-to-close volatility over ${window} days, ${formatDay(points[0].date)} to ${formatDay(points[n - 1].date)}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={M.l} x2={W - M.r} y1={sy(t)} y2={sy(t)} className="mf-grid" />
          <text x={M.l - 6} y={sy(t) + 3} textAnchor="end" className="mf-tick">
            {t.toFixed(1)}%
          </text>
        </g>
      ))}
      <path d={`M${points.map((p, i) => `${sx(i).toFixed(1)},${sy(p.value).toFixed(1)}`).join('L')}`} fill="none" stroke={V4.fit} strokeWidth={1.5} />
      <text x={M.l} y={H - 4} className="mf-tick">
        {formatDay(points[0].date)}
      </text>
      <text x={W - M.r} y={H - 4} textAnchor="end" className="mf-tick">
        {formatDay(points[n - 1].date)}
      </text>
    </svg>
  );
}

function ForecastCard({ asset, name, workspaceId }: { asset: string; name: string; workspaceId: string }) {
  const [model, setModel] = useState<'garch' | 'gjr'>('gjr');
  const load = useStudy('garch', useMemo(() => ({ asset, model, horizon: 10 }), [asset, model]), 730, workspaceId);
  const result = load.status === 'ok' ? load.result : null;
  useReportProvenance(`garch-${asset}`, useMemo(() => (result ? [{ usedBy: `Volatility forecast · ${name}`, provenance: result.provenance }] : []), [result, name]));
  const g = readGarch(result);
  return (
    <section className="card" aria-label="Volatility forecast">
      <div className="mw-card-head">
        <h2>
          <Term k="garch">Volatility forecast</Term>
        </h2>
        <span className="dim">
          {name} · next {g?.forecast.length ?? 10} days · fitted on {g?.n ?? '—'} days
        </span>
        <span className="seg" role="group" aria-label="Model">
          {(['garch', 'gjr'] as const).map((m) => (
            <button key={m} type="button" className="seg-btn" aria-pressed={model === m} onClick={() => setModel(m)} title={m === 'gjr' ? 'Falls may raise volatility more than rises' : 'Rises and falls raise volatility alike'}>
              {m === 'gjr' ? 'GJR' : 'GARCH'}
            </button>
          ))}
        </span>
        {result && verdictPill(result.verdict)}
      </div>
      <Pending load={load} what="the volatility forecast" />
      {g && (
        <>
          <ForecastChart g={g} />
          <table className="mw-kv bt-pad small">
            <thead>
              <tr>
                <th>Parameter</th>
                <th>Estimate</th>
                <th>95% interval</th>
                <th>p</th>
              </tr>
            </thead>
            <tbody>
              {g.parameters.map((p) => (
                <tr key={p.name}>
                  <th>{GARCH_PARAM[p.name] ?? p.name}</th>
                  <td>{fmtNum(p.estimate)}</td>
                  <td className="dim">{p.low != null && p.high != null ? `[${fmtNum(p.low)}, ${fmtNum(p.high)}]` : '—'}</td>
                  <td>{fmtP(p.p)}</td>
                </tr>
              ))}
              <tr>
                <th>
                  <Term k="persistence">Persistence</Term>
                </th>
                <td>{fmtNum(g.persistence)}</td>
                <td />
                <td />
              </tr>
            </tbody>
          </table>
          {g.diagnostics.length > 0 && (
            <table className="mw-kv bt-pad small">
              <thead>
                <tr>
                  <th>Check on the standardized misses</th>
                  <th>Statistic</th>
                  <th>p</th>
                </tr>
              </thead>
              <tbody>
                {g.diagnostics.map((d) => (
                  <tr key={d.name}>
                    <th>{d.name}</th>
                    <td>{fmtNum(d.stat)}</td>
                    <td className={d.p != null && d.p < 0.05 ? 'st-warn' : undefined}>{fmtP(d.p)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="dim small bt-pad">
            The band varies future shocks with the fitted parameters held fixed, so it leaves out the uncertainty in the parameters themselves. A small p in a check means the model leaves
            pattern in the misses.
          </p>
        </>
      )}
    </section>
  );
}

/** Forecast volatility per day ahead with its simulation band. */
function ForecastChart({ g }: { g: NonNullable<ReturnType<typeof readGarch>> }) {
  const f = g.forecast.filter((x) => x.volatility != null);
  if (f.length < 2) return null;
  const W = 560;
  const H = 150;
  const M = { l: 40, r: 12, t: 10, b: 22 };
  const n = f.length;
  const vals = f.flatMap((x) => [x.volatility!, x.low ?? x.volatility!, x.high ?? x.volatility!]);
  const lo = Math.min(...vals) * 0.9;
  const hi = Math.max(...vals) * 1.05;
  const sx = (i: number) => M.l + (i / (n - 1)) * (W - M.l - M.r);
  const sy = (y: number) => M.t + ((hi - y) / (hi - lo || 1)) * (H - M.t - M.b);
  const band = `M${f.map((x, i) => `${sx(i)},${sy(x.high ?? x.volatility!)}`).join('L')}L${f
    .map((_, i) => `${sx(n - 1 - i)},${sy(f[n - 1 - i].low ?? f[n - 1 - i].volatility!)}`)
    .join('L')}Z`;
  const ticks = [lo, (lo + hi) / 2, hi];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="bt-svg bt-pad" role="img" aria-label={`Forecast volatility: ${f.map((x) => `day ${x.period} ${fmtNum(x.volatility)}%`).join(', ')}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={M.l} x2={W - M.r} y1={sy(t)} y2={sy(t)} className="mf-grid" />
          <text x={M.l - 6} y={sy(t) + 3} textAnchor="end" className="mf-tick">
            {t.toFixed(1)}%
          </text>
        </g>
      ))}
      <path d={band} fill={V4.band} />
      <path d={`M${f.map((x, i) => `${sx(i)},${sy(x.volatility!)}`).join('L')}`} fill="none" stroke={V4.fit} strokeWidth={2} />
      {f.map((x, i) => (
        <g key={x.period}>
          <circle cx={sx(i)} cy={sy(x.volatility!)} r={3} fill={V4.fit}>
            <title>
              Day {x.period}: {fmtNum(x.volatility)}%{x.low != null && x.high != null ? ` [${fmtNum(x.low)}, ${fmtNum(x.high)}]` : ''}
              {x.returnLow != null && x.returnHigh != null ? ` · 95% return range ${sgn(x.returnLow, 1)}% to ${sgn(x.returnHigh, 1)}%` : ''}
            </title>
          </circle>
          <text x={sx(i)} y={H - 4} textAnchor="middle" className="mf-tick">
            {x.period}
          </text>
        </g>
      ))}
    </svg>
  );
}
