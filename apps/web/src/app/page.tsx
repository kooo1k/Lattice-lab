import Link from 'next/link';
import { FooterDetails } from '@/components/DataAttribution';
import { Logo } from '@/components/Logo';
import { SnapshotStamp } from '@/components/SnapshotStamp';
import { fmtNum, fmtP } from '@/lib/format';
import { landingEvidence } from '@/lib/landingEvidence';
import { formatDay } from '@/lib/time';
import recordingIndex from '../../public/recorded/index.json';

export const metadata = {
  title: 'Lattice · Test market claims',
  description: 'Explore how Bitcoin moves with rates, reserves and the dollar. Inspect the evidence, then take the same research inputs into your AI workspace with MCP.',
};

const { snapshotAt } = recordingIndex;
const example = landingEvidence();

const steps = [
  {
    title: 'Choose your inputs',
    text: 'Start with Bitcoin returns. Pick a sample and the macro variables you want to study.',
    icon: <path d="M5 19h4L20 8l-4-4L5 15v4Zm9-13 4 4M4 5h5M4 9h2" />,
  },
  {
    title: 'Inspect the estimates',
    text: 'Compare rolling sensitivity with the full sample. Check the confidence intervals, assumptions and source records.',
    icon: <path d="m3 7 2 2 4-5M12 7h9M3 16l2 2 4-5M12 16h9" />,
  },
  {
    title: 'Continue your research',
    text: 'Export the study or copy the regression inputs into your MCP client. Lattice records each new fit in the research ledger.',
    icon: <path d="M6 3h12a2 2 0 0 1 2 2v16H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm-2 16a2 2 0 0 1 2-2h14M9 10l2 2 5-5" />,
  },
];

const capabilities = [
  ['Clean data', 'Align crypto prices with market hours.'],
  ['Statistical checks', 'Test patterns on fresh data.'],
  ['Solana costs', 'Include pool fees and price impact.'],
  ['Macro drivers', 'Compare Bitcoin and rates across calm and stressed markets.'],
  ['Research ledger', 'Re-run tests exactly. Compare outputs.'],
  ['Share results', 'Send a verdict as a Solana Blink.'],
];

function OpenWorkstation() {
  return (
    <Link prefetch={false} href="/app/weekend" className="lp-cta lp-primary">
      Open the workstation
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M3 10h14m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Link>
  );
}

function WeekendPlot() {
  const { points } = example;
  const sorted = [...points].sort((a, b) => a.x.weekend - b.x.weekend);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const lowest = Math.min(...points.map(point => point.y));
  const highest = points.reduce((a, b) => a.y > b.y ? a : b);
  const x = (value: number) => 54 + (value - first.x.weekend) / (last.x.weekend - first.x.weekend) * 440;
  const y = (value: number) => 300 - (value - lowest) / (highest.y - lowest) * 258;

  return (
    <figure className="lp-plot">
      <svg viewBox="-24 -12 574 380" role="img" aria-labelledby="plot-title plot-desc">
        <title id="plot-title">NVDAx weekend move versus the estimated Monday opening gap</title>
        <desc id="plot-desc">Each dot is a weekend. The fitted line slopes upward. The largest gap occurred on {formatDay(highest.date)}.</desc>
        <text x="54" y="20">Monday gap</text>
        <path d={`M54 ${y(0)}H494 M${x(0)} 42V300`} stroke="var(--border-strong)" />
        <path d={`M${x(first.x.weekend)} ${y(first.fitted)} L${x(last.x.weekend)} ${y(last.fitted)}`}
          stroke="var(--accent)" strokeWidth="2.5" />
        {points.map(point => (
          <circle key={point.date} cx={x(point.x.weekend)} cy={y(point.y)} r="4.5" />
        ))}
        <text x={x(highest.x.weekend) - 14} y={y(highest.y) + 5} textAnchor="end">{formatDay(highest.date, false)}</text>
        <g className="lp-axis">
          <text x="44" y="48" textAnchor="end">{percent(highest.y)}</text>
          <text x="44" y="305" textAnchor="end">{percent(lowest)}</text>
          <text x="54" y="330" textAnchor="middle">{percent(first.x.weekend)}</text>
          <text x="494" y="330" textAnchor="middle">{percent(last.x.weekend)}</text>
        </g>
        <text x="274" y="350" textAnchor="middle">NVDAx weekend move</text>
      </svg>
      <figcaption>Each dot is a weekend. NVDAx prices approximate NVIDIA’s Monday open.</figcaption>
    </figure>
  );
}

