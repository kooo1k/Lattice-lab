// Landing page (UI-12). The hero example is the weekend-gap model exactly as the API recorded it in
// contracts/fixtures/study_model_fit.json: the page places and formats its numbers and computes nothing.
import type { ModelPayload, StudyResult } from '@contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';
import fixture from '../../../../contracts/fixtures/study_model_fit.json';
import { fmtP, VERDICT } from '@/lib/format';
import { fmtMove, signed, termLabel } from '@/lib/modelFit';
import { formatDay } from '@/lib/time';

export const metadata = {
  title: 'Lattice · tested answers from long-tail market data',
  description:
    'Lattice turns messy long-tail market data into tested answers: Bitcoin, tokenized stocks and Solana tokens, cleaned, aligned and analysed with institutional statistics, without writing code.',
};

const result = fixture as unknown as StudyResult;
const model = result.payload as ModelPayload;

export default function Landing() {
  const slope = model.coefficients.find((c) => c.term !== 'intercept');
  const stress = model.coefficients.find((c) => c.term !== 'intercept' && c !== slope);
  const verdict = result.verdict ? VERDICT[result.verdict] : null;
  const rows = model.series;
  const wf = model.walkForward;
  const hits = wf.points.filter((p) => p.hit).length;
  const sample = result.provenance.some((p) => p.sample);

  return (
    <div className="lp">
      <header className="lp-nav">
        <Link href="/" className="logo" aria-label="Lattice home">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" strokeWidth="1.8" aria-hidden="true">
            <path d="M4 4h16v16H4z" />
            <path d="M4 12h16M12 4v16" />
          </svg>
          Lattice
        </Link>
        <nav aria-label="Product">
          <Link href="/app">Workstation</Link>
          <Link href="/app/compass">Compass</Link>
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
            <h1>Lattice turns messy long-tail market data into tested answers.</h1>
            <p className="lp-lead">
              Bitcoin, tokenized stocks and Solana tokens, cleaned, aligned and analysed with institutional statistics, without writing code.
            </p>
            <div className="lp-actions">
              <Link href="/app" className="wb-run lp-cta">
                Open the workstation
              </Link>
              <Link href="/lab" className="wb-ctl lp-cta-2">
                Test a claim in plain words
              </Link>
            </div>
            <p className="lp-credit">Data by CoinGecko API</p>
          </div>

          <figure className="lp-example" aria-labelledby="lp-q">
            <div className="lp-ex-head">
              <span className="lp-ex-tag">Example question</span>
              {verdict && <span className={`pill ${verdict.tone === 'pos' ? 'pill-sig' : verdict.tone === 'warn' ? 'pill-warn' : 'pill-ns'}`}>{verdict.label}</span>}
            </div>
            <h2 id="lp-q">Does weekend trading in tokenized NVIDIA predict Monday&rsquo;s open?</h2>
            <p className="lp-ex-sub">
              {model.spec.y}, explained by the {slope?.label ?? 'weekend move'}
              {stress ? ` and ${termLabel(stress.label).toLowerCase()}` : ''}. {rows.length} weeks, {formatDay(rows[0].date)} to {formatDay(rows[rows.length - 1].date)}.
            </p>
            <FitChart rows={rows} />
            <div className="lp-legend" aria-hidden="true">
              <span>
                <i className="lp-dot" /> Monday gap
              </span>
              <span>
                <i className="lp-line" /> Model
              </span>
              <span>
                <i className="lp-band" /> 95% prediction interval
              </span>
            </div>
            <dl className="lp-stats">
              {slope && (
                <div>
                  <dt>Pass-through of the weekend move</dt>
                  <dd>
                    {signed(slope.estimate, 2)}{' '}
                    <span>
                      [{signed(slope.ciLow, 2)}, {signed(slope.ciHigh, 2)}] · p {fmtP(slope.p)}
                    </span>
                  </dd>
                </div>
              )}
              <div>
                <dt>Share of the gap explained</dt>
                <dd>
                  {Math.round(model.fit.r2 * 100)}% <span>typical miss {fmtMove(model.fit.sigma).replace('+', '')}</span>
                </dd>
              </div>
              {wf.points.length > 0 && (
                <div>
                  <dt>Direction called ahead of time</dt>
                  <dd>
                    {hits} of {wf.points.length} <span>{wf.p != null ? `p ${fmtP(wf.p)}` : ''}</span>
                  </dd>
                </div>
              )}
            </dl>
            <figcaption>
              {model.finding} {sample ? 'Recorded on sample data; ' : ''}
              <Link href="/app/weekend">open it in the workbench</Link>.
            </figcaption>
          </figure>
        </section>

        <section className="lp-features" aria-label="What Lattice does">
          <Feature
            title="Cleaning you don’t have to do"
            icon={
              <path d="M4 6h16M7 12h10M10 18h4" />
            }
          >
            Weekend and holiday sessions aligned across 24/7 crypto and market-hours stocks, stale quotes filled, extreme prints capped, rates
            differenced. Every step is counted and listed in a cleaning log next to the number it changed.
          </Feature>
          <Feature
            title="Statistics with honest uncertainty"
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
          <Feature
            title="Built on CoinGecko and Solana"
            icon={
              <>
                <circle cx="12" cy="12" r="8" />
                <path d="M8 12h8M12 8v8" />
              </>
            }
          >
            Tokenized-stock and gold prices from CoinGecko&rsquo;s RWA endpoints, Solana pools, candles and liquidity from its onchain endpoints.
            Sign in by signing a message with a Solana wallet; sharing a tested result as a Blink is next.
          </Feature>
        </section>

        <section className="lp-strip" aria-label="Where to start">
          <Link href="/app/weekend">
            <b>Weekend gap</b>
            <span>The NVIDIA model above, with its diagnostics</span>
          </Link>
          <Link href="/app">
            <b>Macro liquidity</b>
            <span>BTC against the US 10Y real yield and bank reserves</span>
          </Link>
          <Link href="/app/compass">
            <b>Regime compass</b>
            <span>Every asset by its link to BTC and to real yields</span>
          </Link>
          <Link href="/app/onchain">
            <b>On-chain Solana</b>
            <span>New pools, depth and exit liquidity</span>
          </Link>
        </section>
      </main>

      <footer className="lp-foot">
        <span>Data by CoinGecko API</span>
        <span>Economic series from FRED</span>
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
function FitChart({ rows }: { rows: ModelPayload['series'] }) {
  const W = 520;
  const H = 190;
  const m = { l: 40, r: 10, t: 10, b: 24 };
  const vals = rows.flatMap((r) => [r.y, r.fitted, r.piLow, r.piHigh]);
  const lo = Math.min(...vals, 0);
  const hi = Math.max(...vals, 0);
  const sx = (i: number) => m.l + (i / Math.max(1, rows.length - 1)) * (W - m.l - m.r);
  const sy = (v: number) => H - m.b - ((v - lo) / (hi - lo || 1)) * (H - m.t - m.b);
  const band = `${rows.map((r, i) => `${sx(i)},${sy(r.piHigh)}`).join(' ')} ${rows
    .map((r, i) => `${sx(i)},${sy(r.piLow)}`)
    .reverse()
    .join(' ')}`;
  // Gridlines at zero and at round 5% steps inside the range.
  const ticks = [0, ...[-0.2, -0.15, -0.1, -0.05, 0.05, 0.1, 0.15, 0.2, 0.25].filter((v) => v > lo && v < hi && Math.abs(v) >= (hi - lo) / 4)];
  return (
    <svg className="lp-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Monday gaps and the model's fit over ${rows.length} weeks, with 95% prediction intervals`}>
      {ticks.map((v) => (
        <g key={v}>
          <line x1={m.l} x2={W - m.r} y1={sy(v)} y2={sy(v)} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
          <text x={m.l - 6} y={sy(v) + 3.5} className="mf-tick" textAnchor="end">
            {fmtMove(v, 'pct', 0)}
          </text>
        </g>
      ))}
      <polygon points={band} className="mf-pi" />
      <polyline points={rows.map((r, i) => `${sx(i)},${sy(r.fitted)}`).join(' ')} className="mf-fit" />
      {rows.map((r, i) => (
        <circle key={i} cx={sx(i)} cy={sy(r.y)} r={3.6} fill={r.y < r.piLow || r.y > r.piHigh ? 'var(--red)' : 'var(--orange)'} stroke="var(--panel)" strokeWidth={1.5} />
      ))}
      {[0, Math.floor((rows.length - 1) / 2), rows.length - 1].map((i, k) => (
        <text key={i} x={sx(i)} y={H - 6} className="mf-tick" textAnchor={k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}>
          {formatDay(rows[i].date, false)}
        </text>
      ))}
    </svg>
  );
}
