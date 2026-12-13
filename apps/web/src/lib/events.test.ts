import { describe, expect, it } from 'vitest';
import type { MacroEvent } from './api';
import { barFor, dayBars, placeEvents, sourceWords } from './events';

const D = 86_400_000;
const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
const ev = (type: string, ts: string): MacroEvent => ({ id: `${type}:${ts}`, type, name: type, date: ts.slice(0, 10), timestamp: ts, releaseTimeEt: '08:30 EST', scheduled: false, source: 'fred:release/10' });

describe('event markers', () => {
  it('places a release at the bar that holds it', () => {
    const daily = [day('2026-01-12'), day('2026-01-13'), day('2026-01-14')];
    // A 13:30 UTC CPI release belongs to that day's bar, not the next one.
    expect(barFor(daily, Date.parse('2026-01-13T13:30:00Z'))).toBe(day('2026-01-13'));
    // Weekly bars: a Wednesday release falls on the week's bar.
    const weekly = [day('2026-01-05'), day('2026-01-12'), day('2026-01-19')];
    expect(barFor(weekly, Date.parse('2026-01-14T19:00:00Z'))).toBe(day('2026-01-12'));
    // Outside the chart: before the first bar, or past the last bar's period.
    expect(barFor(daily, Date.parse('2026-01-11T13:30:00Z'))).toBeNull();
    expect(barFor(daily, day('2026-01-15') + 1)).toBeNull();
  });

  it('keeps only the switched-on types, in time order', () => {
    const bars = dayBars(day('2026-01-01'), day('2026-01-31'));
    expect(bars).toHaveLength(31);
    const out = placeEvents([ev('fomc', '2026-01-28T19:00:00Z'), ev('cpi', '2026-01-13T13:30:00Z'), ev('payrolls', '2026-01-09T13:30:00Z')], new Set(['cpi', 'fomc']), bars);
    expect(out.map((o) => [o.e.type, o.t])).toEqual([
      ['cpi', day('2026-01-13')],
      ['fomc', day('2026-01-28')],
    ]);
    expect(out[0].t + D).toBe(day('2026-01-14'));
  });

  it('names the source in words', () => {
    expect(sourceWords('fred:release/50')).toBe('FRED release 50');
    expect(sourceWords('schedule:federalreserve.gov/fomc')).toBe('Published schedule, federalreserve.gov/fomc');
  });
});
