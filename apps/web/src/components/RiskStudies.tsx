'use client';

// Views for the stretch-wave-2 studies: Value at Risk and stress replays on the Backtest page, impulse responses and
// common factors in the Workstation's lens panel. Every number is the API's; these only place them.
import type { StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtNum, fmtP } from '@/lib/format';
import { plainError } from '@/lib/provenance';
import { rangeEnding } from '@/lib/regimeMap';
import { readFactors, readIrf, readStressReplay, readVarEs, type Irf, type VarEs } from '@/lib/riskStudies';
import { formatDay } from '@/lib/time';
import { seriesMetadata } from '@/lib/units';
import { V4 } from '@/lib/theme';
import { verdictPill } from './ModelPage';
import { useReportProvenance } from './ProvenanceProvider';
import { Term } from './Term';

export type Load = { status: 'loading' } | { status: 'ok'; result: StudyResult } | { status: 'error'; error: string };

const pct = (v: number | null | undefined, d = 1) => (v == null ? '—' : `${v.toFixed(d)}%`);
const sgn = (v: number | null | undefined, d = 1) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}%`);

/** Runs one study for the page (not recorded in the ledger), over the 730 days ending today (snapshot-aligned). */
export function useStudy(studyId: string, params: Record<string, unknown> | null, days = 730, workspaceId = 'weekend'): Load {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const key = JSON.stringify(params);
  useEffect(() => {
    if (!params) return;
    let live = true;
    setLoad({ status: 'loading' });
    const today = new Date();
    const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    api
      .runStudy({ studyId, params, range: rangeEnding(end, days), workspaceId, record: false })
      .then((result) => live && setLoad({ status: 'ok', result }))
      .catch((e: unknown) => live && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [studyId, key, days, workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  return load;
}

export function Pending({ load, what }: { load: Load; what: string }) {
  if (load.status === 'loading') return <p className="dim bt-pad">Computing {what}…</p>;
  if (load.status === 'error')
    return (
      <p className="dim bt-pad">
        {what.charAt(0).toUpperCase() + what.slice(1)} did not load: <span title={load.error}>{plainError(load.error)}</span>
      </p>
    );
  return null;
}

/** Value at Risk and Expected Shortfall of holding the asset one day, with the coverage backtest. */
export function VarEsCard({ asset, symbol }: { asset: string; symbol: string }) {
  const load = useStudy('var_es', useMemo(() => ({ y: asset }), [asset]));
  const result = load.status === 'ok' ? load.result : null;
  useReportProvenance(`var-${asset}`, useMemo(() => (result ? [{ usedBy: `Value at Risk · ${symbol}`, provenance: result.provenance }] : []), [result, symbol]));
  const v = readVarEs(result);
  return (
    <section className="card" aria-label="Value at Risk">
      <div className="mw-card-head">
        <h2>
          One-day <Term k="var">Value at Risk</Term>
        </h2>
        <span className="dim">holding {symbol} · {v?.window ? `each day from the ${v.window} days before it` : 'trailing window'}</span>
        {result && verdictPill(result.verdict)}
      </div>
      <Pending load={load} what="the Value at Risk" />
      {v && (
        <>
          <table className="mw-kv bt-pad bt-var">
            <thead>
              <tr>
                <th />
                <th>VaR</th>
                <th>
                  <Term k="es">ES</Term>
                </th>
                <th>Days over VaR</th>
                <th>
                  <Term k="coverage">Coverage</Term>
                </th>
              </tr>
            </thead>
            <tbody>
              {v.levels.map((l) => (
                <tr key={`${l.method}${l.level}`}>
                  <th>
                    {l.method === 'filtered' ? <Term k="fhs">Filtered</Term> : 'Historical'} {Math.round(l.level * 100)}%
                  </th>
                  <td>{pct(l.var)}</td>
                  <td>{pct(l.es)}</td>
                  <td>
                    {l.exceedances ?? '—'} <span className="dim">of {fmtNum(l.expected)} expected</span>
                  </td>
                  <td>
                    {l.holds == null ? '—' : l.holds ? 'holds' : 'fails'} <span className="dim">q {fmtP(l.q)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <VarChart v={v} />
          <p className="dim small bt-pad">
            Loss is the next day&rsquo;s fall in percent. VaR is the loss exceeded on 1 day in 20 (95%) or 1 in 100 (99%); ES is the average loss on those days. Coverage holds when the days
            over VaR are as many as expected and do not bunch together (<Term k="kupiec">Kupiec</Term> and <Term k="christoffersen">Christoffersen</Term> tests, corrected for testing four).
          </p>
        </>
      )}
    </section>
  );
}

/** Daily losses against the filtered 99% VaR, with the days over it marked. */
function VarChart({ v }: { v: VarEs }) {
  const f = v.forecasts.find((x) => x.method === 'filtered' && Math.abs(x.level - 0.99) < 1e-9);
  if (!f || !v.losses.length || f.var.length !== v.losses.length) return null;
  const W = 560;
  const H = 170;
  const M = { l: 40, r: 12, t: 10, b: 22 };
  const n = v.losses.length;
  const vals = [...v.losses, ...f.var];
  const hi = Math.max(...vals) * 1.05;
  const lo = 0; // losses only: gains are not drawn
  const sx = (i: number) => M.l + (i / Math.max(1, n - 1)) * (W - M.l - M.r);
  const sy = (y: number) => M.t + ((hi - y) / (hi - lo || 1)) * (H - M.t - M.b);
  const hits = new Set(f.hits);
  const ticks = [0, hi / 2, hi].map((t) => Math.round(t));
  const step = f.var.map((y, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(y).toFixed(1)}`).join('');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="bt-svg bt-pad" role="img" aria-label={`Daily loss against the filtered 99% Value at Risk; ${f.hits.length} days over it`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={M.l} x2={W - M.r} y1={sy(t)} y2={sy(t)} className={t === 0 ? 'mf-zero' : 'mf-grid'} />
          <text x={M.l - 6} y={sy(t) + 3} className="mf-tick" textAnchor="end">
            {t}%
          </text>
        </g>
      ))}
      {v.losses.map((y, i) =>
        y > 0 ? <line key={i} x1={sx(i)} x2={sx(i)} y1={sy(0)} y2={sy(y)} stroke={hits.has(i) ? V4.copper : V4.tick} strokeWidth={hits.has(i) ? 2 : 1} /> : null,
      )}
      <path d={step} fill="none" stroke={V4.fit} strokeWidth={2} />
      {[0, n - 1].map((i) => (
        <text key={i} x={sx(i)} y={H - 6} className="mf-tick" textAnchor={i ? 'end' : 'start'}>
          {formatDay(v.dates[i] ?? '')}
        </text>
      ))}
      <g transform={`translate(${M.l + 6}, ${M.t + 4})`}>
        <line x1={0} x2={14} y1={4} y2={4} stroke={V4.fit} strokeWidth={2} />
        <text x={18} y={7} className="mf-tick">
          filtered 99% VaR
        </text>
        <line x1={110} x2={110} y1={0} y2={8} stroke={V4.copper} strokeWidth={2} />
        <text x={116} y={7} className="mf-tick">
          day over VaR
        </text>
      </g>
    </svg>
  );
}

