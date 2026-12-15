'use client';

// Regime map, question one: "What state is the market in?" Bitcoin's daily price with two regime timelines on the
// same time axis (the smoothed states, which use the whole range, and the real-time states, which use only the data
// to each date), the current state from the real-time (filtered) probabilities, the chance of staying in it next
// period, and each state's volatility, mean return and expected duration. Every figure is the API's
// (GET /series and the regime_shading study's regimeSummary and probability lines).
import { plainError } from '@/lib/provenance';
import type { Series, StudyResult } from '@contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtNum } from '@/lib/format';
import { provenanceTitle } from '@/lib/freshness';
import { rangeEnding } from '@/lib/regimeMap';
import { formatDay } from '@/lib/time';

import { Term } from './Term';
import { EventToggles, SvgEventMarks, useEventToggles, useMacroEvents } from './EventMarkers';
import { placeEvents } from '@/lib/events';
import type { MacroEvent } from '@/lib/api';
type Span = { from: string; to: string; state: string };
interface StateStat {
  state: string;
  volatility: number | null;
  meanReturn: number | null;
  durationPeriods: number | null;
}
interface RegimeSummary {
  states: string[];
  currentState: string | null;
  currentProbability: number | null;
  currentSince: string | null;
  stayingProbability: number | null;
  stateStats: StateStat[];
}

function summaryOf(r: StudyResult | null): RegimeSummary | null {
  const raw = r?.params?.regimeSummary;
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as RegimeSummary;
  } catch {
    return null;
  }
}

/**
 * Days as spans of one state, taking each day's state as the one the API gives the highest probability in the
 * given family of lines ("(smoothed)" or "(filtered)").
 */
function spansOf(r: StudyResult | null, family: 'smoothed' | 'filtered'): Span[] {
  if (r?.payload.kind !== 'overlay') return [];
  const lines = (r.payload.lines ?? []).filter((l) => l.name.endsWith(`(${family})`));
  if (!lines.length) return [];
  const byDay = new Map<string, { state: string; p: number }>();
  for (const l of lines) {
    const state = l.name.split(' ')[0];
    for (const [t, v] of l.points) {
      const cur = byDay.get(t);
      if (Number.isFinite(v) && (!cur || v > cur.p)) byDay.set(t, { state, p: v });
    }
  }
  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const out: Span[] = [];
  for (const [t, { state }] of days) {
    const last = out[out.length - 1];
    if (last && last.state === state) last.to = t;
    else out.push({ from: t, to: t, state });
  }
  return out;
}
type Load<T> = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; value: T };

