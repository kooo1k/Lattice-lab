// Number view (VW-06): a result's statistics as stat tiles, each with its interval drawn against zero.
// Reads what the API returned; computes nothing but positions on a strip.
import { intervalReading, toHeadline, type LooseStat } from './inspector';

/** One tile per stat, with where zero sits so the strip can show it. */
export interface NumberTile {
  name: string;
  value: number;
  ci: [number, number] | null;
  p: number | null;
  q: number | null;
  reading: ReturnType<typeof intervalReading>;
}

export function numberTiles(stats: readonly LooseStat[]): NumberTile[] {
  return stats
    .filter((s) => Number.isFinite(s.value))
    .map((s) => {
      const h = toHeadline(s);
      return { ...h, reading: intervalReading(h.ci) };
    });
}

/** Positions (0..1) for an interval strip whose scale always includes zero. */
export function stripScale(t: Pick<NumberTile, 'value' | 'ci'>): { lo: number; hi: number; value: number; zero: number } | null {
  if (!t.ci) return null;
  const min = Math.min(0, t.ci[0], t.ci[1], t.value);
  const max = Math.max(0, t.ci[0], t.ci[1], t.value);
  const span = max - min || 1;
  const pos = (v: number) => (v - min) / span;
  return { lo: pos(Math.min(...t.ci)), hi: pos(Math.max(...t.ci)), value: pos(t.value), zero: pos(0) };
}

/** The reading in words, so the strip is never the only carrier of meaning. */
export function readingText(t: Pick<NumberTile, 'reading'>): string | null {
  if (t.reading === 'above') return 'interval above 0';
  if (t.reading === 'below') return 'interval below 0';
  if (t.reading === 'spans') return 'interval includes 0';
  return null;
}
