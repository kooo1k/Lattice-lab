'use client';

// On-chain › Pools: the connected wallet's cards. Holdings (GET /portfolio), its factor exposure (exposure_xray on the
// value weights the replay used) and its replay through the reference asset's worst past spells (portfolio_stress).
// The API reads the wallet's public balances live, even while it replays a recorded snapshot, and sends no transaction.
// Numbers are the API's.
import type { Instrument, Portfolio } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtNum, fmtP } from '@/lib/format';
import { readExposure, readWalletStress, type WalletStress as Stress } from '@/lib/portfolioStress';
import { plainError } from '@/lib/provenance';
import { shortAddress } from '@/lib/siws';
import { formatDay } from '@/lib/time';
import { useReportProvenance } from './ProvenanceProvider';
import { useStudy, type Load } from './RiskStudies';
import { Term } from './Term';

const usd = (v: number | null) =>
  v == null ? '—' : v > 0 && v < 0.005 ? '< $0.01' : `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v: number | null) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v), 1)}%`);

/** "live" beside a card's title when the API read the wallet now rather than from the recorded snapshot. */
function LiveTag({ live }: { live: boolean }) {
  return live ? (
    <span className="tag-live" title="The API read this wallet's balances live; the market history comes from the data snapshot">
      live
    </span>
  ) : null;
}

/** Factors the wallet's exposure is measured against: the market, real rates and the dollar. */
const EXPOSURE_FACTORS = ['btc', 'us10y_real', 'usd_broad'] as const;

export function WalletCards({ instruments, wallet, holdings }: { instruments: readonly Instrument[]; wallet: string | null; holdings: HoldingsLoad }) {
  const params = useMemo(() => (wallet ? { wallet, x: 'btc' } : null), [wallet]);
  const stress = useStudy('portfolio_stress', params, 365, 'onchain');
  const s = useMemo(() => readWalletStress(stress.status === 'ok' ? stress.result : null), [stress]);
  const symbol = (id: string) => instruments.find((i) => i.id === id)?.symbol ?? id.toUpperCase();
  return (
    <>
      <WalletHoldings wallet={wallet} load={holdings} />
      <WalletExposure wallet={wallet} stress={stress} s={s} symbol={symbol} instruments={instruments} />
      <WalletStress wallet={wallet} load={stress} s={s} symbol={symbol} />
    </>
  );
}

type HoldingsLoad = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; portfolio: Portfolio; live: boolean };

export function useWalletHoldings(wallet: string | null): HoldingsLoad {
  const [loaded, setLoaded] = useState<{ wallet: string; load: HoldingsLoad } | null>(null);
  useEffect(() => {
    if (!wallet) {
      setLoaded(null);
      return;
    }
    let alive = true;
    api
      .portfolio(wallet)
      .then(({ portfolio, live }) => alive && setLoaded({ wallet, load: { status: 'ok', portfolio, live } }))
      .catch((e: unknown) => alive && setLoaded({ wallet, load: { status: 'error', error: describeError(e) } }));
    return () => {
      alive = false;
    };
  }, [wallet]);
  return loaded && loaded.wallet === wallet ? loaded.load : { status: 'loading' };
}

