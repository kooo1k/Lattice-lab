import { useState } from 'react';
import { fmtNum } from '@/lib/format';
import { formatDay } from '@/lib/time';
import { drivers, unit, type Fit } from './model';
import s from './research.module.css';

export function StudyChart({ study }: { study: Fit }) {
  const { spec, series } = study.payload;
  const first = spec.terms[0].id;
  const rolling = series.flatMap(p => p.rollingBeta == null || p.rollingLow == null || p.rollingHigh == null ? [] :
    [{ date: p.date, value: p.rollingBeta, low: p.rollingLow, high: p.rollingHigh }]);
  const [beta, setBeta] = useState(rolling.length > 1);
  const [count, setCount] = useState(0);
  const [cursor, setCursor] = useState<number | null>(null);
  const points = (beta ? rolling : series.map(p => ({ date: p.date, value: p.y, low: p.y, high: p.y }))).slice(-count);
  const last = points.length - 1;
  const index = Math.min(cursor ?? last, last);
  const active = points[index];
  const max = Math.max(0.0001, ...points.flatMap(p => [Math.abs(p.low), Math.abs(p.high)])) * 1.06;
  const x = (i: number) => 1000 * i / Math.max(last, 1);
  const y = (v: number) => 140 - v / max * 140;
  const path = (key: 'low' | 'high' | 'value', reverse = false) => {
    const pairs = points.map((p, i) => x(i) + ',' + y(p[key]));
    return (reverse ? pairs.reverse() : pairs).join(' ');
  };
  const units = beta ? '% per ' + unit(first) : '%';
  const dates = Array.from({ length: Math.min(5, points.length) }, (_, i) =>
    points[Math.round(i * last / Math.min(4, last || 1))].date);
  return <section className={s.card} aria-label="Time series">
    <div className={s.row}>
      <div className={s.switcher}>
        <button disabled={rolling.length < 2} aria-pressed={beta} onClick={() => {setBeta(true); setCursor(null);}}>Rolling sensitivity</button>
        <button aria-pressed={!beta} onClick={() => {setBeta(false); setCursor(null);}}>BTC returns</button>
      </div>
      <div className={s.zoom} aria-label="Visible observations">
        {[90,180,0].map(n => <button key={n} aria-pressed={count === n} onClick={() => {setCount(n); setCursor(null);}}>{n || 'All'}</button>)}
      </div>
    </div>
    <div className={s.chartLabel}>{beta ? drivers[first] + ' · ' + study.params.rollingWindow + '-observation window' : 'Bitcoin · daily log return'}</div>
    <div className={s.readout}>
      <strong>{fmtNum(active.value, 3)}</strong> {units}
      {beta && <span><i/>95% CI &nbsp; {fmtNum(active.low)} to {fmtNum(active.high)}</span>}
      <time>{formatDay(active.date)}</time>
    </div>
    <div className={s.plot} role="slider" tabIndex={0} aria-label="Inspect observations with arrow keys"
      aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={index+1}
      aria-valuetext={formatDay(active.date)+' '+fmtNum(active.value)+' '+units}
      onKeyDown={event => {
        const move: Record<string, number> = { ArrowLeft: index-1, ArrowRight: index+1, Home: 0, End: last };
        if (Object.hasOwn(move, event.key)) {
          event.preventDefault(); setCursor(Math.max(0, Math.min(last, move[event.key])));
        }
      }}
      onPointerMove={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setCursor(Math.min(last, Math.max(0, Math.round((event.clientX-rect.left)*last/rect.width))));
      }}
      onPointerLeave={() => setCursor(null)}>
      {[1,.5,0,-.5,-1].map(t => <div key={t} className={s.gridline} style={{top: (1-t)*50+'%'}}>
        <span>{fmtNum(t*max, 2)}</span>
      </div>)}
      <svg viewBox="0 0 1000 280" preserveAspectRatio="none" aria-hidden="true">
        {beta && <polygon points={path('low')+' '+path('high',true)} fill="var(--wash)" />}
        <path d="M0 140H1000" stroke="var(--quiet)" strokeDasharray="4 5" opacity=".6"/>
        <polyline points={path('value')} vectorEffect="non-scaling-stroke" fill="none" stroke="var(--pine)" strokeWidth="1.8" strokeLinejoin="round"/>
      </svg>
      <div className={s.cursor} style={{left:x(index)/10+'%'}}><i style={{top:y(active.value)/2.8+'%'}} /></div>
      <b className={s.tag} style={{top:y(points[last].value)/2.8+'%'}}>{fmtNum(points[last].value, 3)}</b>
    </div>
    <div className={s.dates}>{dates.map(d => <span key={d}>{formatDay(d,false)}</span>)}</div>
    <div className={s.note}>Showing {points.length} observations · Zoom leaves the fitted sample unchanged.</div>
  </section>;
}
