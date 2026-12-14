'use client';

import { useWallet } from '@solana/wallet-adapter-react';
import type { Portfolio } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtP } from '@/lib/format';
import { formatDay } from '@/lib/time';
import { verdictPill } from './ModelPage';
import { useReportProvenance } from './ProvenanceProvider';
import { useStudy } from './RiskStudies';
import { State } from './State';
import { Term } from './Term';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const percent = (n: number) => `${n.toFixed(2)}%`;

export function PortfolioPage() {
  const { publicKey } = useWallet();
  const [address, setAddress] = useState('');
  const [requested, setRequested] = useState('');
  const wallet = publicKey?.toBase58() || requested;
  return (
    <div className="page portfolio-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Portfolio</h1>
          <p className="page-sub">See how today’s Solana holdings would have behaved during past Bitcoin drawdowns.</p>
        </div>
        {!publicKey && <form className="portfolio-address" onSubmit={(event) => { event.preventDefault(); setRequested(address.trim()); }}>
          <label>Public Solana address <input name="walletAddress" value={address} required
            pattern="[1-9A-HJ-NP-Za-km-z]{32,44}" onChange={(event) => setAddress(event.target.value)}
            autoComplete="off" spellCheck={false} /></label>
          <button type="submit" className="quiet-button">View holdings</button>
        </form>}
      </header>
      {wallet ? <WalletHoldings key={wallet} wallet={wallet} /> :
        <State kind="empty" title="Choose a wallet">Connect your wallet above or enter a public address to view its holdings.</State>}
    </div>
  );
}

function WalletHoldings({ wallet }: { wallet: string }) {
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.portfolio(wallet).then((value) => { if (active) setPortfolio(value); })
      .catch((err) => { if (active) setError(describeError(err)); });
    return () => { active = false; };
  }, [wallet]);
  useReportProvenance('wallet-holdings', useMemo(() => portfolio ?
    [{ usedBy: 'Wallet holdings', provenance: portfolio.provenance }] : [], [portfolio]));
  if (error) return <State kind="error" title="This wallet’s holdings are unavailable" error={error} />;
  if (!portfolio) return <State kind="loading" title="Reading holdings…" />;
  return (
    <div className="portfolio-grid">
      <section className="card" aria-label="Wallet holdings">
        <div className="mw-card-head"><h2>Holdings</h2><strong>{usd.format(portfolio.totalUsd)}</strong><span className="dim">priced value</span></div>
        <table className="mw-kv portfolio-table">
          <thead><tr><th>Asset</th><th>Amount</th><th>Value</th></tr></thead>
          <tbody>{portfolio.holdings.map((item) => <tr key={item.instrumentId}>
            <th>{item.symbol || item.instrumentId}</th><td>{quantity.format(item.amount)}</td>
            <td>{item.valueUsd == null ? 'Unpriced' : usd.format(item.valueUsd)}</td>
          </tr>)}</tbody>
        </table>
        <p className="dim small portfolio-note">Data by CoinGecko API</p>
      </section>
      <PortfolioStress portfolio={portfolio} />
    </div>
  );
}

type Loss = { n: number; p50: number; p95: number; max: number };
type Contributor = { instrumentId: string; lossContribution: number; lossContributionUsd: number };
type Replay = {
  pricedCoverage: number; finding: string; lossDistribution: { stress: Loss; other: Loss };
  topContributors: Contributor[]; windows: { from: string; to: string; total: number; topContributors: Contributor[] }[];
  excludedHoldings: { instrumentId: string; symbol: string; reason: string }[];
};

function PortfolioStress({ portfolio }: { portfolio: Portfolio }) {
  const load = useStudy('portfolio_stress', { wallet: portfolio.wallet }, 365, 'portfolio');
  const result = load.status === 'ok' ? load.result : null;
  const data = result?.payload.kind === 'lens' && result.payload.data.lossDistribution
    ? result.payload.data as unknown as Replay : null;
  useReportProvenance('wallet-stress', useMemo(() => result ?
    [{ usedBy: 'Portfolio stress replay', provenance: result.provenance }] : [], [result]));
  const symbol = (id: string) => portfolio.holdings.find((item) => item.instrumentId === id)?.symbol || id;
  return (
    <section className="card" aria-label="Portfolio stress replay">
      <div className="mw-card-head"><h2><Term k="portfolioStress">Portfolio stress replay</Term></h2>{result && verdictPill(result.verdict)}</div>
      {load.status === 'loading' && <State kind="loading" title="Replaying past drawdowns…" compact />}
      {load.status === 'error' && <State kind="error" title="The stress replay is unavailable" error={load.error} compact />}
      {result?.refusal && <State kind="empty" title="Too little history for a portfolio replay" compact>{result.refusal.reason}</State>}
      {data && <>
        <p className="portfolio-note">{data.finding} <strong>{percent(100 * data.pricedCoverage)} of priced value covered.</strong></p>
        <table className="mw-kv small portfolio-table">
          <thead><tr><th>Daily loss</th><th>Days</th><th>Median</th><th><Term k="lossPercentile">95th percentile</Term></th><th>Worst</th></tr></thead>
          <tbody>{([['Stress days', data.lossDistribution.stress], ['Other days', data.lossDistribution.other]] as const).map(([label, row]) =>
            <tr key={label}><th>{label}</th><td>{row.n}</td><td>{percent(row.p50)}</td><td>{percent(row.p95)}</td><td>{percent(row.max)}</td></tr>)}</tbody>
        </table>
        <h3 className="portfolio-note"><Term k="lossContribution">Top loss contributors</Term></h3>
        <table className="mw-kv small portfolio-table">
          <thead><tr><th>Asset</th><th>Average stress-day loss contribution</th></tr></thead>
          <tbody>{data.topContributors.map((row) => <tr key={row.instrumentId}><th>{symbol(row.instrumentId)}</th>
            <td>{usd.format(row.lossContributionUsd)} · {row.lossContribution.toFixed(2)} percentage points</td></tr>)}</tbody>
        </table>
        <details className="portfolio-note"><summary>Replay windows</summary>
          <ul>{data.windows.map((row) => <li key={row.from}>{formatDay(row.from)} to {formatDay(row.to)} · {percent(row.total)} return
            {row.topContributors[0] && <> · largest loss contribution: {symbol(row.topContributors[0].instrumentId)} {usd.format(row.topContributors[0].lossContributionUsd)}</>}
          </li>)}</ul>
        </details>
        {!!data.excludedHoldings.length && <details className="portfolio-note">
          <summary>{data.excludedHoldings.length} holdings without a replay</summary>
          <ul>{data.excludedHoldings.map((item) => <li key={item.instrumentId}>{item.symbol || item.instrumentId} · {item.reason}</li>)}</ul>
        </details>}
        <p className="dim small portfolio-note">A negative loss is a gain. {result?.stats[0]?.p != null && <>Stress versus other days · p {fmtP(result.stats[0].p)}.</>}</p>
      </>}
    </section>
  );
}
