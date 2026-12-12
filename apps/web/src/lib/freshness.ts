// Provenance on every number (TR-01) and freshness / stale flags (TR-02).
// A value is stale when its latest observation (provenance.asOf) is older than its source's own rhythm allows:
// a daily 24/7 price should have yesterday's bar; a US-session price may skip a weekend; a FRED release may lag a
// week. Lattice's own computations ("derived") are judged by their inputs, not on their own.
import type { Calendar, Freq, Provenance, SourceId } from '@contracts';
import { feedLabel, SOURCE_LABEL } from './provenance';
import { formatClock, formatDay } from './time';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** How long after its timestamp a latest value may be before it counts as stale. */
const ALLOWANCE: Record<Calendar, Record<Freq, number>> = {
  '24x7': { '1h': 3 * HOUR, '1d': 2 * DAY, '1w': 9 * DAY },
  nyse: { '1h': 80 * HOUR, '1d': 4 * DAY + 4 * HOUR, '1w': 10 * DAY },
  release: { '1h': 7 * DAY, '1d': 7 * DAY, '1w': 12 * DAY },
};

const SOURCE_CALENDAR: Partial<Record<SourceId, Calendar>> = {
  coingecko: '24x7',
  solana: '24x7',
  fred: 'release',
  nyfed: 'release',
  treasury: 'release',
  fed_h41: 'release',
};

const RHYTHM: Record<Calendar, string> = { '24x7': '24/7', nyse: 'US-session', release: 'released' };
const FREQ_WORD: Record<Freq, string> = { '1h': 'hourly', '1d': 'daily', '1w': 'weekly' };

/**
 * The rhythm a series actually has, from the spacing of its latest observations: a weekly release fetched as "1d"
 * is still weekly. Null with fewer than three observations.
 */
export function observedFreq(points: readonly (readonly [string, number | null])[]): Freq | null {
  const ts = points
    .filter((p) => p[1] != null)
    .slice(-9)
    .map((p) => Date.parse(p[0]))
    .filter((t) => !Number.isNaN(t));
  if (ts.length < 3) return null;
  const gaps = ts
    .slice(1)
    .map((t, i) => t - ts[i])
    .sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  return median <= 2 * HOUR ? '1h' : median <= 2 * DAY ? '1d' : '1w';
}

export interface Cadence {
  freq?: Freq;
  calendar?: Calendar;
}

export interface Freshness {
  status: 'fresh' | 'stale' | 'unjudged';
  /** Age of the latest observation, ms; null when asOf is missing or unreadable. */
  ageMs: number | null;
  allowanceMs: number | null;
  /** "6 h old", "3 d old". */
  age: string;
  /** One sentence on the rule applied. */
  reason: string;
}

