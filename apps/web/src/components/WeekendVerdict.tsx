// The weekend-gap result as the API returns it, built around its one contrast: a strong in-sample link against no
// out-of-sample edge over the pre-open price. Used on the Weekend gap workspace and on the landing page.
import { fmtP, VERDICT } from '@/lib/format';
import { weekendHeadline, type WeekendContrast } from '@/lib/weekend';

import { Term } from './Term';
const signed = (v: number, d: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
/** Squared-error gains are tiny; enough decimals to show the interval's ends apart from zero. */
/** The gain is a difference of mean squared errors in %²: two decimals, more only when the value is tiny. */
const gainText = (v: number) => (Math.abs(v) >= 0.01 ? signed(v, 2) : Math.abs(v) < 0.00005 ? signed(v, 6) : signed(v, 4));

export function WeekendVerdict({ c, compact = false, note }: { c: WeekendContrast; compact?: boolean; note?: string }) {
  const v = c.verdict ? VERDICT[c.verdict] : null;
  return (
    <section className={`wv${compact ? ' wv-compact' : ''}`} aria-label="Weekend-gap verdict">
      <div className="wv-head">
        <p className="wv-headline">{weekendHeadline(c)}</p>
        {v && <span className={`pill ${v.tone === 'pos' ? 'pill-sig' : v.tone === 'warn' ? 'pill-warn' : 'pill-ns'}`}>{v.label}</span>}
      </div>
      <div className="wv-halves">
        <div className="wv-half wv-in">
          <span className="wv-label">In sample</span>
          <span className="wv-big">{c.link ? `${c.link.value.toFixed(2)}×` : '—'}</span>
          <span className="wv-what">Strong link: Monday&rsquo;s opening gap moves {c.link ? c.link.value.toFixed(2) : '—'} times the weekend move</span>
          <span className="wv-detail" title={c.names.link}>
            {c.link?.ci ? `interval ${c.link.ci[0].toFixed(2)} to ${c.link.ci[1].toFixed(2)}` : ''}
            {c.link?.p != null ? ` · p ${fmtP(c.link.p)}` : ''}
            {c.r2 != null ? ` · the model explains ${Math.round(c.r2 * 100)}%` : ''}
          </span>
        </div>
        <div className="wv-vs" aria-hidden="true">
          but
        </div>
        <div className={`wv-half wv-out${c.edge === 'some' ? ' wv-edge' : ''}`}>
          <span className="wv-label">
            <Term k="walkForward">Out of sample</Term>, against the pre-open price
          </span>
          <span className="wv-big">{c.edge === 'some' ? 'An edge' : c.edge === 'none' ? 'No edge' : '—'}</span>
          <span className="wv-what">
            {c.edge === 'none'
              ? 'Forecasts made before each Monday did no better than holding the price just before the open'
              : c.edge === 'some'
                ? 'Forecasts made before each Monday beat holding the price just before the open'
                : 'Not returned'}
          </span>
          <span className="wv-detail" title={[c.names.gain, c.names.hit].filter(Boolean).join(' · ')}>
            {c.gain ? `gain ${gainText(c.gain.value)}` : ''}
            {c.gain?.ci ? `, interval ${gainText(c.gain.ci[0])} to ${gainText(c.gain.ci[1])}` : ''}
            {c.gain ? '\u00a0%²' : ''}
            {c.gain?.p != null ? ` · p ${fmtP(c.gain.p)}` : ''}
            {c.hitRate != null && c.heldOut != null ? ` · the move beyond the pre-open price called right on ${Math.round(c.hitRate * 100)}% of ${c.heldOut} held-out weekends` : ''}
          </span>
        </div>
      </div>
      {(c.weekends != null || note) && (
        <p className="wv-foot">
          {c.verdict === 'conditional' && c.weekends != null && c.heldOut != null
            ? `Conditional: ${c.weekends} weekends, ${c.heldOut} held out${c.needs ? `; a firm verdict needs ${c.needs.weekends} and ${c.needs.heldOut}` : ''}. `
            : c.weekends != null
              ? `${c.weekends} weekends${c.heldOut != null ? `, ${c.heldOut} held out` : ''}. `
              : ''}
          {note}
        </p>
      )}
    </section>
  );
}
