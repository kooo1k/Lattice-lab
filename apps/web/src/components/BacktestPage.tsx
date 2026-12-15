'use client';

// Backtest (v4, docs/design/v4/Backtest.png): the weekend-gap strategy in plain words, run by the API's walk-forward
// signal_backtest with dated pool costs. Stepwise equity and drawdown (never smoothed), statistics with their
// intervals, the deflated Sharpe with its variant count, results at 0×/1×/2× costs, the cost method per pool, and the
// trade list on demand. When the API refuses, the page says why in its words; it never fills in numbers.
import type { StudyResult } from '@contracts';
import Link from 'next/link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, describeError, type WeekendAssets } from '@/lib/api';
import {
  backtestData,
  backtestRequest,
  costLabel,
  costReading,
  costRequest,
  deflationWords,
  tradeReturnsPct,
  type BreakSplit,
  type SplitSide,
  fmtBps,
  refusalWords,
  strategyFor,
  type BacktestData,
  type CostLevel,
  type StrategySpec,
  type EquityPoint,
  type MonteCarlo,
} from '@/lib/backtest';
import { fmtNum, fmtP } from '@/lib/format';
import { plainError } from '@/lib/provenance';
import { reasonLabel } from '@/lib/reasons';
import { formatClock, formatDay } from '@/lib/time';
import { V4 } from '@/lib/theme';
import { DEFAULT_WEEKEND_ASSET } from '@/lib/workspaces';
import { verdictPill } from './ModelPage';
import { useReportProvenance } from './ProvenanceProvider';
import { ReproKey } from './ReproKey';
import { StressCard, VarEsCard } from './RiskStudies';
import { ResultPlaceholder } from './ResultPlaceholder';
import { State } from './State';
import { AppPageHeader } from './AppPageHeader';
import { useSnapshotAt } from './SnapshotStamp';
import { useDataAsOf } from './useDataAsOf';
import { useEngineOffline } from './EngineBoundary';
import { NEEDS_ENGINE } from '@/lib/engineMode';

import { Term, Terms } from './Term';
import { EventToggles, SvgEventMarks, useEventToggles, useMacroEvents } from './EventMarkers';
import { dayBars, placeEvents } from '@/lib/events';
import type { MacroEvent } from '@/lib/api';
type Run = { status: 'loading' } | { status: 'ok'; result: StudyResult } | { status: 'error'; error: string };

function useRun(req: ReturnType<typeof backtestRequest> | null, seq: number): Run {
  const [run, setRun] = useState<Run>({ status: 'loading' });
  const key = JSON.stringify(req);
  useEffect(() => {
    if (!req) return;
    let alive = true;
    setRun({ status: 'loading' });
    api
      .runStudy({ ...req, workspaceId: 'weekend', record: seq > 0 })
      .then((result) => alive && setRun({ status: 'ok', result }))
      .catch((e) => alive && setRun({ status: 'error', error: e instanceof Error ? e.message : describeError(e) }));
    return () => {
      alive = false;
    };
  }, [key, seq]); // eslint-disable-line react-hooks/exhaustive-deps
  return run;
}

const pct = (v: number | null | undefined, d = 1) => {
  if (v == null || !Number.isFinite(v)) return '—';
  const r = Number(v.toFixed(d));
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(d)}%`;
};
const usd = (v: number) => `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;

/** The asset in the address (?asset=), else the weekend default when the API lists it, else the first eligible one. */
function pickAsset(list: WeekendAssets | null, wanted: string | null): string | null {
  if (!list) return null;
  const ids = list.assets.map((a) => a.asset);
  if (wanted && ids.includes(wanted)) return wanted;
  return ids.includes(DEFAULT_WEEKEND_ASSET) ? DEFAULT_WEEKEND_ASSET : (list.assets.find((a) => a.eligible)?.asset ?? ids[0] ?? null);
}

