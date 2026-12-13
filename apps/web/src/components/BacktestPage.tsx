'use client';

// Backtest (v4, docs/design/v4/Backtest.png): the weekend-gap strategy in plain words, run by the API's walk-forward
// signal_backtest with dated pool costs. Stepwise equity and drawdown (never smoothed), statistics with their
// intervals, the deflated Sharpe with its variant count, results at 0×/1×/2× costs, the cost method per pool, and the
// trade list on demand. When the API refuses, the page says why in its words; it never fills in numbers.
import type { StudyResult } from '@contracts';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import {
  BACKTEST_POOLS,
  backtestData,
  backtestRequest,
  COST_SCENARIO,
  costReading,
  costRequest,
  deflationWords,
  refusalWords,
  STRATEGY,
  type BacktestData,
  type EquityPoint,
  type MonteCarlo,
} from '@/lib/backtest';
import { formatClock, formatDay } from '@/lib/time';
import { V4 } from '@/lib/theme';
import { verdictPill } from './ModelPage';
import { useReportProvenance } from './ProvenanceProvider';
import { ReproKey } from './ReproKey';
import { State } from './State';

type Run = { status: 'loading' } | { status: 'ok'; result: StudyResult } | { status: 'error'; error: string };

function useRun(req: ReturnType<typeof backtestRequest> | null, seq: number): Run {
  const [run, setRun] = useState<Run>({ status: 'loading' });
  const key = JSON.stringify(req);
  useEffect(() => {
    if (!req) return;
    let alive = true;
    setRun({ status: 'loading' });
    api
      .runStudy(req)
      .then((result) => alive && setRun({ status: 'ok', result }))
      .catch((e) => alive && setRun({ status: 'error', error: e instanceof Error ? e.message : describeError(e) }));
    return () => {
      alive = false;
    };
  }, [key, seq]); // eslint-disable-line react-hooks/exhaustive-deps
  return run;
}

const pct = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}%`);
const usd = (v: number) => `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;

export function BacktestPage() {
  const req = useMemo(() => backtestRequest(), []);
  const [seq, setSeq] = useState(0);
  const run = useRun(req, seq);
  const result = run.status === 'ok' ? run.result : null;
  const data = backtestData(result);
  useReportProvenance('backtest', useMemo(() => (result ? [{ usedBy: 'Signal backtest', provenance: result.provenance }] : []), [result]));

  return (
    <div className="page bt">
      <header className="page-head">
        <div>
          <p className="page-kicker">Backtest · walk-forward, no look-ahead</p>
          <h1 className="page-title">Backtest · {STRATEGY.name}</h1>
          <p className="page-sub">
            NVDA Monday gap ~ NVDAx weekend move · weekends since {formatDay(STRATEGY.from)} · traded in {BACKTEST_POOLS[0].label}
          </p>
        </div>
        <div className="page-credit">
          <b>Data by CoinGecko API</b>
          <br />
          Pool records from Solana DEX trades
        </div>
      </header>

      <section className="card bt-strategy" aria-label="Strategy">
        <div>
          <span className="eyebrow">Strategy, in plain words</span>
          <p>{STRATEGY.words}</p>
          <div className="bt-tags">
            <span className="pill no-dot">Walk-forward only</span>
            <span className="pill no-dot">Signal known before entry</span>
            {data?.fixedCostBps != null ? (
              <span className="pill no-dot pill-warn">Fixed cost scenario: {data.fixedCostBps} bp per leg</span>
            ) : (
              <span className="pill no-dot">Costs dated before the first trade</span>
            )}
          </div>
        </div>
        <div className="bt-verdict">
          <span className="eyebrow">Verdict</span>
          {run.status === 'loading' ? (
            <p className="dim">Running the backtest…</p>
          ) : data && result ? (
            <>
              {verdictPill(result.verdict)}
              <p>{data.finding}</p>
              <ReproKey result={result} />
            </>
          ) : (
            <>
              <span className="pill pill-ns">Not run</span>
              <p>No verdict: the API did not run the backtest (reason below).</p>
            </>
          )}
        </div>
      </section>

      {run.status === 'loading' && <State kind="loading" title="Running the walk-forward backtest…" />}
      {run.status === 'error' && <Refused error={run.error} onRetry={() => setSeq((n) => n + 1)} />}
      {data && result && <Results data={data} />}

      <PoolCosts />

      <p className="bt-foot dim small">
        Past held-out performance under the stated costs, not a forecast or a trade recommendation. Every number on this page comes from the API&rsquo;s backtest and
        trade-cost runs; see the <Link href="/ledger">research ledger</Link> for every variant tested.
      </p>
    </div>
  );
}