/** The asset replayed through Bitcoin's largest drawdowns in the data, and its loss distribution on those days. */
export function StressCard({ asset, symbol }: { asset: string; symbol: string }) {
  const load = useStudy('stress_replay', useMemo(() => ({ x: 'btc', y: asset }), [asset]));
  const result = load.status === 'ok' ? load.result : null;
  useReportProvenance(`stress-${asset}`, useMemo(() => (result ? [{ usedBy: `Stress replay · ${symbol}`, provenance: result.provenance }] : []), [result, symbol]));
  const s = readStressReplay(result);
  const mw = result?.stats[0];
  return (
    <section className="card" aria-label="Stress replays">
      <div className="mw-card-head">
        <h2>
          <Term k="stressReplay">Stress replays</Term>
        </h2>
        <span className="dim">holding {symbol} through Bitcoin&rsquo;s largest falls in the data</span>
        {result && verdictPill(result.verdict)}
      </div>
      <Pending load={load} what="the stress replays" />
      {s && (
        <>
          <table className="mw-kv bt-pad">
            <thead>
              <tr>
                <th>Window</th>
                <th>Bitcoin</th>
                <th>{symbol}</th>
                <th>Worst day</th>
                <th>
                  Max <Term k="drawdown">drawdown</Term>
                </th>
              </tr>
            </thead>
            <tbody>
              {s.windows.map((w) => (
                <tr key={w.from}>
                  <th>
                    {formatDay(w.from)} – {formatDay(w.to)} <span className="dim">· {w.days} days</span>
                  </th>
                  <td>{sgn(w.referenceFall)}</td>
                  <td>{sgn(w.total)}</td>
                  <td>{sgn(w.worstDay)}</td>
                  <td>{sgn(w.maxDrawdown)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {s.stress && s.other && (
            <table className="mw-kv bt-pad">
              <thead>
                <tr>
                  <th>Daily return of {symbol}</th>
                  <th>Median</th>
                  <th>1 day in 20</th>
                  <th>1 day in 100</th>
                  <th>Worst</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ['In the stress windows', s.stress],
                    ['On other days', s.other],
                  ] as const
                ).map(([k, d]) => (
                  <tr key={k}>
                    <th>
                      {k} <span className="dim">· {d.n} days</span>
                    </th>
                    <td>{sgn(d.p50, 2)}</td>
                    <td>{sgn(d.p05, 2)}</td>
                    <td>{sgn(d.p01, 2)}</td>
                    <td>{sgn(d.worst, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {mw?.p != null && (
            <p className="dim small bt-pad">
              Are stress-day returns lower than other days&rsquo;? p {fmtP(mw.p)} (one-sided Mann–Whitney). The windows are Bitcoin&rsquo;s deepest peak-to-trough falls in the last two years, found
              in the data, not chosen by hand; {symbol} is bought at each window&rsquo;s start and held.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** Lens-panel views keyed by study; null when the study has no dedicated view. */
export function StudyLensView({ result }: { result: StudyResult }) {
  if (result.studyId === 'var_irf') {
    const irf = readIrf(result);
    return irf ? <IrfGrid irf={irf} name={seriesName(result)} /> : null;
  }
  if (result.studyId === 'pca_factors') {
    const f = readFactors(result);
    return f ? <FactorView f={f} name={seriesName(result)} /> : null;
  }
  return null;
}

/** A series' plain name from the result's own metadata ("Bitcoin, percent log return" → "Bitcoin"), else its id. */
function seriesName(r: StudyResult): (id: string) => string {
  const meta = seriesMetadata(r);
  return (id) => meta[id]?.label?.split(',')[0] || id;
}

/** Whether the result carries what a dedicated view draws (a refusal or another shape falls back to the generic view). */
export function hasLensView(result: StudyResult): boolean {
  return readIrf(result) != null || readFactors(result) != null;
}

/** One small chart per shock → response pair: the response over periods 1–10 with its bootstrap band. */
function IrfGrid({ irf, name }: { irf: Irf; name: (id: string) => string }) {
  const k = irf.names.length;
  const W = 300;
  const cell = (W - 8 * (k - 1)) / k;
  const H = cell * 0.8;
  const all = irf.responses.flatMap((r) => [...r.lo, ...r.hi, 0]);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  return (
    <div className="irf">
      <p className="small dim">
        Rows: the series shocked; columns: the series responding. One-standard-deviation shock, periods 1–10, 95% bootstrap band. Lag order {irf.lag ?? '—'} ({irf.ic?.toUpperCase() ?? '—'}).
      </p>
      <div className="irf-grid" style={{ gridTemplateColumns: `repeat(${k}, 1fr)` }}>
        {irf.names.map((shock) =>
          irf.names.map((resp) => {
            const r = irf.responses.find((x) => x.impulse === shock && x.response === resp);
            if (!r || !r.point.length) return <div key={shock + resp} />;
            const n = r.point.length;
            const sx = (i: number) => 4 + (i / Math.max(1, n - 1)) * (cell - 8);
            const sy = (y: number) => 4 + ((hi - y) / (hi - lo || 1)) * (H - 8);
            const band = `M${r.hi.map((y, i) => `${sx(i)},${sy(y)}`).join('L')}L${r.lo.map((y, i) => `${sx(n - 1 - i)},${sy(r.lo[n - 1 - i])}`).join('L')}Z`;
            const outside = r.point.filter((_, i) => r.lo[i] > 0 || r.hi[i] < 0).length;
            return (
              <figure key={shock + resp} className="irf-cell" title={`${name(shock)} shock → ${name(resp)}: period 1 ${fmtNum(r.point[0])} [${fmtNum(r.lo[0])}, ${fmtNum(r.hi[0])}]`}>
                <figcaption className="small">
                  {name(shock)} → {name(resp)}
                </figcaption>
                <svg viewBox={`0 0 ${cell} ${H}`} role="img" aria-label={`Response of ${name(resp)} to a ${name(shock)} shock; ${outside} of ${n} periods outside the band around zero`}>
                  <line x1={0} x2={cell} y1={sy(0)} y2={sy(0)} className="mf-zero" />
                  <path d={band} fill={V4.band} />
                  <path d={`M${r.point.map((y, i) => `${sx(i)},${sy(y)}`).join('L')}`} fill="none" stroke={V4.fit} strokeWidth={1.5} />
                </svg>
              </figure>
            );
          }),
        )}
      </div>
      <table className="mw-kv small">
        <thead>
          <tr>
            <th>
              <Term k="granger">Granger</Term>: helps forecast
            </th>
            <th>F</th>
            <th>p</th>
            <th>q</th>
          </tr>
        </thead>
        <tbody>
          {irf.granger.map((g) => (
            <tr key={g.from + g.to}>
              <th>
                {name(g.from)} → {name(g.to)}
              </th>
              <td>{fmtNum(g.f)}</td>
              <td>{fmtP(g.p)}</td>
              <td>{fmtP(g.q)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Explained variance per factor as bars, and each asset's loading on the factors shown. */
function FactorView({ f, name }: { f: ReturnType<typeof readFactors> & object; name: (id: string) => string }) {
  const shown = f.loadings.length;
  const maxAbs = Math.max(0.01, ...f.loadings.flat().map(Math.abs));
  return (
    <div className="pcaf">
      <p className="small dim">
        Share of the group&rsquo;s standardized daily moves each factor explains, from the <Term k="shrinkage">shrunk</Term> covariance (shrinkage {fmtNum(f.shrinkage)}) over {f.days ?? '—'} days.
      </p>
      <table className="mw-kv small">
        <thead>
          <tr>
            <th>Factor</th>
            <th>Explained</th>
            <th>Shuffled data</th>
            <th>q</th>
          </tr>
        </thead>
        <tbody>
          {f.rows.map((r, i) => (
            <tr key={r.name}>
              <th>{r.name}</th>
              <td>
                <span className="pcaf-bar" style={{ width: `${Math.round((f.explained[i] ?? 0) * 40)}px` }} aria-hidden="true" />
                {pct((f.explained[i] ?? 0) * 100, 0)}
              </td>
              <td>{pct(r.shuffled, 0)}</td>
              <td>{fmtP(r.q)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="mw-kv small pcaf-load">
        <thead>
          <tr>
            <th>
              <Term k="loading">Loading</Term>
            </th>
            {Array.from({ length: shown }, (_, k) => (
              <th key={k}>F{k + 1}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {f.labels.map((id, i) => (
            <tr key={id}>
              <th>{name(id)}</th>
              {f.loadings.map((col, k) => {
                const v = col[i] ?? 0;
                return (
                  <td key={k} style={{ background: `color-mix(in oklab, var(${v >= 0 ? '--div-pos' : '--div-neg'}) ${Math.round((Math.abs(v) / maxAbs) * 45)}%, transparent)` }}>
                    {v >= 0 ? '+' : '−'}
                    {Math.abs(v).toFixed(2)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small dim">
        A factor counts when it explains more than the same factor in shuffled data (each asset shuffled on its own, so only co-movement is removed; <Term k="parallelAnalysis">parallel analysis</Term>).
      </p>
    </div>
  );
}
