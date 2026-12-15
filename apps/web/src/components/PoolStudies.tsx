'use client';

// On-chain Solana (BL-16), second part: pool depth (how much of the base token a pool absorbs within each impact
// limit) and exit liquidity (whether each holding can leave through its pool within a limit). Both are POST
// /studies/run; the page draws what the API returns and says plainly when a pool cannot be measured.
import type { Instrument, StudyResult } from '@contracts';
import { useWallet } from '@solana/wallet-adapter-react';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError, type WeekendAsset } from '@/lib/api';
import { fmtNum, VERDICT } from '@/lib/format';
import { NEEDS_ENGINE } from '@/lib/engineMode';
import { DEFAULT_POOL, depthBars, depthRequest, EXIT_STATUS, exitRequest, exitRows, isSolanaAddress, poolError, walletExitHoldings, type Holding } from '@/lib/pools';
import { useReportProvenance } from './ProvenanceProvider';
import { State } from './State';
import { ProvenanceLine } from './StudyResultView';
import { useWalletHoldings, WalletCards } from './WalletStress';
import { useDataEnd } from './useDataAsOf';
import { useEngineOffline } from './EngineBoundary';
import { useSnapshotMode } from './SnapshotStamp';

type Run = { status: 'idle' } | { status: 'loading' } | { status: 'ok'; result: StudyResult } | { status: 'error'; error: string };

function useStudy(req: object | null, seq: number): Run {
  const [run, setRun] = useState<Run>({ status: 'idle' });
  const key = JSON.stringify(req);
  useEffect(() => {
    if (!req) return setRun({ status: 'idle' });
    let alive = true;
    setRun({ status: 'loading' });
    api
      .runStudy({ ...(req as Parameters<typeof api.runStudy>[0]), workspaceId: 'onchain' })
      .then((result) => alive && setRun({ status: 'ok', result }))
      .catch((e) => {
        if (!alive) return;
        const raw = e instanceof Error ? e.message : describeError(e);
        setRun({ status: 'error', error: poolError(raw) });
      });
    return () => {
      alive = false;
    };
  }, [key, seq]); // eslint-disable-line react-hooks/exhaustive-deps
  return run;
}

const pill = (tone: string) => (tone === 'pos' ? 'pill-sig' : tone === 'warn' ? 'pill-warn' : 'pill-ns');

export function PoolStudies({ instruments }: { instruments: readonly Instrument[] }) {
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const holdings = useWalletHoldings(wallet);
  const depth = usePoolDepth();
  return (
    <div className="pools">
      {wallet ? (
        <>
          <PoolDepth depth={depth} />
          <WalletExitLiquidity key={wallet} holdings={holdings} instruments={instruments} />
        </>
      ) : <ManualPoolStudies depth={depth} instruments={instruments} />}
      <WalletCards instruments={instruments} wallet={wallet} holdings={holdings} />
    </div>
  );
}

