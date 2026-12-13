// Hypothesis lab test builder: every part of the test is an explicit control (cause, effect, timing, direction,
// sample, significance), turned into the API's HypothesisSpec without reading any free text. The optional note is
// the user's own words, kept with the run and never interpreted.
import type { Freq, HypothesisSpec, Instrument } from '@contracts';

/**
 * How cause and effect are compared in time; each picks one of the API's test batteries:
 * same period (correlation), cause leads effect (prediction), long-run levels (cointegration), and a tokenized
 * stock's weekend move against its Monday opening gap (weekend gap).
 */
export type Timing = 'same' | 'leads' | 'longrun' | 'weekend';
export type Direction = 'positive' | 'negative' | 'either';

export interface LabBuilder {
  cause: string;
  effect: string;
  timing: Timing;
  direction: Direction;
  freq: Freq;
  /** YYYY-MM-DD, inclusive. */
  from: string;
  to: string;
  alpha: number;
}

export const TIMINGS: { id: Timing; label: string }[] = [
  { id: 'same', label: 'Same period' },
  { id: 'leads', label: 'Cause leads effect' },
  { id: 'longrun', label: 'Long-run levels move together' },
  { id: 'weekend', label: 'Weekend move → Monday opening gap' },
];
export const DIRECTION_OPTIONS: { id: Direction; label: string }[] = [
  { id: 'positive', label: 'Positive' },
  { id: 'negative', label: 'Negative' },
  { id: 'either', label: 'Either' },
];
export const ALPHAS = [0.01, 0.05, 0.1] as const;
export const SAMPLE_FREQS: { id: Freq; label: string }[] = [
  { id: '1d', label: 'Daily' },
  { id: '1w', label: 'Weekly' },
];

const DIRECTION_SPEC: Record<Direction, HypothesisSpec['direction']> = { positive: 'same', negative: 'opposite', either: 'any' };
const SPEC_DIRECTION: Record<HypothesisSpec['direction'], Direction> = { same: 'positive', opposite: 'negative', any: 'either' };

/** Yields are compared as changes, everything else as returns. */
export function transformFor(inst: Pick<Instrument, 'assetClass'> | undefined): 'diff' | 'return' {
  return inst?.assetClass === 'rate' ? 'diff' : 'return';
}

/** Only a tokenized stock has a weekend move and a Monday opening gap. */
export function timingAllowed(t: Timing, cause: Pick<Instrument, 'assetClass'> | undefined): boolean {
  return t !== 'weekend' || cause?.assetClass === 'tokenized_stock';
}

/** Problems that stop the test from running, in the user's terms; empty when the spec can run. */
export function builderProblems(b: LabBuilder, instruments: readonly Instrument[]): string[] {
  const out: string[] = [];
  const cause = instruments.find((i) => i.id === b.cause);
  if (!cause) out.push('Pick a cause series.');
  if (b.timing !== 'weekend' && !instruments.some((i) => i.id === b.effect)) out.push('Pick an effect series.');
  if (b.timing !== 'weekend' && b.cause === b.effect) out.push('Pick two different series.');
  if (!timingAllowed(b.timing, cause)) out.push('The weekend test needs a tokenized stock as the cause.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.from) || !/^\d{4}-\d{2}-\d{2}$/.test(b.to) || b.from >= b.to) out.push('Pick a sample that ends after it starts.');
  if (!(b.alpha > 0 && b.alpha < 1)) out.push('Pick a significance level.');
  return out;
}

/**
 * The spec sent to the API. Its `claim` is a label built from the controls; the API picks the battery from the
 * transforms and, for the non-weekend tests, from the label's verb, so the label names the chosen timing exactly.
 */
export function buildSpec(b: LabBuilder, instruments: readonly Instrument[]): HypothesisSpec {
  const inst = (id: string) => instruments.find((i) => i.id === id);
  const name = (id: string) => inst(id)?.symbol ?? id;
  const weekend = b.timing === 'weekend';
  const effect = weekend ? b.cause : b.effect;
  const level = b.timing === 'longrun';
  const claim = weekend
    ? `${name(b.cause)} weekend move and Monday opening gap`
    : b.timing === 'leads'
      ? `${name(b.cause)} predicts ${name(effect)}`
      : level
        ? `${name(b.cause)} and ${name(effect)} are cointegrated`
        : `${name(b.cause)} moves with ${name(effect)}`;
  return {
    claim,
    cause: { instrumentId: b.cause, transform: weekend ? 'weekend_return' : level ? 'level' : transformFor(inst(b.cause)) },
    effect: { instrumentId: effect, transform: weekend ? 'monday_gap' : level ? 'level' : transformFor(inst(effect)), horizon: '' },
    direction: DIRECTION_SPEC[b.direction],
    sample: { from: `${b.from}T00:00:00Z`, to: `${b.to}T23:59:59Z`, freq: weekend ? '1w' : b.freq },
    alpha: b.alpha,
  };
}

/** The builder a spec came from, for the Blink share's "see it in the lab" link. */
export function builderFromSpec(s: HypothesisSpec): LabBuilder {
  const t = s.cause.transform === 'weekend_return' ? 'weekend' : s.cause.transform === 'level' ? 'longrun' : /\bpredicts\b|forecast|\bleads\b|granger/i.test(s.claim) ? 'leads' : 'same';
  return {
    cause: s.cause.instrumentId,
    effect: s.effect.instrumentId,
    timing: t,
    direction: SPEC_DIRECTION[s.direction],
    freq: s.sample.freq,
    from: s.sample.from.slice(0, 10),
    to: s.sample.to.slice(0, 10),
    alpha: s.alpha,
  };
}

const TIMING_IDS = new Set(TIMINGS.map((t) => t.id));
const DIR_IDS = new Set(DIRECTION_OPTIONS.map((d) => d.id));

/** A link that opens the lab with these controls set (it does not run until asked). */
export function labHref(b: Partial<LabBuilder>): string {
  const q = new URLSearchParams();
  for (const k of ['cause', 'effect', 'timing', 'direction', 'freq', 'from', 'to'] as const) if (b[k]) q.set(k, String(b[k]));
  if (b.alpha != null) q.set('alpha', String(b.alpha));
  const s = q.toString();
  return s ? `/lab?${s}` : '/lab';
}

/** Controls from a lab link; anything missing or unknown keeps the default. */
export function builderFromParams(p: Pick<URLSearchParams, 'get'>, d: LabBuilder): LabBuilder {
  const date = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const timing = p.get('timing');
  const direction = p.get('direction');
  const freq = p.get('freq');
  const alpha = Number(p.get('alpha'));
  return {
    cause: p.get('cause') || d.cause,
    effect: p.get('effect') || d.effect,
    timing: timing && TIMING_IDS.has(timing as Timing) ? (timing as Timing) : d.timing,
    direction: direction && DIR_IDS.has(direction as Direction) ? (direction as Direction) : d.direction,
    freq: freq === '1d' || freq === '1w' ? freq : d.freq,
    from: date(p.get('from')) ?? d.from,
    to: date(p.get('to')) ?? d.to,
    alpha: (ALPHAS as readonly number[]).includes(alpha) ? alpha : d.alpha,
  };
}

/** The sample start that many days before an end date (YYYY-MM-DD). */
export function daysBefore(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
}
