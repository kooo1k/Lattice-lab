'use client';

// Regime map, question one: "What state is the market in?" Bitcoin's daily price with the API's volatility-regime
// timeline drawn underneath on the same time axis, the state now as the API labels it, and each state's volatility
// with its interval. Descriptive only; every figure is the API's (GET /series and the regime_shading study).
import type { Series, StudyResult } from '@contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtNum } from '@/lib/format';
import { provenanceTitle } from '@/lib/freshness';
import { rangeEnding } from '@/lib/regimeMap';
import { formatDay } from '@/lib/time';

type Span = { from: string; to: string; state: string; probability?: number | null };
type Load<T> = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; value: T };

const STATES = ['calm', 'normal', 'stressed'] as const;
const DAY = 86_400_000;

export function MarketState({ asOf, outcome, outcomeName }: { asOf: number | null; outcome: string; outcomeName: string }) {
  const [regime, setRegime] = useState<Load<StudyResult>>({ status: 'loading' });
  const [price, setPrice] = useState<Load<Series | null>>({ status: 'loading' });
  useEffect(() => {
    if (asOf == null) return;
    let live = true;
    const range = rangeEnding(asOf, 365);
    api
      .runStudy({ studyId: 'regime_shading', params: { y: outcome }, range, workspaceId: 'regime-map', record: false })
      .then((value) => live && setRegime({ status: 'ok', value }))
      .catch((e: unknown) => live && setRegime({ status: 'error', error: describeError(e) }));
    api
      .series({ ids: [outcome], field: 'price', freq: '1d', ...range })
      .then((list) => live && setPrice({ status: 'ok', value: list.find((s) => s.instrumentId === outcome) ?? null }))
      .catch((e: unknown) => live && setPrice({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [asOf, outcome]);

  const result = regime.status === 'ok' ? regime.value : null;
  const spans = useMemo(() => (result?.payload.kind === 'overlay' ? ((result.payload.shading ?? []) as Span[]) : []), [result]);
  const method = typeof result?.params?.methodName === 'string' ? result.params.methodName : null;
  const retrospective = !!result?.method.assumptions.some((a) => /retrospective/i.test(a.name));
  const vol = (s: string) => result?.stats.find((x) => x.name === `${s} volatility`) ?? null;
  const unit = (() => {
    try {
      const meta = JSON.parse(String(result?.params?.seriesMetadata ?? '{}')) as Record<string, { unit?: string }>;
      return meta[outcome]?.unit ?? '';
    } catch {
      return '';
    }
  })();
  const last = spans[spans.length - 1];
  let since = last?.from;
  for (let i = spans.length - 1; i >= 0 && last && spans[i].state === last.state; i--) since = spans[i].from;

  return (
    <section className="card rm-card" aria-labelledby="rm-state">
      <div className="rm-card-head">
        <h2 id="rm-state">What state is the market in?</h2>
        {last && (
          <p className="rt-now">
            Now: <b className={`rt-state rt-${last.state}`}>{last.state}</b>
            {last.probability != null && <span className="dim"> · probability {fmtNum(last.probability, 2)}</span>}
            {since && <span className="dim"> · since {formatDay(since, false)}</span>}
            {retrospective && <span className="dim"> · smoothed estimate, uses the whole range</span>}
          </p>
        )}
      </div>
      {regime.status === 'loading' && <p className="dim">Reading the volatility regime…</p>}
      {regime.status === 'error' && <p className="dim">The volatility regime did not load: {regime.error}</p>}
      {spans.length > 0 && (
        <>
          <PriceWithRegimes spans={spans} series={price.status === 'ok' ? price.value : null} name={outcomeName} priceError={price.status === 'error' ? price.error : null} />
          <div className="rm-states">
            {STATES.map((s) => {
              const v = vol(s);
              return (
                <div key={s} className={`rm-state${last?.state === s ? ' on' : ''}`}>
                  <span className="rm-state-name">
                    <i className={`rt-${s}`} aria-hidden="true" /> {s}
                  </span>
                  <span className="rm-state-v">
                    {v ? `${fmtNum(v.value, 2)}${unit}` : '—'}
                    <span className="dim small"> daily volatility</span>
                  </span>
                  {v?.ci && (
                    <span className="dim small">
                      95% [{fmtNum(v.ci[0], 2)}, {fmtNum(v.ci[1], 2)}]
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {method && <p className="dim small rt-method">{method}</p>}
        </>
      )}
    </section>
  );
}

/** The price line over the regime band, both on one time axis; hover reads the day's price and state. */
function PriceWithRegimes({ spans, series, name, priceError }: { spans: Span[]; series: Series | null; name: string; priceError: string | null }) {
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 1320;
  const PH = 170;
  const BAND = 18;
  const m = { l: 56, r: 12, t: 8 };
  const H = m.t + PH + 8 + BAND + 22;
  const t0 = Date.parse(spans[0].from);
  const t1 = Date.parse(spans[spans.length - 1].to) + DAY;
  const sx = (t: number) => m.l + ((t - t0) / (t1 - t0)) * (W - m.l - m.r);
  const pts = (series?.points ?? []).filter(([t, v]) => Number.isFinite(v) && Date.parse(t) >= t0 && Date.parse(t) < t1);
  const vs = pts.map((p) => p[1]);
  const lo = vs.length ? Math.min(...vs) : 0;
  const hi = vs.length ? Math.max(...vs) : 1;
  const sy = (v: number) => m.t + PH - ((v - lo) / (hi - lo || 1)) * PH;
  const bandY = m.t + PH + 8;
  const ticks = [lo, (lo + hi) / 2, hi];
  const hp = hover != null ? pts[hover] : null;
  const stateAt = (t: number) => spans.find((s) => Date.parse(s.from) <= t && t < Date.parse(s.to) + DAY);
  const months = (() => {
    const out: number[] = [];
    const d = new Date(t0);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + 1);
    for (; d.getTime() < t1; d.setUTCMonth(d.getUTCMonth() + 2)) out.push(d.getTime());
    return out;
  })();
  return (
    <div className="rm-price">
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${name} daily price with its volatility regime underneath, ${formatDay(spans[0].from, false)} to ${formatDay(spans[spans.length - 1].to, false)}`}
        onMouseMove={(e) => {
          const r = ref.current?.getBoundingClientRect();
          if (!r || !pts.length) return;
          const x = ((e.clientX - r.left) / r.width) * W;
          let best = 0;
          pts.forEach((p, i) => {
            if (Math.abs(sx(Date.parse(p[0])) - x) < Math.abs(sx(Date.parse(pts[best][0])) - x)) best = i;
          });
          setHover(best);
        }}
        onMouseLeave={() => setHover(null)}
      >
        {series && <title>{provenanceTitle([series.provenance])}</title>}
        {spans.map((s, i) => (
          <rect key={`s${i}`} x={sx(Date.parse(s.from))} width={Math.max(0.5, sx(Date.parse(s.to) + DAY) - sx(Date.parse(s.from)))} y={m.t} height={PH} className={`rm-shade rt-${s.state}`} />
        ))}
        {vs.length > 0 &&
          ticks.map((v, i) => (
            <g key={i}>
              <line x1={m.l} x2={W - m.r} y1={sy(v)} y2={sy(v)} className="cmp-grid" />
              <text x={m.l - 6} y={sy(v) + 3.5} textAnchor="end" className="cmp-tick">
                {Math.round(v).toLocaleString('en-US')}
              </text>
            </g>
          ))}
        {pts.length > 1 && <polyline points={pts.map(([t, v]) => `${sx(Date.parse(t))},${sy(v)}`).join(' ')} className="rm-price-line" />}
        {spans.map((s, i) => (
          <rect key={`b${i}`} x={sx(Date.parse(s.from))} width={Math.max(0.5, sx(Date.parse(s.to) + DAY) - sx(Date.parse(s.from)))} y={bandY} height={BAND} className={`rt-${s.state}`} />
        ))}
        <text x={m.l - 6} y={bandY + 12.5} textAnchor="end" className="cmp-tick">
          regime
        </text>
        {months.map((t) => (
          <text key={t} x={sx(t)} y={H - 4} textAnchor="middle" className="cmp-tick">
            {formatDay(new Date(t).toISOString(), false).replace(/^\d+ /, '')}
          </text>
        ))}
        {hp && (
          <g>
            <line x1={sx(Date.parse(hp[0]))} x2={sx(Date.parse(hp[0]))} y1={m.t} y2={bandY + BAND} className="rm-cross" />
            <circle cx={sx(Date.parse(hp[0]))} cy={sy(hp[1])} r={3.5} className="rm-price-dot" />
          </g>
        )}
      </svg>
      {hp && (
        <div className="rm-tip" style={{ left: `${(sx(Date.parse(hp[0])) / W) * 100}%` }} role="tooltip">
          <b>{formatDay(hp[0], false)}</b> · {name} {Math.round(hp[1]).toLocaleString('en-US')} · {stateAt(Date.parse(hp[0]))?.state ?? '—'}
        </div>
      )}
      {!series && priceError && <p className="dim small">The price did not load: {priceError}</p>}
      <div className="rt-legend dim small">
        {STATES.map((s) => (
          <span key={s}>
            <i className={`rt-${s}`} /> {s}
          </span>
        ))}
      </div>
    </div>
  );
}