function WalletExitLiquidity({ holdings, instruments }: { holdings: ReturnType<typeof useWalletHoldings>; instruments: readonly Instrument[] }) {
  const end = useDataEnd();
  const [pools, setPools] = useState<WeekendAsset[] | null>(null);
  const [catalogueError, setCatalogueError] = useState<string | null>(null);
  const [draftLimit, setDraftLimit] = useState('2');
  const [limit, setLimit] = useState(2);
  const [seq, setSeq] = useState(0);
  useEffect(() => {
    let active = true;
    api.weekendAssets()
      .then(({ assets }) => { if (active) setPools(assets); })
      .catch((error: unknown) => { if (active) setCatalogueError(describeError(error)); });
    return () => { active = false; };
  }, []);

  const positions = useMemo(() => holdings.status === 'ok' ? walletExitHoldings(holdings.portfolio.holdings, pools ?? []) : [], [holdings, pools]);
  const inputs = useMemo(() => positions.flatMap(({ instrumentId, amount, pool }) =>
    pool?.poolAddress && amount > 0 ? [{ asset: instrumentId, amount, pool: pool.poolAddress }] : []), [positions]);
  const run = useStudy(useMemo(() => end != null && inputs.length ? exitRequest(inputs, limit, end) : null, [end, inputs, limit]), seq);
  const result = run.status === 'ok' ? run.result : null;
  useReportProvenance('exit-liquidity', useMemo(() => result ? [{ usedBy: 'Wallet exit liquidity', provenance: result.provenance }] : [], [result]));
  const rows = new Map(exitRows(result, instruments).map((row) => [row.assetId, row]));
  const loading = holdings.status === 'loading' || (!pools && !catalogueError) || (inputs.length > 0 && run.status === 'idle') || run.status === 'loading';
  const valid = Number(draftLimit) > 0 && Number(draftLimit) < 100;
  const unavailable = holdings.status === 'error' ? holdings.error : catalogueError ?? (run.status === 'error' ? run.error : result?.refusal?.reason);

  return (
    <section className="pool-card" aria-label="Exit liquidity">
      <header><h3>Exit liquidity</h3></header>
      <p className="small muted">Wallet holdings and the proceeds within the selected price-impact limit. Read-only.</p>
      <form className="exit-form exit-actions" onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          setLimit(Number(draftLimit));
          setSeq((previous) => previous + 1);
        }
      }}>
        <label>
          <span>Impact limit, %</span>
          <input name="limit" className="mono" inputMode="decimal" value={draftLimit} onChange={(e) => setDraftLimit(e.target.value)} aria-invalid={!valid} />
        </label>
        <button type="submit" className="btn-primary" disabled={!valid || !inputs.length || loading}>Check exits</button>
        {!valid && <span className="error small" role="alert">The impact limit must be between 0 and 100%.</span>}
      </form>
      {loading && !unavailable && <State compact kind="loading" title="Reading holdings and exit quotes…" />}
      {unavailable && <State compact kind="error" title="The exits could not all be checked" error={unavailable} />}
      {!loading && !unavailable && positions.length === 0 && <State compact kind="empty" title="No holdings in this wallet" />}
      {positions.length > 0 && pools && (
        <div className="screen-table-wrap">
          <table className="screen-table mono" aria-label="Wallet exit capacity">
            <thead><tr>
              <th scope="col">Token</th><th scope="col" className="right">Held</th><th scope="col">Pool</th>
              <th scope="col" className="right">Sellable within {limit}%</th><th scope="col" className="right">Left unsold</th>
              <th scope="col" className="right">Proceeds, USD</th><th scope="col">Result</th>
            </tr></thead>
            <tbody>{positions.map((position) => {
              const mint = instruments.find((i) => i.id === position.instrumentId)?.ids.solanaMint;
              const row = (mint ? rows.get(mint) : null) ?? rows.get(position.instrumentId);
              const outcome = row ? EXIT_STATUS[row.status]?.label ?? 'Quote unavailable'
                : position.pool ? loading ? 'Checking pool' : 'Quote unavailable' : 'No pool listed';
              return (
                <tr key={position.instrumentId}>
                  <th scope="row">{position.symbol || 'Unnamed token'}</th>
                  <td className="right">{fmtNum(position.amount)}</td>
                  <td title={position.pool?.poolAddress ?? undefined}>{position.pool?.poolLabel ?? position.pool?.poolAddress ?? '—'}</td>
                  <td className="right">{fmtNum(row?.permitted)}</td>
                  <td className="right">{fmtNum(row?.unfilled)}</td>
                  <td className="right">{row?.permittedUsd == null ? '—' : `$${fmtNum(row.permittedUsd)}`}</td>
                  <td>{outcome}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      {result && <ProvenanceLine provenance={result.provenance} />}
    </section>
  );
}

function usePoolDepth() {
  const end = useDataEnd();
  const [draft, setDraft] = useState(DEFAULT_POOL.address);
  const [pool, setPool] = useState(DEFAULT_POOL.address);
  const [seq, setSeq] = useState(0);
  const run = useStudy(useMemo(() => end == null ? null : depthRequest(pool, end), [end, pool]), seq);
  const result = run.status === 'ok' ? run.result : null;
  const { bars, unit } = depthBars(result);
  const max = Math.max(...bars.map((b) => b.capacity), 0);
  const refusal = result?.refusal;
  const v = !refusal && result?.verdict ? VERDICT[result.verdict] : null;
  useReportProvenance('pool-depth', useMemo(() => (result ? [{ usedBy: 'Pool depth', provenance: result.provenance }] : []), [result]));
  return { draft, setDraft, pool, setPool, setSeq, run, result, bars, unit, max, refusal, v };
}

function PoolDepth({ depth, hidden = false, summarized = false }: { depth: ReturnType<typeof usePoolDepth>; hidden?: boolean; summarized?: boolean }) {
  const offline = useEngineOffline();
  const { draft, setDraft, pool, setPool, setSeq, run, result, bars, unit, max, refusal, v } = depth;
  const bad = draft.trim() !== '' && !isSolanaAddress(draft);

  return (
    <section id="pool-depth" className="pool-card" aria-label="Pool depth" hidden={hidden}>
      <header>
        <h3>Pool depth</h3>
        {v && <span className={`pill ${pill(v.tone)}`}>{v.label}</span>}
      </header>
      <p className="small muted">How much of the base token this pool absorbs before a sale moves the price by each limit, fees included.</p>
      <form
        className="pool-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (isSolanaAddress(draft)) {
            setPool(draft.trim());
            setSeq((n) => n + 1);
          }
        }}
      >
        <label>
          <span>Solana pool address</span>
          <input name="pool" className="mono" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} aria-invalid={bad} disabled={offline} title={offline ? NEEDS_ENGINE : undefined} />
        </label>
        <button type="submit" className="btn-primary" disabled={offline || bad || !draft.trim()} title={offline ? NEEDS_ENGINE : undefined}>
          Measure
        </button>
      </form>
      {pool === DEFAULT_POOL.address && <p className="small dim">{DEFAULT_POOL.label}</p>}
      {bad && (
        <span className="error small" role="alert">
          That is not a Solana address.
        </span>
      )}
      {run.status === 'loading' && <State compact kind="loading" title="Reading the pool…" />}
      {run.status === 'error' && (
        <State
          compact
          kind="error"
          title="This pool’s depth cannot be measured"
          error={run.error}
          action={offline || /does not publish|not a Solana|no Solana pool/.test(run.error) ? undefined : { label: 'Retry', onClick: () => setSeq((n) => n + 1) }}
        />
      )}
      {refusal && !summarized && <State compact kind="empty" title="This pool’s depth cannot be measured">{refusal.reason}</State>}
      {result && !refusal && bars.length === 0 && <State compact kind="empty" title="The study returned no capacity figures" />}
      {result && bars.length > 0 && (
        <>
          <div className="depth-bars" role="table" aria-label={`Sell capacity by price impact, ${unit}`}>
            {bars.map((b) => (
              <div key={b.impactPct} className="depth-row" role="row">
                <span role="rowheader">{b.impactPct}% impact</span>
                <span className="depth-track" aria-hidden="true">
                  <i style={{ width: `${max > 0 ? (b.capacity / max) * 100 : 0}%` }} />
                </span>
                <span role="cell" className="mono right">
                  {fmtNum(b.capacity)} <span className="dim">{unit}</span>
                </span>
              </div>
            ))}
          </div>
          <ProvenanceLine provenance={result.provenance} />
        </>
      )}
    </section>
  );
}