function Refused({ error, onRetry }: { error: string; onRetry: () => void }) {
  const w = refusalWords(error);
  return (
    <section className="card bt-refused" role="status" aria-label="Backtest unavailable">
      <span className="eyebrow">Backtest unavailable</span>
      <h2>{w.title}</h2>
      <p>{w.detail}</p>
      <p className="dim small mono" title="The API's own message">
        {error}
      </p>
      <div className="bt-refused-actions">
        <button type="button" className="action-button" onClick={onRetry}>
          Run again
        </button>
        <Link className="action-button" href="/app/weekend">
          See the weekend model
        </Link>
      </div>
      <p className="small dim">
        Equity, drawdown, statistics and the trade list appear here once the API returns a run. No placeholder numbers are shown.
      </p>
    </section>
  );
}

function Results({ data }: { data: BacktestData }) {
  const [tab, setTab] = useState<'costs' | 'trades'>('costs');
  return (
    <>
      <section className="card bt-stats" aria-label="Statistics">
        <Stat
          label="Total return after costs"
          value={pct(data.totalReturnPct)}
          sub={`${data.totalReturnCi ? `95% interval ${pct(data.totalReturnCi[0])} to ${pct(data.totalReturnCi[1])} · ` : ''}${data.heldOut} held-out of ${data.sampleSize ?? '—'} weekends`}
        />
        <Stat
          label="Annualised Sharpe"
          value={data.sharpe != null ? data.sharpe.toFixed(2) : '—'}
          sub={data.sharpeCi ? `95% interval ${data.sharpeCi[0].toFixed(2)} to ${data.sharpeCi[1].toFixed(2)}` : 'Interval not returned'}
        />
        <Stat
          label="Deflated Sharpe"
          value={data.deflatedSharpe != null ? data.deflatedSharpe.toFixed(2) : '—'}
          sub={`${deflationWords(data.variantCount)} · ${data.variantCount > 1 ? 'probability the Sharpe beats the best of them by chance' : 'probability the Sharpe is above zero'}`}
        />
        <Stat
          label="Profitable trades"
          value={data.hitRate != null ? `${(data.hitRate * 100).toFixed(1)}%` : '—'}
          sub={data.hitRateCi ? `95% interval ${Math.round(data.hitRateCi[0] * 100)}% to ${Math.round(data.hitRateCi[1] * 100)}%` : 'No trades'}
        />
        <Stat label="Trades" value={String(data.trades.length)} sub={`Turnover ${data.turnover.toFixed(1)}× equity`} />
      </section>

      <section className="card bt-chart" aria-label="Equity and drawdown">
        <div className="bt-chart-head">
          <h2>{data.monteCarlo ? 'Equity, with resampled paths' : 'Equity'}</h2>
          <span className="dim small">Stepwise: equity changes only when a trade closes · $10,000 start · {data.fixedCostBps != null ? `${data.fixedCostBps} bp per leg` : 'measured costs'}</span>
        </div>
        <EquityChart points={data.equity} mc={data.monteCarlo ?? null} />
        <div className="bt-chart-head">
          <h2>Drawdown</h2>
          <span className="dim small">From the running peak</span>
        </div>
        <DrawdownChart points={data.equity} />
        {data.monteCarlo ? (
          <MonteCarloSummary mc={data.monteCarlo} />
        ) : (
          <p className="small dim">The API returned no resampled paths for this backtest (it resamples weekly backtests only).</p>
        )}
      </section>

      <section className="card bt-detail" aria-label="Costs and trades">
        <div className="tabs-v4" role="tablist" aria-label="Costs and trades">
          <button type="button" role="tab" aria-selected={tab === 'costs'} onClick={() => setTab('costs')}>
            Cost sensitivity
          </button>
          <button type="button" role="tab" aria-selected={tab === 'trades'} onClick={() => setTab('trades')}>
            Trade list · {data.trades.length}
          </button>
        </div>
        <div className="bt-tabpanel" role="tabpanel">
          {tab === 'costs' ? (
            <div className="bt-costs">
              <table className="table-v4">
                <thead>
                  <tr>
                    <th>Cost scenario</th>
                    <th className="n">Total return</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sensitivity.map((s) => (
                    <tr key={s.costMultiplier} className={s.costMultiplier === 1 ? 'bt-row-main' : undefined}>
                      <td>{scenarioName(s.costMultiplier, data.fixedCostBps)}</td>
                      <td className="n">{pct(s.totalReturnPct, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <aside>
                <span className="eyebrow">Cost assumptions</span>
                <p>
                  <b>{data.costMethod}.</b>{' '}
                  {data.costBasis ?? (data.costAsOf ? `Calibrated on ${formatDay(data.costAsOf)}, before the first held-out entry.` : '')}{' '}
                  {data.costCoverage ? 'Every trade size is within the calibration.' : 'The costs are a scenario, not a measured pool calibration for every trade.'}
                </p>
              </aside>
            </div>
          ) : (
            <TradeList data={data} />
          )}
        </div>
      </section>
    </>
  );
}

/** The cost rows: with a fixed scenario the API names the cost per leg; otherwise the measured pool costs. */
function scenarioName(m: number, bps: number | null): string {
  if (bps == null) return COST_SCENARIO[m] ?? `${m}× costs`;
  return m === 0 ? 'No costs (0×)' : `${m * bps} bp per leg (${m}×)`;
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="bt-stat">
      <span className="bt-stat-label">{label}</span>
      <b className="mono">{value}</b>
      <span className="bt-stat-sub">{sub}</span>
    </div>
  );
}

function TradeList({ data }: { data: BacktestData }) {
  if (!data.trades.length) return <p className="dim">No trades: every held-out forecast was zero or negative, so the strategy stayed in cash.</p>;
  return (
    <div className="bt-trades">
      <table className="table-v4">
        <thead>
          <tr>
            <th>Entry</th>
            <th>Exit</th>
            <th>Trained through</th>
            <th className="n">Forecast</th>
            <th className="n">Gross move</th>
            <th className="n">Size</th>
            <th className="n">Costs</th>
            <th className="n">P&amp;L</th>
          </tr>
        </thead>
        <tbody>
          {data.trades.map((t) => (
            <tr key={t.entry}>
              <td>
                {formatDay(t.entry)} {formatClock(t.entry)}
              </td>
              <td>{formatClock(t.exit)}</td>
              <td>{formatDay(t.trainingThrough)}</td>
              <td className="n">{pct(t.forecastPct, 2)}</td>
              <td className="n">{pct(t.grossReturnPct, 2)}</td>
              <td className="n">{usd(t.notionalUsd)}</td>
              <td className="n">{usd(t.entryCostUsd + t.exitCostUsd)}</td>
              <td className={`n ${t.pnlUsd >= 0 ? 'bt-pos' : 'bt-neg'}`}>{usd(t.pnlUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- charts (hand-drawn SVG, stepwise, never smoothed) ----------

const W = 1100;
const PAD = { l: 56, r: 16, t: 10, b: 24 };

function scales(points: { t: number }[], lo: number, hi: number, h: number) {
  const t0 = points[0]?.t ?? 0;
  const t1 = points[points.length - 1]?.t ?? 1;
  const sx = (t: number) => PAD.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - PAD.l - PAD.r);
  const sy = (v: number) => PAD.t + (1 - (v - lo) / Math.max(1e-9, hi - lo)) * (h - PAD.t - PAD.b);
  return { sx, sy };
}

/** A step path: hold each value until the next point, then jump. */
function stepPath(xs: number[], ys: number[]): string {
  return xs.map((x, i) => (i === 0 ? `M${x.toFixed(1)},${ys[0].toFixed(1)}` : `H${x.toFixed(1)}V${ys[i].toFixed(1)}`)).join('');
}

function ticks(lo: number, hi: number, n = 4): number[] {
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const m = raw / p;
  const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out;
}

function DateAxis({ pts, sx, y }: { pts: { t: number }[]; sx: (t: number) => number; y: number }) {
  const n = Math.min(6, pts.length);
  const idx = Array.from({ length: n }, (_, i) => Math.round((i * (pts.length - 1)) / Math.max(1, n - 1)));
  return (
    <g>
      {idx.map((i) => (
        <text key={i} x={sx(pts[i].t)} y={y} className="mf-tick" textAnchor={i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'}>
          {formatDay(new Date(pts[i].t).toISOString(), true)}
        </text>
      ))}
    </g>
  );
}

function EquityChart({ points, mc }: { points: EquityPoint[]; mc: MonteCarlo | null }) {
  const [hover, setHover] = useState<number | null>(null);
  const H = 280;
  const pts = points.map((p) => ({ ...p, t: Date.parse(p.date) }));
  const fan = mc?.equityFan ?? [];
  const vals = [...pts.map((p) => p.equity), ...fan.flatMap((b) => [b.p05, b.p95])];
  const lo0 = Math.min(...vals);
  const hi0 = Math.max(...vals);
  const pad = (hi0 - lo0) * 0.08 || hi0 * 0.02 || 1;
  const [lo, hi] = [lo0 - pad, hi0 + pad];
  const { sx, sy } = scales(pts, lo, hi, H);
  const xs = pts.map((p) => sx(p.t));
  // Bands step like the equity: each percentile holds until the next weekly close.
  const fx = fan.map((r) => sx(Date.parse(r.date)));
  const band = (a: 'p05' | 'p25', b: 'p95' | 'p75') => {
    if (!fan.length) return '';
    const upper = stepPath(fx, fan.map((r) => sy(r[b])));
    // Back along the lower edge, retracing the same steps in reverse.
    const n = fan.length - 1;
    let back = `L${fx[n].toFixed(1)},${sy(fan[n][a]).toFixed(1)}`;
    for (let i = n - 1; i >= 0; i--) back += `V${sy(fan[i][a]).toFixed(1)}H${fx[i].toFixed(1)}`;
    return upper + back + 'Z';
  };
  const h = hover != null ? pts[hover] : null;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="bt-svg"
      role="img"
      aria-label={`Equity after measured costs, from ${pts[0] ? Math.round(pts[0].equity) : ''} to ${pts.length ? Math.round(pts[pts.length - 1].equity) : ''} US dollars`}
      onMouseMove={(e) => {
        const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
        const x = ((e.clientX - r.left) / r.width) * W;
        let best = 0;
        xs.forEach((v, i) => Math.abs(v - x) < Math.abs(xs[best] - x) && (best = i));
        setHover(best);
      }}
      onMouseLeave={() => setHover(null)}
    >
      {ticks(lo, hi).map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={sy(v)} y2={sy(v)} className="mf-grid" />
          <text x={PAD.l - 6} y={sy(v) + 4} className="mf-tick" textAnchor="end">
            ${Math.round(v).toLocaleString('en-US')}
          </text>
        </g>
      ))}
      {pts[0] && <line x1={PAD.l} x2={W - PAD.r} y1={sy(pts[0].equity)} y2={sy(pts[0].equity)} stroke={V4.axis} strokeDasharray="4 4" />}
      {fan.length > 0 && (
        <>
          <path d={band('p05', 'p95')} fill={V4.band} opacity={0.6} />
          <path d={band('p25', 'p75')} fill={V4.band} />
          <path d={stepPath(fx, fan.map((r) => sy(r.median)))} fill="none" stroke={V4.grey} strokeWidth={1.5} strokeDasharray="5 3" />
        </>
      )}
      <path d={stepPath(xs, pts.map((p) => sy(p.equity)))} fill="none" stroke={V4.fit} strokeWidth={2} />
      {pts.map((p, i) => (
        <circle key={i} cx={xs[i]} cy={sy(p.equity)} r={2} fill={V4.fit} />
      ))}
      {h && (
        <g>
          <line x1={sx(h.t)} x2={sx(h.t)} y1={PAD.t} y2={H - PAD.b} stroke={V4.crosshair} strokeDasharray="3 3" />
          <text x={Math.min(W - PAD.r - 4, sx(h.t) + 8)} y={PAD.t + 14} className="mf-tick mf-strong" textAnchor={sx(h.t) > W - 220 ? 'end' : 'start'}>
            {formatDay(h.date)} · ${h.equity.toLocaleString('en-US', { maximumFractionDigits: 0 })} · drawdown {pct(h.drawdownPct, 2)}
          </text>
        </g>
      )}
      <DateAxis pts={pts} sx={sx} y={H - 6} />
      {mc && (
        <text x={W - PAD.r} y={PAD.t + 30} className="mf-tick" textAnchor="end">
          shaded: 25th–75th and 5th–95th percentiles of {mc.paths.toLocaleString('en-US')} resampled paths · dashed: median
        </text>
      )}
    </svg>
  );
}

function DrawdownChart({ points }: { points: EquityPoint[] }) {
  const H = 140;
  const pts = points.map((p) => ({ ...p, t: Date.parse(p.date) }));
  const worst = Math.min(0, ...pts.map((p) => p.drawdownPct));
  // A flat zero still draws: the axis keeps a small range so the line and the points are visible.
  const lo = worst < 0 ? worst * 1.3 : -1;
  const { sx, sy } = scales(pts, lo, 0.5, H);
  const xs = pts.map((p) => sx(p.t));
  const line = stepPath(xs, pts.map((p) => sy(p.drawdownPct)));
  const area = xs.length ? `${line}V${sy(0).toFixed(1)}H${xs[0].toFixed(1)}Z` : '';
  const worstAt = pts.find((p) => p.drawdownPct === worst);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="bt-svg" role="img" aria-label={`Drawdown from the running peak; worst ${pct(worst, 2)}`}>
      {ticks(lo, 0, 3).map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={sy(v)} y2={sy(v)} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
          <text x={PAD.l - 6} y={sy(v) + 4} className="mf-tick" textAnchor="end">
            {v === 0 ? '0%' : pct(v, Math.abs(v) < 1 ? 1 : 0)}
          </text>
        </g>
      ))}
      <path d={area} fill={V4.stressFill} />
      <path d={line} fill="none" stroke={V4.stressLine} strokeWidth={1.8} />
      {pts.map((p, i) => (
        <circle key={i} cx={xs[i]} cy={sy(p.drawdownPct)} r={1.8} fill={V4.stressLine} />
      ))}
      {worstAt && (
        <text x={sx(worstAt.t)} y={worst < 0 ? sy(worst) + 13 : sy(0) - 6} className="mf-tick mf-strong" textAnchor="start">
          {worst < 0 ? `worst ${pct(worst, 2)}` : 'no drawdown: equity never fell below its peak'}
        </text>
      )}
      <DateAxis pts={pts} sx={sx} y={H - 6} />
    </svg>
  );
}

function MonteCarloSummary({ mc }: { mc: MonteCarlo }) {
  const dd = mc.maxDrawdownPct.samples;
  const hi = Math.max(...dd, 1);
  const bins = 20;
  const width = hi / bins;
  const counts = Array.from({ length: bins }, (_, i) => dd.filter((v) => v >= i * width && (i === bins - 1 ? v <= hi : v < (i + 1) * width)).length);
  const max = Math.max(...counts, 1);
  const median = mc.maxDrawdownPct.median;
  return (
    <div className="bt-mc">
      <div>
        <span className="eyebrow">Probability of ending with a loss</span>
        <b className="mono">{(mc.lossProbability * 100).toFixed(1)}%</b>
        <span className="dim small">
          {mc.lossProbabilityCi ? `95% interval ${(mc.lossProbabilityCi[0] * 100).toFixed(1)}% to ${(mc.lossProbabilityCi[1] * 100).toFixed(1)}%` : 'Interval not returned'} ·{' '}
          {mc.paths.toLocaleString('en-US')} paths
        </span>
        {mc.detail && <span className="dim small">{mc.detail}</span>}
      </div>
      <figure>
        <figcaption className="eyebrow">Maximum drawdown across {dd.length.toLocaleString('en-US')} paths</figcaption>
        <svg viewBox="0 0 320 90" role="img" aria-label="Histogram of maximum drawdown across resampled paths">
          {counts.map((c, i) => (
            <rect key={i} x={10 + i * 15} y={78 - (c / max) * 66} width={13} height={(c / max) * 66} rx={1.5} fill={V4.stressLine} opacity={0.8} />
          ))}
          {Number.isFinite(median) && (
            <g>
              <line x1={10 + (median / hi) * 300} x2={10 + (median / hi) * 300} y1={8} y2={78} stroke={V4.crosshair} strokeDasharray="3 2" />
              <text x={12 + (median / hi) * 300} y={10} className="mf-tick">
                median {median.toFixed(1)}%
              </text>
            </g>
          )}
          <text x={10} y={89} className="mf-tick">
            0%
          </text>
          <text x={310} y={89} className="mf-tick" textAnchor="end">
            {hi.toFixed(0)}%
          </text>
        </svg>
      </figure>
    </div>
  );
}

// ---------- cost method per pool ----------

function PoolCosts() {
  return (
    <section className="card bt-pools" aria-label="Cost method per pool">
      <div className="bt-chart-head">
        <h2>Cost method per pool</h2>
        <span className="dim small">A $1,000 trade, from each pool&rsquo;s recorded reserves or trades</span>
      </div>
      <table className="table-v4">
        <colgroup>
          <col style={{ width: '18%' }} />
          <col style={{ width: '18%' }} />
          <col style={{ width: '13%' }} />
          <col style={{ width: '15%' }} />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th>Pool</th>
            <th>Method</th>
            <th className="n">Estimated cost</th>
            <th className="n">95% interval</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {BACKTEST_POOLS.map((p) => (
            <PoolCostRow key={p.address} address={p.address} label={p.label} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function PoolCostRow({ address, label }: { address: string; label: string }) {
  const req = useMemo(() => costRequest(address), [address]);
  const run = useRun(req, 0);
  const reading = run.status === 'ok' ? costReading(run.result) : null;
  useReportProvenance(`cost-${address}`, useMemo(() => (run.status === 'ok' ? [{ usedBy: `Trade cost · ${label}`, provenance: run.result.provenance }] : []), [run, label]));
  return (
    <tr>
      <td>
        {label}
        <div className="dim small mono">{address.slice(0, 4)}…{address.slice(-4)}</div>
      </td>
      {run.status === 'loading' ? (
        <td colSpan={4} className="dim">
          Measuring…
        </td>
      ) : run.status === 'error' ? (
        <td colSpan={4}>
          <b>{refusalWords(run.error).title}.</b> <span className="dim">{refusalWords(run.error).detail}</span>
        </td>
      ) : reading ? (
        <>
          <td>{reading.method}</td>
          <td className="n">
            {reading.costUsd != null ? usd(reading.costUsd) : '—'} <span className="dim">({reading.impactPct != null ? `${reading.impactPct.toFixed(3)}%` : '—'})</span>
          </td>
          <td className="n">{reading.ciPct ? `${reading.ciPct[0].toFixed(3)}% to ${reading.ciPct[1].toFixed(3)}%` : '—'}</td>
          <td>
            {reading.states.map((s) => (
              <div key={s.kind} className={`bt-state bt-state-${s.kind}`}>
                {s.text}
              </div>
            ))}
            {reading.trades != null && <div className="dim small">{reading.trades} trades recorded{reading.asOf ? ` · as of ${formatDay(reading.asOf)}` : ''}</div>}
          </td>
        </>
      ) : (
        <td colSpan={4} className="dim">
          The API returned a result this page cannot read.
        </td>
      )}
    </tr>
  );
}