function WalletHoldings({ wallet, load }: { wallet: string | null; load: HoldingsLoad }) {
  const ok = load.status === 'ok' ? load : null;
  useReportProvenance(
    'wallet-holdings',
    useMemo(() => (ok ? [{ usedBy: 'Wallet holdings', provenance: ok.portfolio.provenance, live: ok.live }] : []), [ok]),
  );
  return (
    <section className="pool-card" aria-label="Wallet holdings">
      <header>
        <h3>
          Wallet holdings <LiveTag live={!!ok?.live} />
        </h3>
        {wallet && <span className="dim small mono">{shortAddress(wallet)}</span>}
      </header>
      <p className="small muted">The tokens the connected wallet holds now, valued at current prices. Read-only.</p>
      {!wallet && <p className="small dim">Connect a Solana wallet from the header to see its holdings.</p>}
      {wallet && load.status === 'loading' && (
        <div className="ph-lines" role="status">
          <span className="sr-only">Reading the wallet</span>
          <span className="ph" />
          <span className="ph" />
        </div>
      )}
      {wallet && load.status === 'error' && (
        <p className="small dim">
          Not read: <span title={load.error}>{plainError(load.error)}</span>
        </p>
      )}
      {ok && (
        <>
          <p className="small">
            Priced value <b>{usd(ok.portfolio.totalUsd)}</b> · {ok.portfolio.holdings.length} {ok.portfolio.holdings.length === 1 ? 'token' : 'tokens'}
          </p>
          <table className="screen-table ws-table">
            <thead>
              <tr>
                <th>Token</th>
                <th className="n">Amount</th>
                <th className="n">Value</th>
              </tr>
            </thead>
            <tbody>
              {ok.portfolio.holdings.map((h) => (
                <tr key={h.instrumentId}>
                  <td>{h.symbol || h.instrumentId}</td>
                  <td className="n">{h.amount.toLocaleString('en-US', { maximumFractionDigits: 6 })}</td>
                  <td className="n">{h.valueUsd == null ? <span className="dim">not priced</span> : usd(h.valueUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function WalletExposure({
  wallet,
  stress,
  s,
  symbol,
  instruments,
}: {
  wallet: string | null;
  stress: Load;
  s: Stress | null;
  symbol: (id: string) => string;
  instruments: readonly Instrument[];
}) {
  // The value weights the replay used (covered holdings only), as the API returned them.
  const params = useMemo(
    () => (s && s.weights.length ? { weights: JSON.stringify(Object.fromEntries(s.weights.map((w) => [w.instrumentId, w.weight]))), factors: EXPOSURE_FACTORS.join(',') } : null),
    [s],
  );
  const load = useStudy('exposure_xray', params, 365, 'onchain');
  const result = params && load.status === 'ok' ? load.result : null;
  const e = useMemo(() => readExposure(result, EXPOSURE_FACTORS), [result]);
  useReportProvenance('wallet-exposure', useMemo(() => (result ? [{ usedBy: 'Wallet exposure', provenance: result.provenance }] : []), [result]));
  const name = (id: string) => instruments.find((i) => i.id === id)?.name ?? id;
  const busy = !!wallet && (stress.status === 'loading' || (params != null && load.status === 'loading'));
  return (
    <section className="pool-card" aria-label="Wallet exposure">
      <header>
        <h3>
          Wallet exposure <LiveTag live={!!s?.live} />
        </h3>
      </header>
      <p className="small muted">
        How the covered holdings, at their weights in the wallet, have moved with Bitcoin, the 10-year real yield and the dollar over the last year.
      </p>
      {!wallet && <p className="small dim">Connect a Solana wallet from the header to measure its exposure.</p>}
      {busy && (
        <div className="ph-lines" role="status">
          <span className="sr-only">Measuring the exposure</span>
          <span className="ph" />
          <span className="ph" />
        </div>
      )}
      {wallet && stress.status === 'error' && <p className="small dim">Not run: the wallet&rsquo;s weights did not load.</p>}
      {wallet && s && !s.weights.length && <p className="small dim">No holding has a price history, so there is no exposure to measure.</p>}
      {params && load.status === 'error' && (
        <p className="small dim">
          Not run: <span title={load.error}>{plainError(load.error)}</span>
        </p>
      )}
      {e && s && (
        <>
          <p className="small">Weights: {s.weights.map((w) => `${symbol(w.instrumentId)} ${fmtNum(w.weight * 100, 0)}%`).join(', ')}.</p>
          <table className="screen-table ws-table">
            <thead>
              <tr>
                <th>Factor</th>
                <th className="n">Loading</th>
                <th className="n">95% interval</th>
                <th className="n">q</th>
              </tr>
            </thead>
            <tbody>
              {e.loadings.map((l) => (
                <tr key={l.factor}>
                  <td>{name(l.factor)}</td>
                  <td className="n">{fmtNum(l.loading, 2)}</td>
                  <td className="n dim">{l.ci ? `[${fmtNum(l.ci[0], 2)}, ${fmtNum(l.ci[1], 2)}]` : '—'}</td>
                  <td className="n">{l.q != null ? fmtP(l.q) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {e.rSquared != null && <p className="small dim">The factors explain {fmtNum(e.rSquared * 100, 0)}% of the covered holdings&rsquo; daily moves.</p>}
        </>
      )}
    </section>
  );
}

function WalletStress({ wallet, load, s, symbol }: { wallet: string | null; load: Load; s: Stress | null; symbol: (id: string) => string }) {
  const result = load.status === 'ok' ? load.result : null;
  useReportProvenance(
    'wallet-stress',
    useMemo(() => (result ? [{ usedBy: 'Wallet stress replay', provenance: result.provenance, live: result.params.dataMode === 'live' }] : []), [result]),
  );
  const ref = s ? symbol(s.reference) : 'BTC';

  return (
    <section className="pool-card ws-card" aria-label="Wallet stress replay">
      <header>
        <h3>
          <Term k="portfolioStress">Your wallet in past market stress</Term> <LiveTag live={!!s?.live} />
        </h3>
        {wallet && <span className="dim small mono">{shortAddress(wallet)}</span>}
      </header>
      <p className="small muted">
        Current holdings at today&rsquo;s prices, replayed through {ref}&rsquo;s largest falls in the last year. Reads the wallet&rsquo;s public balances; sends no
        transaction.
      </p>
      {!wallet && <p className="small dim">Connect a Solana wallet from the header to replay its holdings.</p>}
      {wallet && load.status === 'loading' && (
        <div className="ph-lines" role="status">
          <span className="sr-only">Replaying the wallet</span>
          <span className="ph" />
          <span className="ph" />
          <span className="ph" />
        </div>
      )}
      {wallet && load.status === 'error' && (
        <p className="small dim">
          Not run: <span title={load.error}>{plainError(load.error)}</span>
        </p>
      )}
      {wallet && load.status === 'ok' && !s && <p className="small dim">The API returned no replay for this wallet.</p>}
      {s && (
        <>
          <p className="small">
            Replays {usd(s.coveredUsd)} of {usd(s.portfolioUsd)} (<Term k="pricedCoverage">priced coverage</Term> {s.coverage != null ? `${fmtNum(s.coverage * 100, 0)}%` : '—'}).
            {s.stressMean != null && s.otherMean != null && (
              <>
                {' '}
                Average day: {pct(s.stressMean)} on stress days, {pct(s.otherMean)} on other days
                {s.test?.p != null ? ` (p ${fmtP(s.test.p)})` : ''}.
              </>
            )}
          </p>
          {s.windows.length > 0 && (
            <div className="ws-table-wrap">
              <table className="screen-table ws-table">
                <thead>
                  <tr>
                    <th>Stress window</th>
                    <th className="n">Days</th>
                    <th className="n">{ref} fall</th>
                    <th className="n">Holdings</th>
                    <th className="n">Worst day</th>
                    <th className="n">Max drawdown</th>
                    <th>Largest loss from</th>
                  </tr>
                </thead>
                <tbody>
                  {s.windows.map((w) => (
                    <tr key={w.from}>
                      <td className="nowrap">
                        {formatDay(w.from, false)} – {formatDay(w.to, false)}
                      </td>
                      <td className="n">{w.days}</td>
                      <td className="n">{pct(w.referenceFall)}</td>
                      <td className={`n ${w.total < 0 ? 'down' : 'up'}`}>{pct(w.total)}</td>
                      <td className="n">{pct(w.worstDay)}</td>
                      <td className="n">{pct(w.maxDrawdown)}</td>
                      <td>{w.top ? `${symbol(w.top.instrumentId)}${w.top.lossUsd != null ? ` · ${usd(w.top.lossUsd)}` : ''}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {s.excluded.length > 0 && (
            <p className="small dim">
              Left out: {s.excluded.map((e) => `${e.symbol} ${usd(e.valueUsd)}`).join(', ')}
              {/* One reason for all of them reads once; different reasons stay in each holding's hover. */}
              {s.excluded.every((e) => e.reason === s.excluded[0].reason) && s.excluded[0].reason ? ` (${s.excluded[0].reason.replace(/\.$/, '').toLowerCase()})` : ''}.
            </p>
          )}
          {s.finding && <p className="small dim">{s.finding}</p>}
        </>
      )}
    </section>
  );
}
