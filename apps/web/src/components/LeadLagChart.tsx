'use client';

// Lead-lag profile (HL-04): one bar per lag, the API's significance band shaded behind, bars that clear it in the
// accent and the rest muted (the label "clears the band" in the tooltip and table carries the same fact).
import { barWidth } from '@/lib/density';
import { useState } from 'react';
import { fmtNum } from '@/lib/format';
import type { Freq } from '@contracts';
import { lagLabel, lagUnit, type LeadLagModel } from '@/lib/hypothesis';

const W = 680;
const H = 190;
const TOP = 16;
const BOTTOM = 34;
const LEFT = 40;
const RIGHT = 12;

export function LeadLagChart({ model, freq, causeName, effectName }: { model: LeadLagModel; freq: Freq; causeName: string; effectName: string }) {
  const unit = lagUnit(freq);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  if (!model.ok) return <div className="muted small">{model.message}</div>;
  const { bars, band, extent } = model;
  const plotH = H - TOP - BOTTOM;
  const mid = TOP + plotH / 2;
  const y = (v: number) => mid - (v / extent) * (plotH / 2);
  const slot = (W - LEFT - RIGHT) / bars.length;
  // Density-aware (v2): 70% of the slot up to 80 bars, 1px stems above.
  const bw = barWidth(slot, bars.length);
  const cx = (i: number) => LEFT + slot * i + slot / 2;
  const ticks = [extent, extent / 2, 0, -extent / 2, -extent];
  const h = hover != null ? bars[hover] : null;
  const describe = (lag: number) =>
    lag > 0
      ? `${causeName} moves ${lag} ${lagUnit(freq, lag)} first`
      : lag < 0
        ? `${effectName} moves ${Math.abs(lag)} ${lagUnit(freq, lag)} first`
        : 'same period';

  return (
    <div className="leadlag">
      <div className="leadlag-tools">
        <button type="button" className="btn-mini" aria-pressed={table} onClick={() => setTable((t) => !t)}>
          {table ? 'Chart' : 'Table'}
        </button>
      </div>
      {table ? (
        <table className="insp-table mono">
          <thead>
            <tr>
              <th scope="col">Lag ({unit})</th>
              <th scope="col">Correlation</th>
              <th scope="col">Clears the band</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((b) => (
              <tr key={b.lag}>
                <th scope="row">
                  {lagLabel(b.lag)} <span className="dim">{describe(b.lag)}</span>
                </th>
                <td>{fmtNum(b.corr)}</td>
                <td>{band == null ? '—' : b.sig ? 'yes' : 'no'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="leadlag-plot">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            role="group"
            aria-label={`Correlation at each lag. ${bars.filter((b) => b.sig).length ? `Lags ${bars.filter((b) => b.sig).map((b) => lagLabel(b.lag)).join(', ')} clear the significance band.` : 'No lag clears the significance band.'}`}
            onMouseLeave={() => setHover(null)}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} className={t === 0 ? 'll-zero' : 'll-grid'} />
                <text x={LEFT - 6} y={y(t) + 3} className="ll-tick" textAnchor="end">
                  {fmtNum(t, 2)}
                </text>
              </g>
            ))}
            {band != null && (
              <>
                <rect x={LEFT} y={y(band)} width={W - LEFT - RIGHT} height={y(-band) - y(band)} className="ll-band" />
                <text x={LEFT + 4} y={y(band) - 4} className="ll-band-label">
                  significance band ±{fmtNum(band, 2)}
                </text>
              </>
            )}
            {bars.map((b, i) => {
              const top = Math.min(y(b.corr), mid);
              const hgt = Math.max(Math.abs(y(b.corr) - mid), 2);
              return (
                <g key={b.lag}>
                  <rect
                    x={cx(i) - bw / 2}
                    y={top}
                    width={bw}
                    height={hgt}
                    rx={2}
                    className={`ll-bar${b.sig ? ' sig' : ''}${hover === i ? ' hover' : ''}`}
                  />
                  <text x={cx(i)} y={H - BOTTOM + 16} className="ll-tick" textAnchor="middle">
                    {lagLabel(b.lag)}
                  </text>
                  {/* Hit target wider and taller than the bar. */}
                  <rect
                    x={cx(i) - slot / 2}
                    y={TOP}
                    width={slot}
                    height={plotH}
                    fill="transparent"
                    onMouseEnter={() => setHover(i)}
                    onFocus={() => setHover(i)}
                    onBlur={() => setHover(null)}
                    tabIndex={0}
                    aria-label={`Lag ${lagLabel(b.lag)}: correlation ${fmtNum(b.corr)}${band != null ? (b.sig ? ', clears the band' : ', inside the band') : ''}`}
                  />
                </g>
              );
            })}
          </svg>
          {h && (
            <div className="ll-tip mono" style={{ left: `${(cx(hover!) / W) * 100}%` }} role="status">
              <div>
                lag {lagLabel(h.lag)} · {describe(h.lag)}
              </div>
              <div>
                ρ <b>{fmtNum(h.corr)}</b>
                {band != null && <span className="dim"> · {h.sig ? 'clears' : 'inside'} ±{fmtNum(band, 2)}</span>}
              </div>
            </div>
          )}
        </div>
      )}
      <div className="dim small">
        Lag in {unit}: negative = {effectName} moves first, positive = {causeName} moves first.
      </div>
      <div className="dim small">
        {freq === '1w' && band != null
          ? 'Descriptive correlations. The band assumes independent weeks and is not corrected for looking at 10 offsets.'
          : 'Descriptive correlations.'}
      </div>
    </div>
  );
}