export function BacktestPage() {
  const dataAsOf = useDataAsOf();
  const offline = useEngineOffline();
  const snapshotAt = useSnapshotAt();
  const [assets, setAssets] = useState<WeekendAssets | null>(null);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const [wanted, setWanted] = useState<string | null>(null);
  useEffect(() => {
    setWanted(new URLSearchParams(window.location.search).get('asset'));
    let live = true;
    api
      .weekendAssets()
      .then((r) => live && setAssets(r))
      .catch((e: unknown) => live && setAssetsError(describeError(e)));
    return () => {
      live = false;
    };
  }, []);
  const assetId = pickAsset(assets, wanted);
  const row = assets?.assets.find((a) => a.asset === assetId) ?? null;
  const spec: StrategySpec | null = row ? strategyFor(row) : null;
  const [training, setTraining] = useState('');
  const [appliedTraining, setAppliedTraining] = useState<number | null>(null);
  const req = useMemo(() => {
    if (!spec?.pool || dataAsOf == null) return null;
    const request = backtestRequest(spec, dataAsOf);
    return appliedTraining == null ? request : { ...request, params: { ...request.params, trainSize: appliedTraining } };
  }, [spec?.pool, spec?.y, spec?.x, spec?.from, appliedTraining, dataAsOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const [seq, setSeq] = useState(0);
  const run = useRun(req, seq);
  const result = req && run.status === 'ok' ? run.result : null;
  const data = backtestData(result);
  useReportProvenance('backtest', useMemo(() => (result ? [{ usedBy: 'Signal backtest', provenance: result.provenance }] : []), [result]));
  const choose = (id: string) => {
    setWanted(id);
    setTraining('');
    setAppliedTraining(null);
    setSeq(0);
    const u = new URL(window.location.href);
    u.searchParams.set('asset', id);
    window.history.replaceState(null, '', u.toString());
  };
  const asOf = result?.provenance.map((p) => p.asOf).filter(Boolean).sort().pop() ?? null;
  const ex = data?.exposure;
  const sample = data ? `${data.heldOut} held-out of ${data.sampleSize ?? '—'} weekends since ${formatDay(spec?.from ?? '')}` : '';
  const updated = asOf && !snapshotAt ? `Data as of ${formatDay(asOf, false)} ${formatClock(asOf)}` : '';
  const metadata = [sample, updated].filter(Boolean).join(' · ');
  const metadataDetail = [
    spec && `${spec.yLabel} ~ ${spec.xLabel}`,
    result?.method.model,
    sample,
    spec?.poolLabel && `Traded in ${spec.poolLabel}`,
    ex && (ex.label || ex.notionalUsd != null) && `Exposure ${ex.label ?? `${usd0(ex.notionalUsd!)} per trade${ex.capitalUsd != null ? ` from ${usd0(ex.capitalUsd)} starting equity` : ''}`}`,
    updated,
    data?.costRange?.sizeNote,
  ].filter(Boolean).join('\n');

  return (
    <div className="page bt">
      <AppPageHeader title={spec ? `Signal check · ${spec.symbol}` : 'Signal check'} metadata={metadata} actions={<>
          <label className="mw-select">
            <span className="sr-only">Asset</span>
            <select
              name="asset"
              value={assetId ?? ''}
              disabled={!assets || offline}
              style={{ width: `calc(${Math.max(12, ...(assets?.assets ?? []).map((a) => `${a.symbol} · ${a.weekendCount} weekends`.length))}ch + 40px)` }}
              onChange={(e) => choose(e.target.value)}
              title={offline ? NEEDS_ENGINE : assetsError ? `The asset list did not load: ${plainError(assetsError)}` : undefined}
            >
              {!assets && <option value="">{assetsError ? 'Assets unavailable' : 'Loading assets…'}</option>}
              {assets?.assets.map((a) => (
                <option key={a.asset} value={a.asset} disabled={!a.eligible}>
                  {a.symbol} · {a.weekendCount} weekends{a.eligible ? '' : ` · ${reasonLabel(a.ineligibleReason ?? 'Not eligible')}`}
                  {a.eligible && !a.poolAddress ? ` · ${reasonLabel(a.poolUnavailableReason ?? 'No on-chain pool')}` : ''}
                </option>
              ))}
            </select>
          </label>
          <Link className="quiet-button" href={assetId ? `/app/weekend?asset=${encodeURIComponent(assetId)}` : '/app/weekend'}>
            Weekend model
          </Link>
          <Link className="quiet-button" href="/ledger">
            Research ledger
          </Link>
          <label className="mw-select">
            <span className="sr-only">Initial training sample</span>
            <select name="trainSize" value={training} onChange={(e) => setTraining(e.target.value)} disabled={offline || !req || run.status === 'loading'} title={offline ? NEEDS_ENGINE : undefined}>
              <option value="">Training · default</option>
              <option value="12">Training · 12 weekends</option>
            </select>
          </label>
          <button type="button" className="btn-primary mw-run" onClick={() => {
            setAppliedTraining(training ? Number(training) : null);
            setSeq((n) => n + 1);
          }} disabled={offline || !req || run.status === 'loading'} title={offline ? NEEDS_ENGINE : undefined}>
            {req && run.status === 'loading' ? 'Running…' : 'Run backtest'}
          </button>
      </>} metadataDetail={metadataDetail} />

      {!assets && !assetsError && <ResultPlaceholder status="Loading the tokenized stocks…" charts={1} />}
      {assetsError && <State kind="error" title="The asset list did not load" error={assetsError} action={{ label: 'Retry', onClick: () => window.location.reload() }} />}
      {spec && !spec.pool && (
        <section className="card bt-refused" role="status" aria-label="No pool to trade">
          <span className="eyebrow">Backtest unavailable for {spec.symbol}</span>
          <h2>{reasonLabel(spec.poolUnavailableReason ?? 'No on-chain pool')}</h2>
          <p className="dim">The backtest trades the token in its Solana pool and charges that pool&rsquo;s fee and price impact; without a pool there is nothing to price.</p>
        </section>
      )}
      {req && run.status === 'loading' && <ResultPlaceholder status="Running the walk-forward backtest…" charts={1} />}
      {req && run.status === 'error' && <Refused error={run.error} onRetry={offline ? undefined : () => setSeq((n) => n + 1)} />}
      {data && result && <Results data={data} result={result} />}

      {spec?.pool && <PoolCosts pool={spec.pool} label={spec.poolLabel ?? spec.pool} />}

      {assetId && spec && (
        <div className="bt-pair bt-risk">
          <VarEsCard asset={assetId} symbol={spec.symbol} />
          <StressCard asset={assetId} symbol={spec.symbol} />
        </div>
      )}

      <p className="bt-foot dim small">
        Past held-out performance under the stated costs, not a forecast or a trade recommendation. Every number on this page comes from the API&rsquo;s backtest and
        trade-cost runs; see the <Link href="/ledger">research ledger</Link> for every variant tested.
      </p>
    </div>
  );
}

const usd0 = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;

function Refused({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const w = refusalWords(error);
  return (
    <section className="card bt-refused" role="status" aria-label="Backtest unavailable">
      <span className="eyebrow">Backtest unavailable</span>
      <h2>{w.title}</h2>
      <p>{w.detail}</p>
      <p className="dim small">
        {plainError(error)}
      </p>
      <div className="bt-refused-actions">
        <button type="button" className="action-button" onClick={onRetry} disabled={!onRetry} title={onRetry ? undefined : NEEDS_ENGINE}>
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

function Cell({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="mw-cell">
      <span className="mw-k">
        <Terms text={k} />
      </span>
      {children}
    </div>
  );
}

/** One cost level: its label and per-leg cost, total return with its interval, and its own verdict. */
function CostLevelRow({ label, level, verdict }: { label: string; level: CostLevel; verdict: StudyResult['verdict'] }) {
  const bps = level.referenceCostBps;
  return (
    <Cell k={`Return · ${label}${bps != null ? ` (${fmtBps(Math.round(bps * 10) / 10)} bp)` : ''}`}>
      <span><b>{pct(level.totalReturnPct)}</b> {metricRange(level.totalReturnCi, pct)}</span>
      {level.verdict !== verdict && verdictPill(level.verdict ?? undefined, ' pill-sm')}
      {level.costDriven && <span className="pill pill-warn pill-sm no-dot" title="No edge before costs, and the return interval after costs is entirely below zero">cost-driven loss</span>}
    </Cell>
  );
}

const metricRange = (range: readonly [number, number] | null, format: (n: number) => string) =>
  range ? <span className="dim">[{format(range[0])}, {format(range[1])}]</span> : null;
const sharpeValue = (n: number | null) => fmtNum(n, 2);
const rateValue = (n: number, digits = 1) => `${fmtNum(n * 100, digits)}%`;

/** The release calendar and the switched-on types, shared by the equity and drawdown charts. */
type EventItems = { all: MacroEvent[]; on: ReadonlySet<string> } | null;

export function Results({ data, result, showRepro = true }: { data: BacktestData; result: StudyResult; showRepro?: boolean }) {
  // Macro releases: off by default on the equity and drawdown charts.
  const allEvents = useMacroEvents();
  const [evOn, evToggle] = useEventToggles(false);
  const evItems: EventItems = allEvents ? { all: allEvents, on: evOn } : null;
  const mc = data.monteCarlo;
  const note = data.evidenceNote;
  const label = costLabel(data);
  const level = data.costRange ? 'fee + impact bound' : 'applied costs';
  const check = note?.closestCheck;
  const checkUnit = check && /^Return (before|after) costs,/.test(check.label) ? '%' : '';
  return (
    <>
      {/* Verdict first: the answer, its numbers with intervals, and what would change it. */}
      <section className="card bt-strip" aria-label="Verdict">
        <div className="bt-summary-verdict">{verdictPill(result.verdict)} <strong>{data.finding}</strong></div>
        <div className="bt-metrics">
          {data.costRange ? (
            <>
              <CostLevelRow label="pool fee only" level={data.costRange.lower} verdict={result.verdict} />
              <CostLevelRow label="fee + impact bound" level={data.costRange.upper} verdict={result.verdict} />
            </>
          ) : (
            <Cell k="Return · applied costs">
              <span><b>{pct(data.totalReturnPct)}</b> {metricRange(data.totalReturnCi, pct)}</span>
            </Cell>
          )}
          <Cell k={`Sharpe, annualised · ${level}`}>
            <span><b>{sharpeValue(data.sharpe)}</b> {metricRange(data.sharpeCi, sharpeValue)}</span>
          </Cell>
          <Cell k={data.variantCount > 1 ? 'Deflated Sharpe' : 'P(Sharpe > 0)'}>
            <b title={data.deflationNote ?? deflationWords(data.variantCount)}>
              {data.deflatedSharpe == null ? '—' : data.variantCount > 1 ? fmtNum(data.deflatedSharpe, 2) : rateValue(data.deflatedSharpe, 0)}
            </b>
            {data.variantCount > 1 && <span className="dim">{data.variantCount} variants tested</span>}
          </Cell>
          <Cell k={`Chance of a loss · ${level}`}>
            {mc ? (
              <>
                <span><b>{rateValue(mc.lossProbability)}</b> {metricRange(mc.lossProbabilityCi, rateValue)}</span>
                <span className="dim">{fmtNum(mc.paths, 0)} <Term k="monteCarlo">resampled paths</Term></span>
              </>
            ) : <span className="dim">Not returned</span>}
          </Cell>
          <Cell k="Profitable trades">
            <span><b>{data.hitRate == null ? '—' : rateValue(data.hitRate)}</b> {metricRange(data.hitRateCi, (n) => rateValue(n, 0))}</span>
          </Cell>
        </div>
        <p className="bt-summary-note">
          {data.heldOut} <Term k="walkForward">held-out</Term> of {data.sampleSize ?? '—'} weekends · {data.trades.length} trades
        </p>
        {note && (
          <p className="bt-summary-note">
            <strong>What would change the verdict</strong> · {note.text}
            {check && <> {check.label} {fmtNum(check.value, 2)}{checkUnit}, needs {check.direction === 'at_least' ? 'at least' : 'at most'} {fmtNum(check.threshold, 2)}{checkUnit}.</>}
            {typeof note.additionalObservations === 'number' && <> About {note.additionalObservations} more weekends.</>}
          </p>
        )}
        {showRepro && <ReproKey result={result} />}
      </section>

      <section className="card bt-chart" aria-label="Equity and drawdown">
        <div className="mw-card-head">
          <h2>{mc ? 'Equity over resampled paths' : 'Equity'}</h2>
          <span className="dim">stepwise: equity changes only when a trade closes · $10,000 start · {label}</span>
        </div>
        <EventToggles on={evOn} toggle={evToggle} />
        <EquityChart points={data.equity} mc={mc} events={evItems} />
        <div className="mw-card-head">
          <h2>
            <Term k="drawdown">Drawdown</Term>
          </h2>
          <span className="dim">from the running peak</span>
        </div>
        <DrawdownChart points={data.equity} events={evItems} />
      </section>

      <div className="bt-pair">
        <section className="card" aria-label="Maximum drawdown across resampled paths">
          <div className="mw-card-head">
            <h2>
              Maximum <Term k="drawdown">drawdown</Term>
            </h2>
            <span className="dim">{mc ? `across ${mc.maxDrawdownPct.samples.length.toLocaleString('en-US')} resampled paths` : 'not returned'}</span>
          </div>
          {mc ? <Histogram values={mc.maxDrawdownPct.samples} unit="%" marker={{ value: mc.maxDrawdownPct.median, label: `median ${fmtNum(mc.maxDrawdownPct.median, 1)}%` }} xLabel="largest fall from a peak, %" tone="neg" /> : <p className="dim bt-pad">The API returned no resampled paths.</p>}
          {mc?.detail && <p className="dim small bt-pad">{mc.detail}</p>}
        </section>
        <section className="card" aria-label="Per-trade returns">
          <div className="mw-card-head">
            <h2>Per-trade return</h2>
            <span className="dim">{data.trades.length} trades · net of both legs&rsquo; costs</span>
          </div>
          {data.trades.length ? (
            <Histogram values={tradeReturnsPct(data.trades)} unit="%" marker={{ value: 0, label: 'break-even' }} xLabel="return per trade after costs, %" signed />
          ) : (
            <p className="dim bt-pad">No trades: the strategy stayed in cash.</p>
          )}
        </section>
      </div>

      <div className="bt-pair">
        <section className="card" aria-label="Cost sensitivity">
          <div className="mw-card-head">
            <h2>Cost sensitivity</h2>
            <span className="dim">total return with its 95% interval at each cost level</span>
          </div>
          <Sensitivity rows={data.sensitivity} lower={data.costRange?.lower ?? null} upper={data.costRange?.upper ?? null} />
          <p className="small bt-pad">
            <b>{label}.</b> <span className="dim">{data.costBasis ?? ''}</span>
          </p>
        </section>
        <section className="card" aria-label="Before and after the break">
          <div className="mw-card-head">
            <h2>Before and after the break</h2>
            <span className="dim">{data.breakSplit ? `break ${formatDay(data.breakSplit.date, false)}${data.breakSplit.p != null ? ` · p ${fmtP(data.breakSplit.p)}` : ''}` : 'no break detected'}</span>
          </div>
          {data.breakSplit ? <Split s={data.breakSplit} /> : <p className="dim bt-pad">The weekend model found no structural break, so the run is not split.</p>}
        </section>
      </div>

      <details className="card bt-detail app-details" aria-label="Trade list" open>
        <summary>Details · trades</summary>
        <div className="mw-card-head">
          <span className="dim">{data.trades.length} trades · each forecast uses only weekends before its entry</span>
        </div>
        <TradeList data={data} />
      </details>
    </>
  );
}

/** Total return at each cost level as a dot with its 95% interval, against zero: no costs, the pool fee only, the fee
 * plus the impact bound (1×) and twice that (2×). Row names are the API's level labels. */
function Sensitivity({ rows, lower, upper }: { rows: BacktestData['sensitivity']; lower: CostLevel | null; upper: CostLevel | null }) {
  type Row = { key: string; name: string; v: number; ci: [number, number] | null; main: boolean };
  const name = (m: number) => (m === 0 ? 'No costs' : upper?.label ? `${m === 1 ? '' : `${m}× `}${upper.label}${m === 1 ? ' (1×)' : ''}` : `${m}× costs`);
  const all: Row[] = rows.map((r) => ({ key: `m${r.costMultiplier}`, name: name(r.costMultiplier), v: r.totalReturnPct, ci: r.totalReturnCi, main: r.costMultiplier === 1 }));
  if (lower?.totalReturnPct != null) all.splice(Math.min(1, all.length), 0, { key: 'fee', name: lower.label || 'Pool fee only', v: lower.totalReturnPct, ci: lower.totalReturnCi, main: false });
  if (!all.length) return <p className="dim bt-pad">Not returned.</p>;
  const W2 = 560;
  const rowH = 40;
  const M = { l: 200, r: 24, t: 8, b: 28 };
  const H2 = M.t + all.length * rowH + M.b;
  const vals = all.flatMap((r) => [r.v, ...(r.ci ?? [])]).concat(0);
  const lo0 = Math.min(...vals);
  const hi0 = Math.max(...vals);
  const pad = (hi0 - lo0) * 0.08 || 1;
  const [lo, hi] = [lo0 - pad, hi0 + pad];
  const sx = (v: number) => M.l + ((v - lo) / (hi - lo)) * (W2 - M.l - M.r);
  return (
    <svg viewBox={`0 0 ${W2} ${H2}`} className="bt-svg bt-pad" role="img" aria-label="Total return at each cost level with 95% intervals">
      {ticks(lo, hi, 5).map((v) => (
        <g key={v}>
          <line x1={sx(v)} x2={sx(v)} y1={M.t} y2={H2 - M.b} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
          <text x={sx(v)} y={H2 - 8} className="mf-tick" textAnchor="middle">
            {pct(v, 0)}
          </text>
        </g>
      ))}
      {all.map((r, i) => {
        const y = M.t + i * rowH + rowH / 2;
        return (
          <g key={r.key}>
            <text x={0} y={y + 4} className={r.main ? 'mf-tick mf-strong' : 'mf-tick'}>
              {r.name}
            </text>
            {r.ci && <line x1={sx(r.ci[0])} x2={sx(r.ci[1])} y1={y} y2={y} stroke={V4.fit} strokeWidth={r.main ? 6 : 4} strokeLinecap="round" opacity={0.35} />}
            <circle cx={sx(r.v)} cy={y} r={r.main ? 6 : 5} fill={V4.fit} stroke={V4.surface} strokeWidth={2} />
            <text x={sx(r.v)} y={y - 11} className="mf-tick mf-strong" textAnchor="middle">
              {pct(r.v)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Each side of the break: held-out weekends and trades, and the returns when both sides have enough trades. */
function Split({ s }: { s: BreakSplit }) {
  const rows: [string, (x: SplitSide) => string][] = [
    ['Held-out weekends', (x) => String(x.observations)],
    ['Trades', (x) => String(x.trades)],
    ['Total return after costs', (x) => (x.totalReturnPct != null ? `${pct(x.totalReturnPct)}${x.totalReturnCi ? ` [${pct(x.totalReturnCi[0])}, ${pct(x.totalReturnCi[1])}]` : ''}` : '—')],
    ['Annualised Sharpe', (x) => (x.sharpe != null ? `${fmtNum(x.sharpe, 2)}${x.sharpeCi ? ` [${fmtNum(x.sharpeCi[0], 2)}, ${fmtNum(x.sharpeCi[1], 2)}]` : ''}` : '—')],
    ['Profitable trades', (x) => (x.hitRate != null ? `${(x.hitRate * 100).toFixed(0)}%${x.hitRateCi ? ` [${Math.round(x.hitRateCi[0] * 100)}–${Math.round(x.hitRateCi[1] * 100)}%]` : ''}` : '—')],
  ];
  return (
    <div className="bt-pad">
      <table className="mw-kv">
        <thead>
          <tr>
            <th />
            <th>Before {formatDay(s.date, false)}</th>
            <th>From {formatDay(s.date, false)}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, f]) => (
            <tr key={k}>
              <th>{k}</th>
              <td>{f(s.before)}</td>
              <td>{f(s.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={`small ${s.sufficient ? '' : 'bt-warn'}`}>{s.text}{!s.sufficient && ' Each side needs at least 10 trades before returns are reported.'}</p>
    </div>
  );
}

/** A histogram of API values (the bins only count them), with one labelled reference line. */
function Histogram({ values, marker, xLabel, signed = false, tone = 'base' }: { values: number[]; unit: string; marker: { value: number; label: string }; xLabel: string; signed?: boolean; tone?: 'base' | 'neg' }) {
  const W2 = 560;
  const H2 = 210;
  const M = { l: 40, r: 16, t: 22, b: 40 };
  const lo0 = Math.min(...values, signed ? marker.value : 0);
  const hi0 = Math.max(...values, marker.value);
  const bins = 24;
  const width = (hi0 - lo0) / bins || 1;
  const counts = Array.from({ length: bins }, (_, i) => values.filter((v) => (i === bins - 1 ? v >= lo0 + i * width : v >= lo0 + i * width && v < lo0 + (i + 1) * width)).length);
  const max = Math.max(...counts, 1);
  const sx = (v: number) => M.l + ((v - lo0) / (hi0 - lo0 || 1)) * (W2 - M.l - M.r);
  const sy = (c: number) => H2 - M.b - (c / max) * (H2 - M.t - M.b);
  const bw = (W2 - M.l - M.r) / bins;
  return (
    <svg viewBox={`0 0 ${W2} ${H2}`} className="bt-svg bt-pad" role="img" aria-label={`Histogram of ${values.length} values: ${xLabel}`}>
      {ticks(0, max, 3).map((c) => (
        <g key={c}>
          <line x1={M.l} x2={W2 - M.r} y1={sy(c)} y2={sy(c)} className={c === 0 ? 'mf-zero' : 'mf-grid'} />
          <text x={M.l - 6} y={sy(c) + 4} className="mf-tick" textAnchor="end">
            {c}
          </text>
        </g>
      ))}
      {counts.map((c, i) => {
        const mid = lo0 + (i + 0.5) * width;
        const fill = tone === 'neg' ? V4.stressLine : signed && mid < 0 ? V4.barNeg : V4.fit;
        return c ? <rect key={i} x={M.l + i * bw + 1} y={sy(c)} width={Math.max(1, bw - 2)} height={sy(0) - sy(c)} rx={1.5} fill={fill} opacity={0.85} /> : null;
      })}
      {ticks(lo0, hi0, 5).map((v) => (
        <text key={v} x={sx(v)} y={H2 - M.b + 14} className="mf-tick" textAnchor="middle">
          {signed ? pct(v, 0) : `${fmtNum(v, 0)}%`}
        </text>
      ))}
      <line x1={sx(marker.value)} x2={sx(marker.value)} y1={M.t - 6} y2={H2 - M.b} stroke={V4.crosshair} strokeDasharray="4 3" />
      <text x={sx(marker.value) + 4} y={M.t - 8} className="mf-tick mf-strong">
        {marker.label}
      </text>
      <text x={(M.l + W2 - M.r) / 2} y={H2 - 6} className="mf-axis-label" textAnchor="middle">
        {xLabel}
      </text>
      <text x={10} y={(M.t + H2 - M.b) / 2} className="mf-axis-label" textAnchor="middle" transform={`rotate(-90 10 ${(M.t + H2 - M.b) / 2})`}>
        count
      </text>
    </svg>
  );
}

function TradeList({ data }: { data: BacktestData }) {
  const [all, setAll] = useState(false);
  if (!data.trades.length) return <p className="dim bt-pad">No trades: every held-out forecast was zero or negative, so the strategy stayed in cash.</p>;
  const shown = all ? data.trades : data.trades.slice(-12).reverse();
  return (
    <div className="bt-trades bt-pad">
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
          {shown.map((t) => (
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
      {data.trades.length > 12 && (
        <button type="button" className="wb-link" onClick={() => setAll((a) => !a)}>
          {all ? 'Show the latest 12' : `Show all ${data.trades.length} trades, oldest first`}
        </button>
      )}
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

function EquityChart({ points, mc, events }: { points: EquityPoint[]; mc: MonteCarlo | null; events: EventItems }) {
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
          <path d={band('p05', 'p95')} fill="var(--chart-fan-outer)" />
          <path d={band('p25', 'p75')} fill="var(--chart-fan-inner)" />
          <path d={stepPath(fx, fan.map((r) => sy(r.median)))} fill="none" stroke={V4.grey} strokeWidth={1.5} strokeDasharray="5 3" />
        </>
      )}
      <path d={stepPath(xs, pts.map((p) => sy(p.equity)))} fill="none" stroke={V4.fit} strokeWidth={2} />
      {pts.map((p, i) => (
        <circle key={i} cx={xs[i]} cy={sy(p.equity)} r={2} fill={V4.fit} />
      ))}
      {events && events.on.size > 0 && pts.length > 0 && (
        <SvgEventMarks items={placeEvents(events.all, events.on, dayBars(pts[0].t, pts[pts.length - 1].t))} x={sx} top={PAD.t} bottom={H - PAD.b} />
      )}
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

function DrawdownChart({ points, events }: { points: EquityPoint[]; events: EventItems }) {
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
      {events && events.on.size > 0 && pts.length > 0 && (
        <SvgEventMarks items={placeEvents(events.all, events.on, dayBars(pts[0].t, pts[pts.length - 1].t))} x={sx} top={PAD.t} bottom={H - PAD.b} />
      )}
      {worstAt && (
        <text x={sx(worstAt.t)} y={worst < 0 ? sy(worst) + 13 : sy(0) - 6} className="mf-tick mf-strong" textAnchor="start">
          {worst < 0 ? `worst ${pct(worst, 2)}` : 'no drawdown: equity never fell below its peak'}
        </text>
      )}
      <DateAxis pts={pts} sx={sx} y={H - 6} />
    </svg>
  );
}

// ---------- cost method per pool ----------

function PoolCosts({ pool, label }: { pool: string; label: string }) {
  const asOf = useDataAsOf();
  const req = useMemo(() => asOf == null ? null : costRequest(pool, 1000, asOf), [asOf, pool]);
  const run = useRun(req, 0);
  const reading = run.status === 'ok' ? costReading(run.result) : null;
  useReportProvenance(`cost-${pool}`, useMemo(() => (run.status === 'ok' ? [{ usedBy: `Trade cost · ${label}`, provenance: run.result.provenance }] : []), [run, label]));
  return (
    <section className="card bt-pools" aria-label="Trade cost in this pool">
      <div className="bt-chart-head">
        <h2>Trade cost in this pool</h2>
        <span className="dim small">
          {label} · <span className="mono">{pool.slice(0, 4)}…{pool.slice(-4)}</span>
          {reading ? ` · a $${Math.round(reading.notionalUsd).toLocaleString('en-US')} trade` : ''}
          {reading?.asOf ? ` · as of ${formatDay(reading.asOf)}` : ''}
        </span>
      </div>
      {run.status === 'loading' ? (
        <p className="dim bt-pad">Measuring…</p>
      ) : run.status === 'error' ? (
        <p className="bt-pad">
          <b>{refusalWords(run.error).title}.</b> <span className="dim">{refusalWords(run.error).detail}</span>
        </p>
      ) : reading ? (
        <table className="table-v4">
          <thead>
            <tr>
              <th>Method</th>
              <th className="n">
                <Term k="poolFee">Pool fee</Term>
              </th>
              <th className="n">
                Price impact <span className="dim">(<Term k="impactBound">bound</Term>)</span>
              </th>
              <th>Cost per leg</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                {reading.method}
                {reading.trades != null && <div className="dim small">{reading.trades} trades recorded</div>}
              </td>
              <td className="n">{reading.feeBps != null ? `${fmtBps(reading.feeBps)} bp` : <span className="dim">{reasonLabel(reading.feeReason ?? 'Unknown')}</span>}</td>
              <td className="n">
                {reading.impactPct != null ? (
                  <>
                    {fmtNum(reading.impactPct, 3)}%{reading.ciPct && <span className="dim"> [{fmtNum(reading.ciPct[0], 3)}, {fmtNum(reading.ciPct[1], 3)}]</span>}
                  </>
                ) : reading.impactBoundBps != null ? (
                  `at most ${fmtBps(Math.round(reading.impactBoundBps * 100) / 100)} bp`
                ) : (
                  '—'
                )}
              </td>
              <td>{reading.costLabel ?? '—'}</td>
              <td className="dim">{reasonLabel(reading.unavailableReason ?? reading.feeReason ?? '')}</td>
            </tr>
          </tbody>
        </table>
      ) : (
        <p className="dim bt-pad">The API returned a result this page cannot read.</p>
      )}
    </section>
  );
}
