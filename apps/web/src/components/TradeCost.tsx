'use client';

// On-chain Solana: the trade cost estimator for each pool the API lists with recorded trades (GET /weekend/assets),
// from the API's execution_cost study: the pool fee and the price-impact bound shown apart, then their total. Past
// the largest recorded trade the API gives no estimate from trades, only the reserve-scenario bound, and the page
// says so. The recorded trade sizes are drawn as the API returns them, with the requested size marked.
import { plainError } from '@/lib/provenance';
import { reasonLabel } from '@/lib/reasons';
import type { StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError, type WeekendAsset } from '@/lib/api';
import { fmtBps } from '@/lib/backtest';
import { WEEKEND_MODEL } from '@/lib/modelFit';
import { DEFAULT_POOL } from '@/lib/pools';
import { formatClock, formatDay, secToIso } from '@/lib/time';
import { NEEDS_ENGINE } from '@/lib/engineMode';
import { verdictPill } from './ModelPage';
import { State } from './State';
import { useDataAsOf } from './useDataAsOf';
import { useEngineOffline } from './EngineBoundary';

import { Term } from './Term';
type Run = { status: 'idle' } | { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; result: StudyResult };
const DEFAULT_NOTIONAL = 1000;

interface CostData {
  feeBps: number | null;
  feeKnown: boolean;
  feeReason: string | null;
  impactBoundBps: number | null;
  reserveBoundBps: number | null;
  appliedCostBoundBps: number | null;
  boundLabel: string | null;
  costLabel: string | null;
  unavailableReason: string | null;
  finding: string | null;
  trades: number | null;
  smallestTradeUsd: number | null;
  largestTradeUsd: number | null;
  asOf: string | null;
  method: string | null;
  sizes: number[];
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

function costData(r: StudyResult): CostData | null {
  const d = (r.payload as { data?: Record<string, unknown> }).data;
  if (!d) return null;
  const cal = (d.calibration ?? null) as Record<string, unknown> | null;
  const trades = Array.isArray(cal?.trades) ? (cal!.trades as unknown[]) : [];
  const rows = Array.isArray(d.rows) ? (d.rows as unknown[][]) : [];
  return {
    feeBps: num(d.feeBps),
    feeKnown: d.feeKnown === true,
    feeReason: str(d.feeReason),
    impactBoundBps: num(d.impactBoundBps),
    reserveBoundBps: num(d.reserveBoundBps),
    appliedCostBoundBps: num(d.appliedCostBoundBps),
    boundLabel: str(d.boundLabel),
    costLabel: str(d.costLabel),
    unavailableReason: str(d.unavailableReason),
    finding: str(d.finding),
    trades: num(d.trades),
    smallestTradeUsd: num(d.smallestTradeUsd),
    largestTradeUsd: num(d.largestTradeUsd),
    asOf: str(d.asOf),
    method: str(rows[0]?.[1]),
    sizes: trades.map((t) => (Array.isArray(t) ? num(t[0]) : null)).filter((v): v is number => v != null && v > 0),
  };
}

const usd = (v: number | null) => (v == null ? '—' : `$${v >= 100 ? Math.round(v).toLocaleString('en-US') : v.toFixed(2)}`);

export function TradeCost() {
  const asOf = useDataAsOf();
  const offline = useEngineOffline();
  const [assets, setAssets] = useState<WeekendAsset[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [pool, setPool] = useState('');
  const [size, setSize] = useState(String(DEFAULT_NOTIONAL));
  const [run, setRun] = useState<Run>({ status: 'idle' });
  const [applied, setApplied] = useState<{ pool: string; notional: number } | null>(null);
  useEffect(() => {
    let live = true;
    api
      .weekendAssets()
      .then((r) => {
        if (!live) return;
        setAssets(r.assets);
        const eligible = r.assets.filter((a) => a.eligible && a.poolAddress);
        const initial = eligible.find((a) => a.poolAddress === DEFAULT_POOL.address) ?? eligible[0];
        if (initial?.poolAddress) {
          setPool(initial.poolAddress);
          setApplied({ pool: initial.poolAddress, notional: DEFAULT_NOTIONAL });
        }
      })
      .catch((e: unknown) => live && setListError(describeError(e)));
    return () => {
      live = false;
    };
  }, []);
  const draftNotional = Number(size);
  const valid = Number.isFinite(draftNotional) && draftNotional > 0;
  useEffect(() => {
    if (!applied || asOf == null) return;
    let live = true;
    setRun({ status: 'loading' });
    const to = secToIso(asOf / 1000);
    api
      .runStudy({ studyId: 'execution_cost', params: { pool: applied.pool, notionalUsd: applied.notional }, range: { from: WEEKEND_MODEL.from, to }, workspaceId: 'onchain' })
      .then((result) => live && setRun({ status: 'ok', result }))
      .catch((e: unknown) => live && setRun({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [applied, asOf]);
  const pools = (assets ?? []).filter((a) => a.poolAddress);
  const noPool = (assets ?? []).filter((a) => !a.poolAddress);
  const row = pools.find((a) => a.poolAddress === applied?.pool) ?? null;
  const notional = applied?.notional ?? DEFAULT_NOTIONAL;
  const data = useMemo(() => (run.status === 'ok' ? costData(run.result) : null), [run]);
  const beyond = !!data && (data.unavailableReason === 'insufficient trade sizes' || (data.largestTradeUsd != null && notional > data.largestTradeUsd));

  return (
    <section className="card tc" aria-label="Trade cost estimator">
      <div className="mw-card-head tc-head">
        <h2>Trade cost</h2>
        <span className="dim">pool fee and price impact for one trade, from the pool&rsquo;s recorded trades</span>
      </div>
      <form
        className="tc-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && pool) setApplied({ pool, notional: draftNotional });
        }}
      >
        <label>
          <span>Pool</span>
          <select name="pool" value={pool} onChange={(e) => setPool(e.target.value)} disabled={offline || !pools.length} title={offline ? NEEDS_ENGINE : undefined}>
            {!pools.length && <option value="">{listError ? 'The pool list did not load' : 'Loading the pools…'}</option>}
            {pools.map((a) => (
              <option key={a.poolAddress!} value={a.poolAddress!} disabled={!a.eligible}>
                {a.poolLabel ?? a.symbol}{!a.eligible && ` · ${reasonLabel(a.ineligibleReason ?? 'Not eligible')}`}
              </option>
            ))}
            {noPool.filter((a) => !a.eligible).map((a) => (
              <option key={a.asset} value={a.asset} disabled>
                {a.symbol} · {reasonLabel(a.ineligibleReason ?? 'Not eligible')}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Trade size, USD</span>
          <input name="tradeSize" type="number" min={1} step="any" inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} aria-invalid={!valid} disabled={offline} title={offline ? NEEDS_ENGINE : undefined} />
        </label>
        <button type="submit" className="btn-primary" disabled={offline || !valid || !pool || run.status === 'loading'} title={offline ? NEEDS_ENGINE : undefined}>
          {run.status === 'loading' ? 'Estimating…' : 'Estimate'}
        </button>
        {noPool.length > 0 && (
          <span className="dim small tc-nopool">
            {noPool.map((a) => `${a.symbol}: ${reasonLabel(a.ineligibleReason ?? a.poolUnavailableReason ?? 'No pool listed')}`).join(' · ')}
          </span>
        )}
      </form>

      {(!assets && !listError || run.status === 'loading') && (
        <div className="tc-loading">
          <State kind="loading" title={assets ? 'Estimating the trade cost…' : 'Reading the trading pools…'} compact />
        </div>
      )}
      {run.status === 'idle' && assets && !applied && <p className="dim tc-pad">Pick a pool and a trade size, then Estimate.</p>}
      {listError && <State kind="error" title="The trading pools did not load" error={listError} compact />}
      {run.status === 'error' && <p className="dim tc-pad">The estimate did not run: <span title={run.error}>{plainError(run.error)}</span></p>}
      {run.status === 'ok' && !data && <p className="dim tc-pad">The API returned no cost data for this pool.</p>}
      {data && run.status === 'ok' && (
        <div className="tc-body">
          <dl className="tc-figs">
            <div>
              <dt>
                <Term k="poolFee">Pool fee</Term>
              </dt>
              <dd>{data.feeBps != null ? `${fmtBps(data.feeBps)} bp` : '—'}</dd>
              <dd className="dim small">{data.feeKnown ? 'read from the pool' : reasonLabel(data.feeReason ?? 'Not known')}</dd>
            </div>
            <div>
              <dt>Price impact</dt>
              {beyond ? (
                <>
                  <dd className="tc-none">no estimate beyond recorded trades</dd>
                  <dd className="dim small">
                    <Term k="reserveBound">reserve bound</Term>: at most {data.reserveBoundBps != null ? `${fmtBps(data.reserveBoundBps)} bp` : '—'}
                  </dd>
                </>
              ) : (
                <>
                  <dd>
                    {data.impactBoundBps != null ? (
                      <>
                        at most {fmtBps(data.impactBoundBps)} bp <span className="dim small">(<Term k="impactBound">impact bound</Term>)</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </dd>
                  <dd className="dim small">{data.boundLabel ?? reasonLabel(data.unavailableReason ?? '')}</dd>
                </>
              )}
            </div>
            <div>
              <dt>Total per leg</dt>
              <dd>{data.appliedCostBoundBps != null ? `at most ${fmtBps(data.appliedCostBoundBps)} bp` : '—'}</dd>
              <dd className="dim small">{beyond ? 'fee plus the reserve bound' : 'fee plus the impact bound'}</dd>
            </div>
            <div>
              <dt>Verdict</dt>
              <dd>{verdictPill(run.result.verdict, ' pill-sm') ?? '—'}</dd>
              <dd className="dim small">{reasonLabel(data.unavailableReason ?? '')}</dd>
            </div>
          </dl>
          <SizeStrip sizes={data.sizes} smallest={data.smallestTradeUsd} largest={data.largestTradeUsd} mark={notional} />
          <p className="dim small tc-meta">
            {data.method ? `${data.method} · ` : ''}
            {data.trades != null ? `${data.trades} recorded trades` : ''}
            {row?.poolLabel ? ` · ${row.poolLabel}` : ''}
            {data.asOf ? ` · as of ${formatDay(data.asOf, false)} ${formatClock(data.asOf)}` : ''}
          </p>
          {data.costLabel && <p className="tc-label mono">{data.costLabel}</p>}
        </div>
      )}
    </section>
  );
}

/** The recorded trade sizes on a log axis, the recorded range shaded, and the requested size marked. */
function SizeStrip({ sizes, smallest, largest, mark }: { sizes: number[]; smallest: number | null; largest: number | null; mark: number }) {
  const W = 640;
  const H = 70;
  const m = { l: 12, r: 12 };
  const vals = [...sizes, ...(smallest ? [smallest] : []), ...(largest ? [largest] : []), mark].filter((v) => v > 0);
  if (!vals.length) return null;
  const lo = Math.log10(Math.min(...vals)) - 0.15;
  const hi = Math.log10(Math.max(...vals)) + 0.15;
  const sx = (v: number) => m.l + ((Math.log10(v) - lo) / (hi - lo || 1)) * (W - m.l - m.r);
  const decades: number[] = [];
  for (let e = Math.ceil(lo); e <= Math.floor(hi); e++) decades.push(10 ** e);
  const outside = largest != null && mark > largest;
  return (
    <figure className="tc-strip">
      <figcaption className="dim small">
        Recorded trade sizes ({sizes.length}) · shaded: recorded range {usd(smallest)} to {usd(largest)} · line: your trade {usd(mark)}
        {outside ? ', beyond the recorded range' : ''}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" role="img" aria-label={`${sizes.length} recorded trades from ${usd(smallest)} to ${usd(largest)}; your trade ${usd(mark)}`}>
        {smallest != null && largest != null && <rect x={sx(smallest)} y={8} width={Math.max(1, sx(largest) - sx(smallest))} height={34} className="tc-range" />}
        {sizes.map((v, i) => (
          <line key={i} x1={sx(v)} x2={sx(v)} y1={14} y2={36} className="tc-tick" />
        ))}
        <line x1={sx(mark)} x2={sx(mark)} y1={4} y2={46} className={outside ? 'tc-mark tc-mark-out' : 'tc-mark'} />
        {decades.map((d) => (
          <text key={d} x={sx(d)} y={62} className="mf-tick" textAnchor="middle">
            {usd(d)}
          </text>
        ))}
      </svg>
    </figure>
  );
}