/** "45 min", "6 h", "3 d". */
export function formatAge(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / 60_000))} min`;
  if (ms < 2 * DAY) return `${Math.round(ms / HOUR)} h`;
  return `${Math.round(ms / DAY)} d`;
}

export function freshness(p: Provenance, cadence: Cadence = {}, now = Date.now()): Freshness {
  const asOf = Date.parse(p.asOf);
  const ageMs = Number.isNaN(asOf) ? null : Math.max(0, now - asOf);
  const age = ageMs == null ? 'age unknown' : `${formatAge(ageMs)} old`;
  const calendar = cadence.calendar ?? SOURCE_CALENDAR[p.source];
  if (!calendar || ageMs == null)
    return {
      status: 'unjudged',
      ageMs,
      allowanceMs: null,
      age,
      reason: p.source === 'derived' ? 'Computed by Lattice; judged by the data it was computed from.' : 'No as-of time, so freshness cannot be judged.',
    };
  const freq = cadence.freq ?? '1d';
  const allowanceMs = ALLOWANCE[calendar][freq];
  const rule = `${FREQ_WORD[freq]} ${RHYTHM[calendar]} data is expected within ${formatAge(allowanceMs)}`;
  const stale = ageMs > allowanceMs;
  return {
    status: stale ? 'stale' : 'fresh',
    ageMs,
    allowanceMs,
    age,
    reason: stale ? `Stale: the latest value is ${formatAge(ageMs)} old; ${rule}.` : `Fresh: ${rule}.`,
  };
}

const CALENDAR_ORDER: Record<Calendar, number> = { '24x7': 0, nyse: 1, release: 2 };

/**
 * The rhythm a number built from several inputs should be judged by: the slowest of them. A study that aligns BTC
 * (24/7) with a FRED release ends on the release date, so its BTC input is as recent as it can be, not stale.
 */
export function groupCadence(provs: readonly Provenance[], cadence: Cadence = {}): Cadence {
  if (cadence.calendar) return cadence;
  let slowest: Calendar | undefined;
  for (const p of provs) {
    const c = SOURCE_CALENDAR[p.source];
    if (c && (!slowest || CALENDAR_ORDER[c] > CALENDAR_ORDER[slowest])) slowest = c;
  }
  return { ...cadence, calendar: slowest };
}

/** The stalest judged provenance in a list (a number is as fresh as its oldest input), judged by the group's rhythm. */
export function worstFreshness(provs: readonly Provenance[], cadence: Cadence = {}, now = Date.now()): Freshness | null {
  let worst: Freshness | null = null;
  const group = groupCadence(provs, cadence);
  for (const p of provs) {
    const f = freshness(p, group, now);
    if (f.status === 'unjudged') continue;
    if (!worst || (f.status === 'stale' && worst.status !== 'stale') || (f.status === worst.status && (f.ageMs ?? 0) - (f.allowanceMs ?? 0) > (worst.ageMs ?? 0) - (worst.allowanceMs ?? 0)))
      worst = f;
  }
  return worst;
}

export function sourceLabel(source: SourceId): string {
  return source === 'coingecko' ? 'Data by CoinGecko API' : (SOURCE_LABEL[source] ?? source);
}

/** One line per input for a number's tooltip: source, endpoint, as-of, fetch time, age and freshness, cleaning, sample. */
export function provenanceTitle(provs: readonly Provenance[] | undefined, cadence: Cadence = {}, now = Date.now()): string {
  if (!provs || provs.length === 0) return 'No provenance returned for this value.';
  const group = groupCadence(provs, cadence);
  return provs
    .map((p) => {
      const f = freshness(p, group, now);
      const parts = [
        `${sourceLabel(p.source)} · ${feedLabel(p)}`,
        `as of ${formatDay(p.asOf)}${/T00:00:00/.test(p.asOf) ? '' : ` ${formatClock(p.asOf)}`} (${f.age})`,
        `fetched ${formatDay(p.fetchedAt, false)} ${formatClock(p.fetchedAt)}`,
      ];
      if (f.status === 'stale') parts.push(f.reason);
      if (p.cleaning.length) parts.push(`${p.cleaning.length} cleaning step${p.cleaning.length === 1 ? '' : 's'}`);
      if (p.sample) parts.push('sample data');
      return parts.join(' · ');
    })
    .join('\n');
}

export interface StaleItem {
  usedBy: string;
  freshness: Freshness;
}

/** Everything on screen whose data is stale, one entry per thing shown, each judged by its own inputs' rhythm. */
export function staleItems(usages: readonly { usedBy: string; provenance: Provenance; cadence?: Cadence }[], now = Date.now()): StaleItem[] {
  const groups = new Map<string, { provs: Provenance[]; cadence?: Cadence }>();
  for (const u of usages) {
    const g = groups.get(u.usedBy) ?? { provs: [], cadence: u.cadence };
    g.provs.push(u.provenance);
    groups.set(u.usedBy, g);
  }
  const out: StaleItem[] = [];
  for (const [usedBy, g] of groups) {
    const f = worstFreshness(g.provs, g.cadence, now);
    if (f?.status === 'stale') out.push({ usedBy, freshness: f });
  }
  return out;
}
