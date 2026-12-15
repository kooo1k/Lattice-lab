import Image from 'next/image';
import Link from 'next/link';
import { FooterDetails } from '@/components/DataAttribution';
import { Logo } from '@/components/Logo';
import { SnapshotStamp } from '@/components/SnapshotStamp';
import { landingEvidence } from '@/lib/landingEvidence';
import { formatSnapshot } from '@/lib/time';
import recordingIndex from '../../public/recorded/index.json';

export const metadata = {
  title: 'Lattice · Verify market claims',
  description: 'Lattice cleans crypto, tokenized-stock, Solana and macro data, tests each claim, and records every test.',
};
const { snapshotAt } = recordingIndex;

const dimensions = {
  'weekend-over-time': [1176, 933],
  'weekend-placebo': [436, 382],
  'weekend-break': [434, 382],
  'weekend-pass-through': [1140, 1270],
  'sources-endpoints': [1248, 280],
  'sources-cleaning': [1248, 335],
  'signal-check': [1248, 392],
  'macro-coefficients': [1248, 195],
  'macro-over-time': [1248, 660],
  'research-ledger': [1248, 631],
} as const;

type ShotName = keyof typeof dimensions;

const shots: Record<ShotName, string> = {
  'weekend-over-time': 'Weekend gap Over time panes showing NVDAx weekend moves, Monday gaps, model fit and rolling beta.',
  'weekend-placebo': 'NVDAx shuffled-timing placebo, showing the observed fit against fits with timing shuffled.',
  'weekend-break': 'NVDAx structural-break statistic with the breakpoint at 14 September.',
  'weekend-pass-through': 'NVDAx weekend moves against Monday opening gaps, with the fitted line and 95% prediction interval.',
  'sources-endpoints': 'Sources endpoint table with CoinGecko market data and tokenized-stock endpoints.',
  'sources-cleaning': 'Sources cleaning rules showing gap filling, source attribution and affected rows.',
  'signal-check': 'NVDAx Signal check equity over resampled paths, net of pool fees and price impact.',
  'macro-coefficients': 'Bitcoin Macro coefficient table for 10-year TIPS yield, bank reserves and the broad US dollar index.',
  'macro-over-time': 'Bitcoin Macro Over time panes with calm, normal and stressed volatility shading.',
  'research-ledger': 'Research Ledger table with raw p, workspace q, verdicts and pipeline stages.',
};

const features: ReadonlyArray<{ eyebrow: string; title: string; detail: string; shots: readonly ShotName[] }> = [
  { eyebrow: 'Data', title: 'Clean, aligned, traceable data', detail: 'Every source, endpoint and cleaning rule is visible, from CoinGecko, Solana and the Federal Reserve.', shots: ['sources-endpoints', 'sources-cleaning'] },
  { eyebrow: 'Statistics', title: 'The checks a quant would run', detail: 'Newey–West errors, walk-forward tests, placebo shuffles, structural breaks and influence checks on every claim.', shots: ['weekend-pass-through'] },
  { eyebrow: 'Costs', title: 'Real costs on Solana pools', detail: 'Signals are traded on real Raydium pool fees and price impact, with resampled outcome ranges.', shots: ['signal-check'] },
  { eyebrow: 'Macro', title: 'Macro drivers, by regime', detail: 'Bitcoin against rates, reserves and the dollar, across calm, normal and stressed regimes.', shots: ['macro-coefficients', 'macro-over-time'] },
  { eyebrow: 'Record', title: 'A ledger that counts every test', detail: 'Every test is recorded and corrected for how many you ran, and any result re-runs exactly.', shots: ['research-ledger'] },
];

function ProductShot({ names, caption }: {
  names: readonly ShotName[];
  caption?: string;
}) {
  return (
    <figure className="lp-shot">
      <div className="lp-shot-frame">
        {names.map((name) => (
          <Image key={name} src={`/landing/${name}.webp`} alt={shots[name]} width={dimensions[name][0]} height={dimensions[name][1]}
            unoptimized loading="lazy" />
        ))}
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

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
            <time className="lp-nav-snapshot" dateTime={snapshotAt}>{formatSnapshot(snapshotAt)}</time>
          </nav>
        </div>
      </header>

      <main>
        <section className="lp-hero" aria-labelledby="lp-title">
          <div className="lp-wrap">
            <div className="lp-pitch">
              <p className="lp-eyebrow">Beta · For crypto funds whose returns move with macro</p>
              <h1 id="lp-title">Verify market claims before you act on them.</h1>
              <p className="lp-lead">{metadata.description}</p>
              <div className="lp-actions">
                <Link prefetch={false} href="/app/weekend" className="lp-cta lp-primary">Open the workstation</Link>
                <a href="#whats-inside" className="lp-cta lp-secondary">See what&apos;s inside</a>
              </div>
            </div>
          </div>
        </section>

        <div className="lp-data">
          <p className="lp-wrap">Data from CoinGecko API · Solana · FRED · New York Fed · US Treasury</p>
        </div>

        <section className="lp-wrap lp-hook" aria-labelledby="lp-hook-title">
          <h2 id="lp-hook-title">Most claims look true on a chart.</h2>
          <div className="lp-hook-shots">
            <div className="lp-hook-side">
              <h3 className="lp-eyebrow">On a chart</h3>
              <ProductShot names={['weekend-over-time']} />
            </div>
            <div className="lp-hook-side lp-hook-evidence">
              <h3 className="lp-eyebrow">In Lattice</h3>
              <div className="lp-diagnostic-pair">
                <ProductShot names={['weekend-placebo']} caption="Timing placebo" />
                <ProductShot names={['weekend-break']} caption="Structural break" />
              </div>
              <ul className="lp-evidence-results">
                {landingEvidence().map(({ label, result }) => (
                  <li key={label}><span>{label}</span><span className="lp-result-answer" data-result={result}>· {result}</span></li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section id="whats-inside" className="lp-wrap lp-inside" aria-labelledby="lp-inside-title">
          <h2 id="lp-inside-title">What&apos;s inside</h2>
          <div className="lp-details">
            {features.map(({ eyebrow, title, detail, shots }) => (
              <article className="lp-detail" key={eyebrow}>
                <div className="lp-detail-copy">
                  <p className="lp-eyebrow">{eyebrow}</p>
                  <h3>{title}</h3>
                  <p>{detail}</p>
                </div>
                <ProductShot names={shots} />
              </article>
            ))}
          </div>
        </section>

        <section className="lp-wrap lp-proof" aria-labelledby="lp-proof-title">
          <h2 id="lp-proof-title">Verified, not generated</h2>
          <ul>
            <li>Deterministic statistics. No AI in the verdicts.</li>
            <li>Every result re-runs and compares exactly.</li>
            <li>Every number traces back to its source.</li>
          </ul>
        </section>

        <section className="lp-final" aria-labelledby="lp-final-title">
          <div className="lp-wrap lp-final-inner">
            <h2 id="lp-final-title">See it on real data.</h2>
            <Link prefetch={false} href="/app/weekend" className="lp-cta lp-primary">Open the workstation</Link>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-inner" id="lp-attribution">
          <FooterDetails><SnapshotStamp recordedAt={snapshotAt} /></FooterDetails>
        </div>
      </footer>
    </div>
  );
}
