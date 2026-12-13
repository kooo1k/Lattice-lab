// VW-07: macro release markers (CPI, FOMC, payrolls) from GET /events, for every time chart. Each release is drawn at
// the bar whose period holds it: the last bar that starts at or before the release (a 13:30 UTC CPI release falls on
// that day's daily bar, or on the week's bar in a weekly chart). Labels and words here are written by hand; every
// date, time, name and source comes from the API.
import type { MacroEvent } from './api';

export type EventType = 'cpi' | 'fomc' | 'payrolls';
export const EVENT_TYPES: EventType[] = ['cpi', 'fomc', 'payrolls'];

/** The toggle's name for each type. */
export const EVENT_NAME: Record<EventType, string> = { cpi: 'CPI', fomc: 'FOMC', payrolls: 'Payrolls' };
/** The marker's short label on the chart. */
export const EVENT_SHORT: Record<EventType, string> = { cpi: 'CPI', fomc: 'FOMC', payrolls: 'NFP' };

/**
 * The time of the bar that holds instant `t`: the last bar starting at or before it. Null when `t` is before the first
 * bar or more than one typical bar step after the last (outside the chart). Times are in one unit (ms or s), sorted.
 */
export function barFor(times: readonly number[], t: number): number | null {
  if (!times.length || t < times[0]) return null;
  const step = times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 86_400_000;
  if (t >= times[times.length - 1] + step) return null;
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return times[lo];
}

/** The events of the switched-on types, each placed at its bar (ms), in time order. */
export function placeEvents(events: readonly MacroEvent[], on: ReadonlySet<string>, barTimesMs: readonly number[]): { e: MacroEvent; t: number }[] {
  const out: { e: MacroEvent; t: number }[] = [];
  for (const e of events) {
    if (!on.has(e.type)) continue;
    const t = barFor(barTimesMs, Date.parse(e.timestamp));
    if (t != null) out.push({ e, t });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** The API's source id in words: "fred:release/10" → "FRED release 10"; a schedule names the site it was read from. */
export function sourceWords(source: string): string {
  const fred = /^fred:release\/(\w+)$/.exec(source);
  if (fred) return `FRED release ${fred[1]}`;
  const sched = /^schedule:(.+)$/.exec(source);
  if (sched) return `Published schedule, ${sched[1]}`;
  return source;
}

/** UTC day starts (ms) from the day holding `fromMs` to the day holding `toMs`: the bars of a continuous time axis. */
export function dayBars(fromMs: number, toMs: number): number[] {
  const DAY = 86_400_000;
  const out: number[] = [];
  for (let t = Math.floor(fromMs / DAY) * DAY; t <= toMs; t += DAY) out.push(t);
  return out;
}
