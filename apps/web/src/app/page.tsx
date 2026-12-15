// Landing page (UI-12). The hero example is the Weekend gap result for the default asset as the API returns it, live
// when the API answers (refreshed hourly) and otherwise as it returned it on RECORDED_ON, written as factual result
// lines (the workstation's answer card in short). The page places numbers and computes nothing.
import type { ModelPayload } from '@contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { fmtNum, fmtP, verdictInfo } from '@/lib/format';
import { LandingDataUsed } from '@/components/LandingDataUsed';
import { ChartAttribution, DataAttribution } from '@/components/DataAttribution';
import { RECORDED_ON, weekendExample } from '@/lib/landingExample';
import { ALPHA } from '@/lib/ledger';
import { firstRegressor, fmtMove, signed, termLabel } from '@/lib/modelFit';
import { formatDay } from '@/lib/time';
import { weekendContrast } from '@/lib/weekend';
import { breakTests, influenceOf } from '@/lib/weekendDiag';

export const revalidate = 3600;

export const metadata = {
  title: 'Lattice · research workstation for crypto, tokenized stocks and Solana pools',
  description:
    'A research workstation for Bitcoin, tokenized stocks and Solana pools: CoinGecko and FRED data, cleaned and aligned, tested with stated intervals and checks.',
};

export default async function Landing() {
  const ex = await weekendExample();
  const model = ex.model.payload as ModelPayload;
  const contrast = weekendContrast(ex.gap, ex.model);
  const rows = model.series;
  const sample = [...ex.model.provenance, ...ex.gap.provenance].some((p) => p.sample);
  const reg = firstRegressor(model);
  const c = model.coefficients.find((k) => k.term === reg?.id);
  const verdict = verdictInfo(ex.gap.verdict ?? ex.model.verdict);
  const vb = breakTests(ex.gap).find((t) => t.usedForVerdict) ?? null;
  const infl = influenceOf(ex.gap);
  const gain = contrast?.gain ?? null;
  const beats = contrast?.edge == null ? null : contrast.edge === 'some';
  const yesNo = (v: boolean | null) => (v == null ? 'not tested' : v ? 'yes' : 'no');
  const ci = (lo: number, hi: number) => `[${signed(lo, 2)}, ${signed(hi, 2)}]`;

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
                Test a claim in plain words
              </Link>
            </div>
            <p className="lp-credit">Data by CoinGecko API</p>
          </div>

          <figure className="lp-example" aria-labelledby="lp-q">
            <div className="lp-ex-head">
              <span className="lp-ex-tag">Example result</span>
              <span className="lp-ex-src">{ex.live ? 'Live from the API' : `As the API returned it on ${formatDay(RECORDED_ON + 'T00:00:00Z')}`}</span>
            </div>
            <h2 id="lp-q">
              Weekend gap · {ex.symbol}
            </h2>
            {verdict && <span className={`pill pill-sm ${verdict.tone === 'pos' ? 'pill-sig' : verdict.tone === 'warn' ? 'pill-warn' : verdict.tone === 'neg' ? 'pill-neg' : 'pill-ns'}`}>{verdict.label}</span>}
            <ul className="lp-lines">
              {c && (
                <li>
                  Tracks {model.spec.y}: <b>{yesNo(c.p < ALPHA)}</b> · β {signed(c.estimate, 2)} {ci(c.ciLow, c.ciHigh)} · p {fmtP(c.p)}
                </li>
              )}
              {gain && (
                <li>
                  Beats the pre-open price: <b>{yesNo(beats)}</b> · p {fmtP(gain.p)}
                  {contrast?.heldOut != null && <> on {contrast.heldOut} held-out weekends</>}
                </li>
              )}
              {vb && vb.p != null && vb.p < ALPHA && (
                <li>
                  Unstable: break on {formatDay(vb.date, false)} ({vb.methodName}, p {fmtP(vb.p)})
                </li>
              )}
              {infl && infl.flagged.length > 0 && infl.primary && (
                <li>
                  Depends on {infl.flagged.length === 1 ? 'one weekend' : `${infl.flagged.length} weekends`}: β {fmtNum(infl.primary.beta, 2)} with it
                  {infl.without.map((w) => `, ${fmtNum(w.beta, 2)} without ${formatDay(w.date, false)}`).join('')}
                  {infl.robust ? ` (robust fit ${fmtNum(infl.robust.beta, 2)})` : ''}
                </li>
              )}
            </ul>
            {rows.length > 1 && (
              <>
                <p className="lp-ex-sub">
                  {model.spec.y} ~ {reg ? termLabel(reg.label) : ''} · {rows.length} weekends · {formatDay(rows[0].date)} – {formatDay(rows[rows.length - 1].date)}
                </p>
                <FitChart rows={rows} />
                <div className="lp-legend" aria-hidden="true">
                  <span>
                    <i className="lp-dot" /> {model.spec.y}
                  </span>
                  <span>
                    <i className="lp-line" /> Model, in sample
                  </span>
                  <span>
                    <i className="lp-band" /> 95% prediction interval
                  </span>
                </div>
              </>
            )}
            <figcaption>
              <DataAttribution /> ·{' '}
              {sample ? 'Computed on sample data. ' : ''}
              <Link href={`/app/weekend?asset=${encodeURIComponent(ex.asset)}`}>Open it in the workstation</Link> for the diagnostics and the method.
            </figcaption>
          </figure>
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
                Share as Blink tests the claim, saves the result to the ledger and returns a Blink: a Solana Action link that Blink clients show
                with the verdict and an Open in Lattice button. The action sends no transaction.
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
  // Gridlines at zero and at round steps in percent (values arrive in %), whichever leaves room.
  const step = hi - lo > 25 ? 10 : hi - lo > 10 ? 5 : 2;
  const ticks = [0];
  for (let v = step; v < hi; v += step) ticks.push(v);
  for (let v = -step; v > lo; v -= step) ticks.push(v);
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
