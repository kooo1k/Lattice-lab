import type { Iso } from '@contracts';

/** Seconds since the Unix epoch (the unit Lightweight Charts uses). */
export type Sec = number;

export function isoToSec(iso: Iso): Sec {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Invalid ISO time: ${iso}`);
  return Math.floor(ms / 1000);
}

export function secToIso(sec: Sec): Iso {
  return new Date(sec * 1000).toISOString().replace('.000Z', 'Z');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "29 Oct 2026" in UTC. */
export function formatDay(t: Iso | Sec, withYear = true): string {
  const d = new Date(typeof t === 'number' ? t * 1000 : Date.parse(t));
  const s = `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]}`;
  return withYear ? `${s} ${d.getUTCFullYear()}` : s;
}

/** "14:31 UTC" */
export function formatClock(t: Iso): string {
  const d = new Date(Date.parse(t));
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}

export function formatSnapshot(t: Iso): string {
  return `Snapshot · ${formatDay(t)}, ${formatClock(t)}`;
}

/** Index of the value in a sorted ascending array closest to t. Returns -1 for an empty array. */
export function nearestIndex(sorted: readonly number[], t: number): number {
  if (sorted.length === 0) return -1;
  let lo = 0;
  let hi = sorted.length - 1;
  if (t <= sorted[lo]) return lo;
  if (t >= sorted[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= t) lo = mid;
    else hi = mid;
  }
  return t - sorted[lo] <= sorted[hi] - t ? lo : hi;
}

export function snap(sorted: readonly number[], t: number): number | null {
  const i = nearestIndex(sorted, t);
  return i < 0 ? null : sorted[i];
}

export function orderedRange(a: number, b: number): { from: number; to: number } {
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

/** Exclusive UTC boundary that keeps the capture day in a complete-day window. */
export function dataCutoff(endMs: number): number {
  const day = 86_400_000;
  return Math.ceil(endMs / day) * day;
}

/** Analysis window ending at the active data cut. */
export function lastDays(days: number, endMs: number): { from: Iso; to: Iso } {
  const to = Math.floor(endMs / 1000);
  return { from: secToIso(to - days * 86400), to: secToIso(to) };
}
