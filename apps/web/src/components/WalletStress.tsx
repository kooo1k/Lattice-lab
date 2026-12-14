'use client';

// On-chain › Pools: the connected wallet's holdings replayed through the reference asset's worst past spells (the API's
// portfolio_stress study, which reads the wallet's public balances and sends no transaction). Numbers are the API's.
import type { Instrument } from '@contracts';
import { useWallet } from '@solana/wallet-adapter-react';
import { useMemo } from 'react';
import { fmtNum, fmtP } from '@/lib/format';
import { readWalletStress } from '@/lib/portfolioStress';
import { plainError } from '@/lib/provenance';
import { shortAddress } from '@/lib/siws';
import { formatDay } from '@/lib/time';
import { useReportProvenance } from './ProvenanceProvider';
import { useStudy } from './RiskStudies';
import { Term } from './Term';

const usd = (v: number | null) =>
  v == null ? '—' : v > 0 && v < 0.005 ? '< $0.01' : `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v: number | null) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v), 1)}%`);

export function WalletStress({ instruments }: { instruments: readonly Instrument[] }) {
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const params = useMemo(() => (wallet ? { wallet, x: 'btc' } : null), [wallet]);
  const load = useStudy('portfolio_stress', params, 365, 'onchain');
  const result = load.status === 'ok' ? load.result : null;
  const s = useMemo(() => readWalletStress(result), [result]);
  useReportProvenance('wallet-stress', useMemo(() => (result ? [{ usedBy: 'Wallet stress replay', provenance: result.provenance }] : []), [result]));
  const symbol = (id: string) => instruments.find((i) => i.id === id)?.symbol ?? id.toUpperCase();
  const ref = s ? symbol(s.reference) : 'BTC';

  return (
    <section className="pool-card ws-card" aria-label="Wallet stress replay">
      <header>
        <h3>
          <Term k="portfolioStress">Your wallet in past market stress</Term>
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
