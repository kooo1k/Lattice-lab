import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChartAttribution, DataAttribution } from '@/components/DataAttribution';
import { LandingExampleCard } from '@/components/LandingExampleCard';
import { Logo } from '@/components/Logo';
import { SnapshotStamp } from '@/components/SnapshotStamp';
import { landingSnapshotAt } from '@/lib/landingExample';

export const metadata = {
  title: 'Lattice · Verify market claims',
  description: 'Lattice cleans crypto, tokenized-stock, Solana and macro data, tests each claim, and records every test.',
};

export default function Landing() {
  return (
    <div className="lp">
      <header className="lp-nav">
        <div className="lp-wrap lp-nav-inner">
          <Logo />
          <nav aria-label="Product">
            <Link prefetch={false} href="/app">Workstation</Link>
            <Link prefetch={false} href="/app/regime-map">Regime map</Link>
            <Link prefetch={false} href="/lab">Hypothesis lab</Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="lp-hero" aria-labelledby="lp-title">
          <svg className="lp-lattice" aria-hidden="true">
            <defs>
              <pattern id="lp-lattice-cell" width="96" height="96" patternUnits="userSpaceOnUse">
                <path d="M0 0H96M0 48H96M0 96H96M0 0V96M48 0V96M96 0V96M0 48 48 0M48 96 96 48" />
                <circle cx="48" cy="48" r="2.5" />
                <circle cx="0" cy="48" r="2.5" />
                <circle cx="48" cy="0" r="2.5" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#lp-lattice-cell)" />
          </svg>
          <div className="lp-wrap lp-hero-inner">
            <div className="lp-pitch">
              <h1 id="lp-title">Verify market claims before you act on them.</h1>
              <p className="lp-lead">{metadata.description}</p>
              <div className="lp-actions">
                <Link prefetch={false} href="/app/weekend" className="wb-run lp-cta">Open the workstation</Link>
                <a href="#how-it-works" className="wb-ctl lp-cta">How it works</a>
              </div>
            </div>
            <LandingExampleCard />
          </div>
        </section>

        <section id="how-it-works" className="lp-section lp-wrap" aria-labelledby="lp-how-title">
          <h2 id="lp-how-title">How it works</h2>
          <div className="lp-features">
            <Feature title="Clean" icon={<path d="M4 5h16M7 10h10m-8 5h6m-3 0v4" />}>
              Aligns 24/7 crypto with market sessions and macro releases.
            </Feature>
            <Feature title="Test" icon={<><path d="M4 12h4l3-6 3 12 3-6h3" /><circle cx="4" cy="12" r="1.5" /><circle cx="20" cy="12" r="1.5" /></>}>
              Out-of-sample, placebo, break and influence checks on every claim.
            </Feature>
            <Feature title="Record" icon={<><rect x="5" y="4" width="14" height="16" rx="2" /><path d="M9 9h6m-6 4h6m-6 3h3" /></>}>
              Every test is logged and corrected for how many you ran.
            </Feature>
          </div>
        </section>

        <section className="lp-sources lp-wrap" aria-labelledby="lp-source-title">
          <h2 id="lp-source-title">Data from</h2>
          <p>CoinGecko API · Solana · FRED · New York Fed · US Treasury</p>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-inner" id="lp-attribution">
          <DataAttribution />
          <span aria-hidden="true">·</span>
          <ChartAttribution />
          <span aria-hidden="true">·</span>
          <SnapshotStamp recordedAt={landingSnapshotAt} />
        </div>
      </footer>
    </div>
  );
}

function Feature({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <article className="lp-feature">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {icon}
      </svg>
      <h3>{title}</h3>
      <p>{children}</p>
    </article>
  );
}
