import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChartAttribution, DataAttribution } from '@/components/DataAttribution';
import { LandingExampleCard } from '@/components/LandingExampleCard';
import { LandingReveal } from '@/components/LandingReveal';
import { CostBar, EquityFan, LabGlyph, LedgerGlyph, MacroNodes, PoolGlyph, RegimeStrip, WeekendLines, WeekendScatter } from '@/components/LandingVisuals';
import { Logo } from '@/components/Logo';
import { SnapshotStamp } from '@/components/SnapshotStamp';
import { landingExample, landingSnapshotAt } from '@/lib/landingExample';

export const metadata = {
  title: 'Lattice · Verify market claims',
  description: 'Lattice cleans crypto, tokenized-stock, Solana and macro data, tests each claim, and records every test.',
};

export default async function Landing() {
  const data = await landingExample();
  const scatter = <WeekendScatter points={data.points} />;
  const pairedLines = <WeekendLines points={data.points} />;
  const claims = [
    { title: `Weekend gap · ${data.symbol}`, rows: data.weekendRows, visual: scatter },
    { title: 'Bitcoin · rates, reserves, dollar', rows: data.macroRows, visual: <MacroNodes /> },
    { title: `Signal check · ${data.symbol} after costs`, rows: data.signalRows, visual: <EquityFan fan={data.fan} /> },
  ];
  const tiles = [
    { title: 'Weekend gap', href: '/app/weekend', visual: scatter, detail: "Does weekend trading predict Monday's open?" },
    { title: 'Macro and regimes', href: '/app/macro', visual: <RegimeStrip regimes={data.regimes} />, detail: 'Bitcoin against rates, reserves and the dollar, by regime.' },
    { title: 'Signal check', href: '/backtest', visual: <CostBar costs={data.costs} />, detail: 'Would it make money after real Solana pool costs?' },
    { title: 'Research ledger', href: '/ledger', visual: <LedgerGlyph />, detail: 'Every test recorded and corrected for how many you ran.' },
    { title: 'Hypothesis lab', href: '/lab', visual: <LabGlyph />, detail: 'Build a test: cause, effect, sample, six checks.' },
    { title: 'On-chain Solana', href: '/app/onchain', visual: <PoolGlyph />, detail: 'Solana pools, honeypot filter, wallet sign-in and Blinks.' },
  ];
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
              <p className="lp-eyebrow">For crypto funds whose returns move with macro</p>
              <h1 id="lp-title">Verify market claims before you act on them.</h1>
              <p className="lp-lead">{metadata.description}</p>
              <div className="lp-actions">
                <Link prefetch={false} href="/app/weekend" className="wb-run lp-cta">Open the workstation</Link>
                <a href="#how-it-works" className="wb-ctl lp-cta">How it works</a>
              </div>
            </div>
            <LandingExampleCard claims={claims} />
          </div>
        </section>

        <section id="how-it-works" className="lp-hook lp-section lp-wrap" aria-labelledby="lp-how-title">
          <h2 id="lp-how-title">Most claims look true on a chart.</h2>
          <div className="lp-hook-compare">
            <div className="lp-hook-panel">
              <h3>On a chart</h3>
              <LandingReveal>{pairedLines}</LandingReveal>
            </div>
            <div className="lp-hook-panel">
              <h3>In Lattice</h3>
              <LandingReveal className="lp-hook-checked">
                {pairedLines}
                <ul className="lp-checks">
                  {data.hookRows.map(({ label, value, tone }) => (
                    <li className="lp-chip" data-tone={tone} key={label}>{label} · {value}</li>
                  ))}
                </ul>
              </LandingReveal>
            </div>
          </div>
        </section>

        <section className="lp-section lp-wrap" aria-labelledby="lp-inside-title">
          <h2 id="lp-inside-title">What&apos;s inside</h2>
          <div className="lp-features">
            {tiles.map(({ title, href, visual, detail }) => (
              <Link className="lp-feature" key={href} prefetch={false} href={href}>
                <LandingReveal>{visual}</LandingReveal>
                <h3>{title}</h3>
                <p>{detail}</p>
              </Link>
            ))}
          </div>
        </section>

        <section className="lp-section lp-wrap lp-proof" aria-labelledby="lp-proof-title">
          <h2 id="lp-proof-title">Verified, not generated</h2>
          <ul>
            <Proof icon={<path d="M4 5h16v14H4Zm4 8 3 3 5-7" />}>Deterministic statistics. No AI in the verdicts.</Proof>
            <Proof icon={<path d="M20 8a8 8 0 1 0 0 8m0-12v4h-4" />}>Every result re-runs and compares exactly.</Proof>
            <Proof icon={<path d="M10 7H7a4 4 0 0 0 0 8h3m4-8h3a4 4 0 0 1 0 8h-3m-6-4h8" />}>Every number traces back to its source.</Proof>
          </ul>
        </section>

        <section className="lp-sources lp-wrap" aria-labelledby="lp-source-title">
          <h2 id="lp-source-title">Data from</h2>
          <p>CoinGecko API · Solana · FRED · New York Fed · US Treasury</p>
        </section>

        <section className="lp-final" aria-labelledby="lp-final-title">
          <div className="lp-wrap lp-final-inner">
            <h2 id="lp-final-title">See it on real data.</h2>
            <Link prefetch={false} href="/app/weekend" className="wb-run lp-cta">Open the workstation</Link>
          </div>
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

function Proof({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {icon}
      </svg>
      <span>{children}</span>
    </li>
  );
}
