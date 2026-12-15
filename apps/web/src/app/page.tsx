import Link from 'next/link';
import { Logo } from '@/components/Logo';
import { LandingExampleCard } from '@/components/LandingExampleCard';
import type { ReactNode } from 'react';
import { LandingDataUsed } from '@/components/LandingDataUsed';
import { ChartAttribution, DataAttribution } from '@/components/DataAttribution';
import { SnapshotStamp } from '@/components/SnapshotStamp';


export const metadata = {
  title: 'Lattice · research workstation for crypto, tokenized stocks and Solana pools',
  description:
    'A research workstation for Bitcoin, tokenized stocks and Solana pools: CoinGecko and FRED data, cleaned and aligned, tested with stated intervals and checks.',
};

export default function Landing() {
  return (
    <div className="lp">
      <header className="lp-nav">
        <Logo />
        <nav aria-label="Product">
          <Link href="/app">Workstation</Link>
          <Link href="/app/regime-map">Regime map</Link>
          <Link href="/lab">Hypothesis lab</Link>
        </nav>
        <Link href="/app" className="wb-run lp-cta-sm">
          Open the workstation
        </Link>
      </header>

      <main>
        <section className="lp-hero">
          <div className="lp-pitch">
            <p className="lp-kicker">Research workstation for crypto, tokenized stocks and Solana</p>
            <h1>Test claims about crypto, tokenized stocks and Solana pools on cleaned data.</h1>
            <p className="lp-lead">
              Prices, yields and on-chain pool data, aligned across trading calendars. Every estimate comes with its interval, the checks it passed
              or failed, and the source of each number.
            </p>
            <div className="lp-actions">
              <Link href="/app" className="wb-run lp-cta">
                Open the workstation
              </Link>
              <Link href="/lab" className="wb-ctl lp-cta-2">
                  Build a test in the Lab
              </Link>
            </div>
            <p className="lp-credit">Data by CoinGecko API</p>
          </div>

          <LandingExampleCard />
        </section>

        <section className="lp-features" aria-label="What Lattice does">
          <Feature
            title="Cleaning, listed"
            icon={
              <path d="M4 6h16M7 12h10M10 18h4" />
            }
          >
            Weekend and holiday sessions aligned across 24/7 crypto and market-hours stocks, stale quotes filled, extreme prints capped, rates
            differenced. Every step is counted and listed in a cleaning log next to the number it changed.
          </Feature>
          <Feature
            title="Estimates with their uncertainty"
            icon={
              <>
                <path d="M4 18c3-8 5-12 8-12s5 4 8 12" />
                <path d="M12 6v12" />
              </>
            }
          >
            Intervals on every estimate, errors robust to autocorrelation, corrections for running many tests, placebo and walk-forward checks.
            A result that does not hold up says so, and the method, assumptions and Python behind it are one click away.
          </Feature>
        </section>

        <LandingDataUsed />

        <section className="lp-sec" aria-labelledby="lp-sol">
          <div className="lp-sec-head">
            <h2 id="lp-sol">On Solana</h2>
          </div>
          <div className="lp-sol">
            <article>
              <h3>Wallet sign-in</h3>
              <p>
                Connect a Solana wallet from the header, then sign in by signing a message with a one-time nonce that the API checks. Nothing is
                sent on chain and nothing is paid; the wallet address is the identity.
              </p>
            </article>
            <article>
              <h3>Blinks for a tested result</h3>
              <p>
                Run a test in the Lab to share its result as a Blink. Blink clients show the verdict and an Open in Lattice button.
              </p>
            </article>
            <article>
              <h3>On-chain pool costs</h3>
              <p>
                Trade cost comes from a Solana pool&rsquo;s recorded trades: the pool fee plus price impact at the trade size. The{' '}
                <Link href="/backtest">backtest</Link> charges it on every trade; pool depth and exit liquidity are measured on the{' '}
                <Link href="/app/onchain">On-chain</Link> workspace.
              </p>
            </article>
          </div>
          <div className="lp-links">
            <Link href="/app" className="wb-run lp-cta">
              Open the workstation
            </Link>
            <Link href="/ledger" className="wb-ctl lp-cta-2">
              Research ledger
            </Link>
            <Link href="/sources" className="wb-ctl lp-cta-2">
              Sources
            </Link>
          </div>
        </section>

        <section className="lp-strip" aria-label="Where to start">
          <Link href="/app/weekend">
            <b>Weekend gap</b>
            <span>A tokenized stock&rsquo;s Monday gap on its weekend move</span>
          </Link>
          <Link href="/app">
            <b>Macro liquidity</b>
            <span>A crypto outcome on real yields, bank reserves and the dollar</span>
          </Link>
          <Link href="/app/regime-map">
            <b>Regime map</b>
            <span>Every asset by its link to BTC and to real yields</span>
          </Link>
          <Link href="/app/onchain">
            <b>On-chain Solana</b>
            <span>New pools, depth and exit liquidity</span>
          </Link>
        </section>
      </main>

      <footer className="lp-foot">
        <DataAttribution />
        <ChartAttribution />
        <SnapshotStamp />
        <span>Wallet sign-in on Solana</span>
        <Link href="/app">Open the workstation →</Link>
      </footer>
    </div>
  );
}

function Feature({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <article className="lp-feature">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        {icon}
      </svg>
      <h3>{title}</h3>
      <p>{children}</p>
    </article>
  );
}

/** Actual Monday gaps against the model's fit and its 95% prediction interval, as returned. */
