'use client';

// Number view (VW-06): statistics as stat tiles. Each tile: label, value, and when the API returned an interval,
// a thin strip with the interval, the estimate and a zero tick, plus the same reading in words.
import { fmtCi, fmtNum, fmtP } from '@/lib/format';
import type { LooseStat } from '@/lib/inspector';
import { numberTiles, readingText, stripScale, type NumberTile } from '@/lib/numberView';

export function NumberView({ stats, hero = false, empty }: { stats: readonly LooseStat[]; hero?: boolean; empty?: string }) {
  const tiles = numberTiles(stats);
  if (!tiles.length) return <div className="muted small">{empty ?? 'This result returned no statistics.'}</div>;
  return (
    <ul className={`num-grid${hero ? ' hero' : ''}`} aria-label="Statistics">
      {tiles.map((t, i) => (
        <Tile key={`${t.name}-${i}`} t={t} />
      ))}
    </ul>
  );
}

function Tile({ t }: { t: NumberTile }) {
  const reading = readingText(t);
  const meta = [t.ci && fmtCi(t.ci), t.p != null && `p ${fmtP(t.p)}`, t.q != null && `q ${fmtP(t.q)}`].filter(Boolean).join(' · ');
  const tip = [`${t.name}: ${fmtNum(t.value)}`, t.ci && `interval ${fmtCi(t.ci)}${reading ? ` (${reading.replace('interval ', '')})` : ''}`, t.p != null && `p ${fmtP(t.p)}`, t.q != null && `q ${fmtP(t.q)}`]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="num-tile" title={tip}>
      <div className="num-label">{t.name.replace(/_/g, ' ')}</div>
      <div className="num-value">{fmtNum(t.value)}</div>
      <Strip t={t} />
      <div className="num-meta mono">{meta || 'no interval or p value returned'}</div>
      {reading && <div className={`num-reading mono reading-${t.reading}`}>{reading}</div>}
    </li>
  );
}

function Strip({ t }: { t: NumberTile }) {
  const s = stripScale(t);
  if (!s) return null;
  const W = 100;
  const x = (f: number) => 4 + f * (W - 8);
  return (
    <svg className="num-strip" viewBox={`0 0 ${W} 18`} preserveAspectRatio="none" aria-hidden="true">
      <line x1={x(0)} x2={x(1)} y1="9" y2="9" className="strip-track" />
      <line x1={x(s.zero)} x2={x(s.zero)} y1="2" y2="16" className="strip-zero" vectorEffect="non-scaling-stroke" />
      <line x1={x(s.lo)} x2={x(s.hi)} y1="9" y2="9" className="strip-ci" vectorEffect="non-scaling-stroke" />
      <line x1={x(s.value)} x2={x(s.value)} y1="4" y2="14" className="strip-est" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
