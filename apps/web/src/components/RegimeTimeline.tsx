'use client';

// Regime map: Bitcoin's volatility regime over the past year, as the API's regime study returns it (calm, normal,
// stressed spans with their probability), and the state it is in now. Descriptive only.
import type { StudyResult } from '@contracts';
import { useEffect, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { rangeEnding } from '@/lib/regimeMap';
import { fmtNum } from '@/lib/format';
import { formatDay } from '@/lib/time';

type Span = { from: string; to: string; state: string; probability?: number | null };
type Load = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; result: StudyResult; spans: Span[] };

const STATES = ['calm', 'normal', 'stressed'] as const;

export function RegimeTimeline({ asOf, outcome = 'btc', outcomeName }: { asOf: number; outcome?: string; outcomeName: string }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    setLoad({ status: 'loading' });
    api
      .runStudy({ studyId: 'regime_shading', params: { y: outcome }, range: rangeEnding(asOf, 365), workspaceId: 'regime-map' })
      .then((result) => {
        if (!live) return;
        const spans = result.payload.kind === 'overlay' ? ((result.payload.shading ?? []) as Span[]) : [];
        setLoad({ status: 'ok', result, spans });
      })
      .catch((e: unknown) => live && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [asOf, outcome]);

  if (load.status === 'loading') return <section className="card rt" aria-label="Volatility regime"><p className="dim">Reading the volatility regime…</p></section>;
  if (load.status === 'error') return <section className="card rt" aria-label="Volatility regime"><p className="dim">The volatility regime did not load: {load.error}</p></section>;
  const { spans, result } = load;
  if (!spans.length) return null;
  const t0 = Date.parse(spans[0].from);
  const t1 = Date.parse(spans[spans.length - 1].to) + 86_400_000;
  const x = (iso: string, end = false) => ((Date.parse(iso) + (end ? 86_400_000 : 0) - t0) / (t1 - t0)) * 100;
  const last = spans[spans.length - 1];
  // The current state began where the run of spans in that state began.
  let since = last.from;
  for (let i = spans.length - 1; i >= 0 && spans[i].state === last.state; i--) since = spans[i].from;
  const method = typeof result.params?.methodName === 'string' ? result.params.methodName : null;
  return (
    <section className="card rt" aria-label="Volatility regime">
      <div className="rt-head">
        <h2>{outcomeName} volatility regime</h2>
        <p className="rt-now">
          Now: <b className={`rt-state rt-${last.state}`}>{last.state}</b>
          {last.probability != null && <span className="dim"> · probability {fmtNum(last.probability, 2)}</span>}
          <span className="dim"> · since {formatDay(since, false)}</span>
        </p>
      </div>
      <div className="rt-bar" role="img" aria-label={`${outcomeName} volatility regime from ${formatDay(spans[0].from, false)} to ${formatDay(last.to, false)}; now ${last.state}`}>
        {spans.map((s, i) => (
          <span key={i} className={`rt-seg rt-${s.state}`} style={{ left: `${x(s.from)}%`, width: `${Math.max(0.15, x(s.to, true) - x(s.from))}%` }} title={`${formatDay(s.from, false)} – ${formatDay(s.to, false)}: ${s.state}${s.probability != null ? `, probability ${fmtNum(s.probability, 2)}` : ''}`} />
        ))}
      </div>
      <div className="rt-axis dim small">
        <span>{formatDay(spans[0].from, false)}</span>
        <span className="rt-legend">
          {STATES.map((s) => (
            <span key={s}>
              <i className={`rt-${s}`} /> {s}
            </span>
          ))}
        </span>
        <span>{formatDay(last.to, false)}</span>
      </div>
      {method && <p className="dim small rt-method">{method}</p>}
    </section>
  );
}