const DEFAULT_HOLDING: Holding = { asset: 'nvdax', amount: 100, pool: DEFAULT_POOL.address };

function ManualPoolStudies({ depth, instruments }: { depth: ReturnType<typeof usePoolDepth>; instruments: readonly Instrument[] }) {
  const end = useDataEnd();
  const offline = useEngineOffline();
  const snapshot = useSnapshotMode();
  const [show, setShow] = useState(false);
  const tokens = useMemo(() => instruments.filter((i) => i.ids.solanaMint), [instruments]);
  const [draft, setDraft] = useState<Holding[]>([DEFAULT_HOLDING]);
  const [limit, setLimit] = useState('2');
  const [applied, setApplied] = useState<{ holdings: Holding[]; limit: number }>({ holdings: [DEFAULT_HOLDING], limit: 2 });
  const [seq, setSeq] = useState(0);
  const run = useStudy(useMemo(() => end == null ? null : exitRequest(applied.holdings, applied.limit, end), [applied, end]), seq);
  const result = run.status === 'ok' ? run.result : null;
  const rows = useMemo(() => exitRows(result, instruments), [result, instruments]);
  const v = result?.verdict ? VERDICT[result.verdict] : null;
  useReportProvenance('exit-liquidity', useMemo(() => (result ? [{ usedBy: 'Exit liquidity', provenance: result.provenance }] : []), [result]));
  // An unpriced exit can have other causes. Pair it with the depth study's exact
  // refusal for the same pool before attributing it to the missing ticks.
  const summarized = snapshot
    && depth.refusal?.reason === 'The pool snapshot lacks active tick ranges needed to estimate depth.'
    && applied.holdings.length === 1 && applied.holdings[0].pool.trim() === depth.pool
    && rows.length === 1 && rows[0].status === 'unpriced_or_no_pool';
  const collapsed = summarized && !show;

  const lim = Number(limit);
  const invalid =
    !(lim > 0 && lim < 100) ? 'The impact limit must be between 0 and 100%.' : draft.some((h) => !(h.amount > 0)) ? 'Each amount must be above zero.' : draft.some((h) => !isSolanaAddress(h.pool)) ? 'Each holding needs a Solana pool address.' : null;
  const set = (k: number, patch: Partial<Holding>) => setDraft((d) => d.map((h, i) => (i === k ? { ...h, ...patch } : h)));

  return (
    <>
    {summarized && (
      <div className="pool-studies-note" role="group" aria-label="Pool study availability">
        <p>Pool depth and exit liquidity need tick-range data that this snapshot does not include for these pools.</p>
        <button type="button" className="wb-link" aria-expanded={show} aria-controls="pool-depth manual-exit-liquidity" onClick={() => setShow((open) => !open)}>{show ? 'Hide' : 'Show'}</button>
      </div>
    )}
    <PoolDepth depth={depth} hidden={collapsed} summarized={summarized} />
    <section id="manual-exit-liquidity" className="pool-card" aria-label="Exit liquidity" hidden={collapsed}>
      <header>
        <h3>Exit liquidity</h3>
        {v && !summarized && <span className={`pill ${pill(v.tone)}`}>{v.label}</span>}
      </header>
      <p className="small muted">Whether each holding can be sold through its pool without moving the price past the limit.</p>
      <form
        className="exit-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid) {
            setApplied({ holdings: draft, limit: lim });
            setSeq((n) => n + 1);
          }
        }}
      >
        <fieldset className="engine-fields" disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
        {draft.map((h, k) => (
          <div key={k} className="exit-holding">
            <select name="holdingToken" aria-label="Token" value={h.asset} onChange={(e) => set(k, { asset: e.target.value })}>
              {tokens.length === 0 && <option value={h.asset}>{h.asset}</option>}
              {tokens.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.symbol}
                </option>
              ))}
            </select>
            <input name="holdingAmount" aria-label="Amount" className="mono" inputMode="decimal" value={Number.isFinite(h.amount) ? h.amount : ''} onChange={(e) => set(k, { amount: Number(e.target.value) })} />
            <input name="holdingPool" aria-label="Pool address" className="mono" value={h.pool} onChange={(e) => set(k, { pool: e.target.value })} spellCheck={false} />
            {draft.length > 1 && (
              <button type="button" className="btn-x" aria-label="Remove holding" onClick={() => setDraft((d) => d.filter((_, i) => i !== k))}>
                ×
              </button>
            )}
          </div>
        ))}
        <div className="exit-actions">
          {draft.length < 30 && (
            <button type="button" className="wb-link" onClick={() => setDraft((d) => [...d, { ...DEFAULT_HOLDING }])}>
              + Holding
            </button>
          )}
          <label>
            <span>Impact limit, %</span>
            <input name="limit" className="mono" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <button type="submit" className="btn-primary" disabled={!!invalid}>
            Check exits
          </button>
        </div>
        {invalid && (
          <span className="error small" role="alert">
            {invalid}
          </span>
        )}
        </fieldset>
      </form>
      {run.status === 'loading' && <State compact kind="loading" title="Quoting exits…" />}
      {run.status === 'error' && <State compact kind="error" title="The exits could not be checked" error={run.error} action={offline ? undefined : { label: 'Retry', onClick: () => setSeq((n) => n + 1) }} />}
      {result && rows.length > 0 && !summarized && (
        <>
          <div className="screen-table-wrap">
            <table className="screen-table mono" aria-label="Exit capacity by holding">
              <thead>
                <tr>
                  <th scope="col">Token</th>
                  <th scope="col" className="right">Held</th>
                  <th scope="col" className="right">Sellable within {applied.limit}%</th>
                  <th scope="col" className="right">Left unsold</th>
                  <th scope="col" className="right">Full exit, USD</th>
                  <th scope="col" className="right">Shortfall</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, k) => {
                  const s = EXIT_STATUS[r.status] ?? { label: r.status.replace(/_/g, ' '), tone: 'muted' as const };
                  return (
                    <tr key={k}>
                      <td className="sans">{r.asset}</td>
                      <td className="right">{fmtNum(r.holding)}</td>
                      <td className="right">{fmtNum(r.permitted)}</td>
                      <td className="right">{fmtNum(r.unfilled)}</td>
                      <td className="right">{r.fullUsd == null ? '—' : `$${fmtNum(r.fullUsd)}`}</td>
                      <td className="right">{r.shortfallPct == null ? '—' : `${r.shortfallPct.toFixed(2)}%`}</td>
                      <td className="sans">
                        <span className={`pill ${pill(s.tone)}`}>{s.label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ProvenanceLine provenance={result.provenance} />
        </>
      )}
    </section>
    </>
  );
}