function percent(value: number) {
  return `${fmtNum(value, 1)}%`;
}

function WeekendExample() {
  const { coefficient, weekends, tracks, beatsPreOpen, heldOut, forecastP, survivesCosts, netReturn, netInterval } = example;
  return (
    <section className="lp-example" id="weekend-example" aria-labelledby="lp-example-title">
      <div className="lp-wrap">
        <p className="lp-eyebrow">NVDAx</p>
        <h2 id="lp-example-title">Can you trade this pattern?</h2>
        <div className="lp-comparison">
          <WeekendPlot />
          <ol className="lp-checks">
            <li>
              <h3>Tracks the Monday gap? <strong>{tracks ? 'Yes.' : 'No.'}</strong></h3>
              <p>β {fmtNum(coefficient.estimate, 2)} [{fmtNum(coefficient.ciLow, 2)}, {fmtNum(coefficient.ciHigh, 2)}] · n = {weekends}</p>
            </li>
            <li>
              <h3>Beats the pre-open price? <strong>{beatsPreOpen ? 'Yes.' : 'No.'}</strong></h3>
              <p>Out-of-sample p {fmtP(forecastP)} · {heldOut} held-out weekends</p>
            </li>
            <li>
              <h3>Survives trading costs? <strong>{survivesCosts ? 'Yes.' : 'No.'}</strong></h3>
              <p>{percent(netReturn)} [{percent(netInterval[0])}, {percent(netInterval[1])}] after fees and price impact</p>
            </li>
          </ol>
        </div>
        {tracks && !beatsPreOpen && !survivesCosts && netReturn < 0 && (
          <p className="lp-takeaway">Prices moved together. <span>The backtest lost money.</span></p>
        )}
      </div>
    </section>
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
          </nav>
        </div>
      </header>

      <main>
        <section className="lp-hero" aria-labelledby="lp-title">
          <div className="lp-wrap lp-pitch">
            <p className="lp-eyebrow">Beta · For crypto funds whose returns move with macro</p>
            <h1 id="lp-title">Test a market claim. <span>Inspect the evidence.</span></h1>
            <p className="lp-lead">{metadata.description}</p>
            <div className="lp-actions">
              <Link href="/research" className="lp-cta lp-primary">Explore Bitcoin &amp; macro →</Link>
              <Link prefetch={false} href="/app/weekend" className="lp-cta lp-secondary">Open the workstation</Link>
            </div>
          </div>
        </section>

        <section className="lp-wrap lp-workflow" id="how-it-works" aria-labelledby="lp-steps-title">
          <h2 id="lp-steps-title">How it works</h2>
          <ol>
            {steps.map(step => (
              <li key={step.title}>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {step.icon}
                </svg>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <WeekendExample />

        <section className="lp-wrap lp-tools" aria-labelledby="lp-tools-title">
          <h2 id="lp-tools-title">What you can do</h2>
          <ul>
            {capabilities.map(([title, detail]) => (
              <li key={title}><h3>{title}</h3><p>{detail}</p></li>
            ))}
          </ul>
          <p className="lp-scope">Not a trading bot, not a chatbot, not a signal service. Deterministic statistics, and every number traces to its source.</p>
        </section>

        <div className="lp-data">
          <p className="lp-wrap">Data from CoinGecko API · Solana · FRED · New York Fed · US Treasury</p>
        </div>
        <section className="lp-wrap lp-final" aria-labelledby="lp-final-title">
          <h2 id="lp-final-title">See it on real data.</h2>
          <OpenWorkstation />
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