const STATES = ['calm', 'normal', 'stressed'] as const;
const DAY = 86_400_000;
const fmtPct = (v: number) => `${fmtNum(v * 100, v > 0.995 || v < 0.005 ? 1 : 0)}%`;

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
  const smoothed = useMemo(() => spansOf(result, 'smoothed'), [result]);
  const realtime = useMemo(() => spansOf(result, 'filtered'), [result]);
  const sum = useMemo(() => summaryOf(result), [result]);
  const method = typeof result?.params?.methodName === 'string' ? result.params.methodName : null;
  const realtimeNote = result?.method.assumptions.find((a) => /real-time/i.test(a.name))?.detail ?? null;
  const unit = (() => {
    try {
      const meta = JSON.parse(String(result?.params?.seriesMetadata ?? '{}')) as Record<string, { unit?: string }>;
      return meta[outcome]?.unit ?? '';
    } catch {
      return '';
    }
  })();
  const now = sum?.currentState ?? null;
  // Macro releases: off by default on this dense daily timeline.
  const events = useMacroEvents();
  const [evOn, evToggle] = useEventToggles(false);

  return (
    <section className="card rm-card" aria-labelledby="rm-state">
      <div className="rm-card-head">
        <h2 id="rm-state">What state is the market in?</h2>
        {now && (
          <p className="rt-now">
            Now: <b className={`rt-state rt-${now}`}>{now}</b>
            {sum?.currentProbability != null && <span className="dim"> · probability {fmtNum(sum.currentProbability, 2)}</span>}
            {sum?.currentSince && <span className="dim"> · since {formatDay(sum.currentSince, false)}</span>}
            <span className="dim" title={realtimeNote ?? undefined}>
              {' '}
              · <Term k="filtered">real-time estimate</Term>
            </span>
          </p>
        )}
      </div>
      {sum?.stayingProbability != null && now && (
        <p className="rm-stay">
          Chance of staying {now} next day: <b>{fmtPct(sum.stayingProbability)}</b>
        </p>
      )}
      {regime.status === 'loading' && (
        <div className="rm-ph" aria-busy="true">
          <p className="sr-only" role="status">
            Reading the volatility regime
          </p>
          <div className="ph-block rm-ph-chart" aria-hidden="true" />
          <div className="rm-states" aria-hidden="true">
            {[0, 1, 2].map((k) => (
              <div key={k} className="rm-state">
                <div className="ph-lines">
                  <span className="ph" />
                  <span className="ph" />
                  <span className="ph" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {regime.status === 'error' && <p className="dim">The volatility regime did not load: <span title={regime.error}>{plainError(regime.error)}</span></p>}
      {smoothed.length > 0 && (
        <>
          <EventToggles on={evOn} toggle={evToggle} />
          <div className="app-grid rm-state-evidence">
            <div className="app-span-8">
              <PriceWithRegimes
                spans={smoothed}
                realtime={realtime}
                series={price.status === 'ok' ? price.value : null}
                name={outcomeName}
                priceError={price.status === 'error' ? price.error : null}
                events={events}
                eventsOn={evOn}
              />
            </div>
            <div className="rm-states app-span-4">
            {STATES.map((st) => {
              const v = sum?.stateStats.find((x) => x.state === st) ?? null;
              return (
                <div key={st} className={`rm-state${now === st ? ' on' : ''}`}>
                  <span className="rm-state-name">
                    <i className={`rt-${st}`} aria-hidden="true" /> {st}
                  </span>
                  <span className="rm-state-v">
                    {v?.volatility != null ? `${fmtNum(v.volatility, 2)}${unit}` : '—'}
                    <span className="dim small"> daily volatility</span>
                  </span>
                  <span className="rm-state-row">
                    <span className="dim">mean return</span> {v?.meanReturn != null ? `${v.meanReturn > 0 ? '+' : v.meanReturn < 0 ? '−' : ''}${fmtNum(Math.abs(v.meanReturn), 2)}${unit} a day` : '—'}
                  </span>
                  <span className="rm-state-row">
                    <span className="dim">
                      <Term k="expectedDuration">expected duration</Term>
                    </span> {v?.durationPeriods != null ? `${fmtNum(v.durationPeriods, 1)} days` : '—'}
                  </span>
                </div>
              );
            })}
            </div>
          </div>
          {method && <p className="dim small rt-method">{method}</p>}
        </>
      )}
    </section>
  );
}

/** The price line over the regime band, both on one time axis; hover reads the day's price and state. */
function PriceWithRegimes({
  spans,
  realtime,
  series,
  name,
  priceError,
  events,
  eventsOn,
}: {
  spans: Span[];
  realtime: Span[];
  series: Series | null;
  name: string;
  priceError: string | null;
  events: MacroEvent[] | null;
  eventsOn: ReadonlySet<string>;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 1320;
  const PH = 170;
  const BAND = 18;
  const m = { l: 56, r: 12, t: 8 };
  const H = m.t + PH + 8 + BAND + 4 + BAND + 22;
  const rtY = m.t + PH + 8 + BAND + 4;
  const t0 = Date.parse(spans[0].from);
  const t1 = Date.parse(spans[spans.length - 1].to) + DAY;
  const m2 = { ...m, l: 72 };
  const sx = (t: number) => m2.l + ((t - t0) / (t1 - t0)) * (W - m2.l - m.r);
  const pts = (series?.points ?? []).filter(([t, v]) => Number.isFinite(v) && Date.parse(t) >= t0 && Date.parse(t) < t1);
  const vs = pts.map((p) => p[1]);
  const lo = vs.length ? Math.min(...vs) : 0;
  const hi = vs.length ? Math.max(...vs) : 1;
  const sy = (v: number) => m.t + PH - ((v - lo) / (hi - lo || 1)) * PH;
  const bandY = m.t + PH + 8;
  const ticks = [lo, (lo + hi) / 2, hi];
  const hp = hover != null ? pts[hover] : null;
  const stateAt = (list: Span[], t: number) => list.find((s) => Date.parse(s.from) <= t && t < Date.parse(s.to) + DAY);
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
              <line x1={m2.l} x2={W - m.r} y1={sy(v)} y2={sy(v)} className="cmp-grid" />
              <text x={m2.l - 6} y={sy(v) + 3.5} textAnchor="end" className="cmp-tick">
                {Math.round(v).toLocaleString('en-US')}
              </text>
            </g>
          ))}
        {pts.length > 1 && <polyline points={pts.map(([t, v]) => `${sx(Date.parse(t))},${sy(v)}`).join(' ')} className="rm-price-line" />}
        {spans.map((s, i) => (
          <rect key={`b${i}`} x={sx(Date.parse(s.from))} width={Math.max(0.5, sx(Date.parse(s.to) + DAY) - sx(Date.parse(s.from)))} y={bandY} height={BAND} className={`rt-${s.state}`} />
        ))}
        <text x={m2.l - 6} y={bandY + 12.5} textAnchor="end" className="cmp-tick">
          smoothed
        </text>
        {realtime.map((s, i) => (
          <rect key={`r${i}`} x={sx(Date.parse(s.from))} width={Math.max(0.5, sx(Date.parse(s.to) + DAY) - sx(Date.parse(s.from)))} y={rtY} height={BAND} className={`rt-${s.state}`} />
        ))}
        <text x={m2.l - 6} y={rtY + 12.5} textAnchor="end" className="cmp-tick">
          real-time
        </text>
        {months.map((t) => (
          <text key={t} x={sx(t)} y={H - 4} textAnchor="middle" className="cmp-tick">
            {formatDay(new Date(t).toISOString(), false).replace(/^\d+ /, '')}
          </text>
        ))}
          {events && eventsOn.size > 0 && (
            <SvgEventMarks items={placeEvents(events, eventsOn, pts.map(([t]) => Date.parse(t)))} x={sx} top={m.t} bottom={rtY + BAND} />
          )}
        {hp && (
          <g>
            <line x1={sx(Date.parse(hp[0]))} x2={sx(Date.parse(hp[0]))} y1={m.t} y2={rtY + BAND} className="rm-cross" />
            <circle cx={sx(Date.parse(hp[0]))} cy={sy(hp[1])} r={3.5} className="rm-price-dot" />
          </g>
        )}
      </svg>
      {hp && (
        <div className="rm-tip" style={{ left: `${(sx(Date.parse(hp[0])) / W) * 100}%` }} role="tooltip">
          <b>{formatDay(hp[0], false)}</b> · {name} {Math.round(hp[1]).toLocaleString('en-US')} · smoothed {stateAt(spans, Date.parse(hp[0]))?.state ?? '—'} · real-time{' '}
          {stateAt(realtime, Date.parse(hp[0]))?.state ?? 'not yet estimated'}
        </div>
      )}
      {!series && priceError && <p className="dim small">The price did not load: <span title={priceError}>{plainError(priceError)}</span></p>}
      <div className="rt-legend dim small">
        {STATES.map((s) => (
          <span key={s}>
            <i className={`rt-${s}`} /> {s}
          </span>
        ))}
        <span>
          <Term k="smoothed">Smoothed</Term> band: uses the whole range. <Term k="filtered">Real-time</Term> band: uses only the data up to each day, so it starts after the
          calibration period.
        </span>
      </div>
    </div>
  );
}
