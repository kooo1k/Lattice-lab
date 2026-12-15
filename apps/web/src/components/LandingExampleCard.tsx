'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { ModelPayload } from '@contracts';
import { fmtNum, fmtP, verdictInfo } from '@/lib/format';
import { ALPHA } from '@/lib/ledger';
import { firstRegressor, fmtMove, signed, termLabel } from '@/lib/modelFit';
import { formatDay } from '@/lib/time';
import { weekendContrast } from '@/lib/weekend';
import { breakTests, influenceOf } from '@/lib/weekendDiag';
import { describeError } from '@/lib/api';
import { weekendExample, type WeekendExample } from '@/lib/landingExample';
import { DataAttribution } from './DataAttribution';
import { useEngineOffline } from './EngineBoundary';
import { State } from './State';

export function LandingExampleCard() {
  const offline = useEngineOffline();
  const [ex, setExample] = useState<WeekendExample | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    weekendExample().then((example) => { if (active) setExample(example); })
      .catch((err: unknown) => { if (active) setError(describeError(err)); });
    return () => { active = false; };
  }, []);

  if (!ex) return (
    <figure className="lp-example lp-example-loading" aria-label="Example result">
      <State compact kind={error ? 'error' : 'loading'} title={error ? 'Example unavailable' : 'Loading the Weekend gap example'} error={error ?? undefined} />
      <figcaption><DataAttribution /></figcaption>
    </figure>
  );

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
  <figure className="lp-example" aria-labelledby="lp-q">
    <div className="lp-ex-head">
      <span className="lp-ex-tag">Example result</span>
      <span className="lp-ex-src">{offline ? 'Recorded snapshot' : 'Live from the API'}</span>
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
  );
}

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
