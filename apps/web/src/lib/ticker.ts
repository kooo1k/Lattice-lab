// Header ticker: the latest value of an instrument and its change since the previous observation, as displayed
// data (a difference of two returned values), never a statistic.
import type { Instrument, Provenance, Series } from '@contracts';
import { fmtNum } from './format';

export interface TickerQuote {
  symbol: string;
  value: string;
  change: { text: string; dir: 'up' | 'down' | 'flat' } | null;
  provenance: Provenance;
}

const MINUS = '−';

export function tickerQuote(inst: Pick<Instrument, 'symbol' | 'calendar' | 'assetClass'>, series: Pick<Series, 'points' | 'provenance'>): TickerQuote | null {
  const pts = series.points.filter((p): p is [string, number] => typeof p[1] === 'number' && Number.isFinite(p[1]));
  if (!pts.length) return null;
  const last = pts[pts.length - 1][1];
  const prev = pts.length > 1 ? pts[pts.length - 2][1] : null;
  const isRate = inst.assetClass === 'rate';
  const value = isRate ? `${fmtNum(last, 2)}%` : fmtNum(last);
  let change: TickerQuote['change'] = null;
  if (prev != null) {
    if (isRate) {
      const bp = Math.round((last - prev) * 100);
      change = { text: `${bp > 0 ? '+' : bp < 0 ? MINUS : ''}${Math.abs(bp)} bp`, dir: bp > 0 ? 'up' : bp < 0 ? 'down' : 'flat' };
    } else if (prev !== 0) {
      const pct = ((last - prev) / Math.abs(prev)) * 100;
      const r = Math.round(pct * 10) / 10;
      change = { text: `${r > 0 ? '+' : r < 0 ? MINUS : ''}${Math.abs(r).toFixed(1)}%`, dir: r > 0 ? 'up' : r < 0 ? 'down' : 'flat' };
    }
  }
  return { symbol: inst.symbol, value, change, provenance: series.provenance };
}
